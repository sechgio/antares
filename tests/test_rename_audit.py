from __future__ import annotations

from pathlib import Path

import pytest

from backend.core.config_fields import save_fields
from backend.core.jobs import Job
from backend.handlers import conversion, conversion_job
from tests.conversion_fixtures import RecordingScheduler as _RecordingScheduler


def _setup_fields(monkeypatch, tmp_path, fields):
    config_path = tmp_path / "fields_config.json"
    monkeypatch.setattr(
        "backend.core.config_fields._config_file",
        lambda: config_path,
    )
    monkeypatch.setattr(
        "backend.core.config_fields._invalidate_fields_cache",
        lambda: None,
    )
    save_fields(fields)


def _patch_catalog_lookup(monkeypatch, buscar_fn):
    monkeypatch.setattr("backend.core.database.buscar_por_columna", buscar_fn)
    monkeypatch.setattr(
        "backend.core.database.contar_por_columna",
        lambda codes, col: len(buscar_fn(codes, col)),
    )


def _make_job(tmp_path, files, **extra):
    src = tmp_path / "in"
    dst = tmp_path / "out"
    src.mkdir()
    dst.mkdir()
    real_files = []
    for f in files:
        p = src / f
        p.write_text("img")
        real_files.append(str(p))

    params = {
        "files": real_files,
        "destino": str(dst),
        "formato": "JPEG",
        "conversion_enabled": False,
        "usar_rename": True,
        "patron": "{sgio}{sep}{seq}{ext}",
        "word_separator": "_",
        "use_filename_seq": True,
        "secuencia": 1,
    }
    params.update(extra)
    return Job(id="audit", job_type="conversion", params=params), src, dst, real_files


@pytest.mark.parametrize("key_column", ["sgio", "nis", ""], ids=["explicit", "auto-detected", "legacy"])
def test_preview_and_rename_process_use_catalog_code(monkeypatch, tmp_path, key_column):
    _setup_fields(monkeypatch, tmp_path, [
        {"name": "nis", "type": "TEXT", "required": False, "unique": False},
        {"name": "sgio", "type": "TEXT", "required": False, "unique": False},
    ])

    scheduler = _RecordingScheduler()
    copied: list[tuple[str, str]] = []

    monkeypatch.setattr(conversion_job, "get_scheduler", lambda: scheduler)
    monkeypatch.setattr(conversion_job, "es_video", lambda _p: False)
    monkeypatch.setattr(conversion_job, "_calculate_chunk_size", lambda: 10)
    monkeypatch.setattr(conversion_job, "copiar_archivo", lambda s, d, **_kwargs: copied.append((str(s), str(d))))
    monkeypatch.setattr(conversion_job, "_notify_complete", lambda *a, **k: None)
    monkeypatch.setattr("backend.core.history.save_run", lambda **k: None)

    record = {"69841274": {"nis": "ABC", "sgio": "454654001"}}
    _patch_catalog_lookup(monkeypatch, lambda codes, col: record if col == "sgio" and "69841274" in codes else {})
    if not key_column:
        monkeypatch.setattr(
            "backend.core.database.buscar_lote_por_codigos",
            lambda codes: record if "69841274" in codes else {},
        )

    job, *_ = _make_job(tmp_path, ["69841274_001.jpg"], key_column=key_column)
    preview = conversion.preview(dict(job.params))
    assert preview["preview"][0]["en_bd"] is True
    assert preview["preview"][0]["nuevo"] == "454654001_001.jpg"
    if key_column == "nis":
        assert preview["detected_key_column"] == "sgio"
        assert preview["detected_key_column_matches"] == 1

    conversion._run_conversion_job(job)

    assert len(scheduler.submitted) == 1
    _src, out_path, _is_video = scheduler.submitted[0]
    assert out_path.name == preview["preview"][0]["nuevo"]
    assert len(copied) == 1
    assert Path(copied[0][1]).name == "454654001_001.jpg"


def test_preview_empty_explicit_and_detected_keys_agree(monkeypatch, tmp_path):
    _setup_fields(monkeypatch, tmp_path, [
        {"name": "nis", "type": "TEXT", "required": False, "unique": False},
        {"name": "sgio", "type": "TEXT", "required": False, "unique": False},
    ])

    f1 = tmp_path / "69841274_001.jpg"
    f2 = tmp_path / "69841275_001.jpg"
    f1.write_text("x")
    f2.write_text("x")
    file_paths = [str(f1), str(f2)]

    records = {
        "69841274": {"nis": "ABC", "sgio": "454654001"},
        "69841275": {"nis": "DEF", "sgio": "454654002"},
    }

    def lookup(codes):
        return {code: records[code] for code in codes if code in records}

    _patch_catalog_lookup(monkeypatch, lambda codes, col: lookup(codes) if col == "sgio" else {})
    monkeypatch.setattr("backend.core.database.buscar_lote_por_codigos", lookup)

    params = {
        "files": file_paths,
        "patron": "{sgio}{sep}{seq}{ext}",
        "word_separator": "_",
        "use_filename_seq": True,
        "secuencia": 1,
    }
    empty = conversion.preview(params)
    explicit = conversion.preview({**params, "key_column": "sgio"})
    detected = conversion.preview({**params, "key_column": "nis"})

    for result in (empty, explicit, detected):
        assert [row["en_bd"] for row in result["preview"]] == [True, True]
        assert [row["nuevo"] for row in result["preview"]] == ["454654001_001.jpg", "454654002_001.jpg"]
    assert detected["preview"] == explicit["preview"]
    assert detected["detected_key_column"] == "sgio"
    assert detected["detected_key_column_matches"] == 2
    assert "detected_key_column" not in empty
