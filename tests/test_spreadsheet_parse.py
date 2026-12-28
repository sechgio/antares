from __future__ import annotations

import base64
import io
import json
import sqlite3
import tempfile
from collections import OrderedDict
from datetime import date, datetime
from pathlib import Path
from typing import Any
from zipfile import ZipFile

import openpyxl
import pytest

from backend.handlers.spreadsheet import spreadsheet_parse


def _write_xlsx(path: Path, rows: list[list[Any]]) -> None:
    wb = openpyxl.Workbook()
    ws = wb.active
    assert ws is not None
    for row in rows:
        ws.append(list(row))
    wb.save(path)
    wb.close()


def _xlsx_b64(rows: list[list[Any]]) -> str:
    wb = openpyxl.Workbook()
    ws = wb.active
    assert ws is not None
    for row in rows:
        ws.append(list(row))
    buf = io.BytesIO()
    wb.save(buf)
    wb.close()
    return base64.b64encode(buf.getvalue()).decode("ascii")


def test_serialize_cell_nonfinite_floats_become_none() -> None:
    from backend.handlers.spreadsheet import _serialize_cell

    assert _serialize_cell(float("inf")) is None
    assert _serialize_cell(float("-inf")) is None
    assert _serialize_cell(float("nan")) is None
    assert _serialize_cell(1.5) == 1.5
    assert _serialize_cell(0.0) == 0.0
    assert _serialize_cell("Infinity") == "Infinity"
    assert _serialize_cell(True) is True


def test_parse_xlsx_with_tmp_suffix_via_format_hint(tmp_path: Path) -> None:
    staged = tmp_path / "token_datos.xlsx.tmp"
    _write_xlsx(
        staged,
        [
            ["SGIO", "DISTRITO"],
            ["123", "ATE"],
            ["456", "LIMA"],
        ],
    )

    result = spreadsheet_parse({"path": str(staged), "format_hint": "xlsx"})

    assert result["workbookName"]
    assert len(result["sheets"]) == 1
    assert result["sheets"][0]["rows"][0] == ["SGIO", "DISTRITO"]
    assert result["sheets"][0]["rows"][1] == ["123", "ATE"]


def test_parse_xlsx_with_tmp_suffix_via_token_name(tmp_path: Path) -> None:
    staged = tmp_path / "antares-staged_upload.tmp"
    _write_xlsx(
        staged,
        [
            ["OT", "ZONA"],
            ["9", "Norte"],
        ],
    )

    result = spreadsheet_parse(
        {
            "_resolved_file_token_path": str(staged),
            "_resolved_file_token_name": "reporte.xlsx",
        },
    )

    assert result["workbookName"] == "reporte.xlsx"
    assert result["sheets"][0]["rows"][1] == ["9", "Norte"]


def test_parse_xlsx_dates_and_nonfinite_values_are_json_serializable(tmp_path: Path) -> None:
    staged = tmp_path / "fechas.xlsx"
    _write_xlsx(staged, [
        ["FECHA CORTE", "SGIO"],
        [datetime(2026, 3, 15, 8, 30), "100"],
        [date(2026, 4, 1), "200"],
        [float("inf"), "a"],
    ])

    result = spreadsheet_parse({"path": str(staged), "format_hint": "xlsx"})

    json.dumps(result, allow_nan=False)
    assert result["sheets"][0]["rows"] == [
        ["FECHA CORTE", "SGIO"],
        ["2026-03-15 08:30:00", "100"],
        ["2026-04-01", "200"],
        [None, "a"],
    ]


def test_parse_xlsx_wrong_suffix_does_not_read_neighbor(tmp_path: Path) -> None:
    neighbor = tmp_path / "upload.xlsx"
    _write_xlsx(neighbor, [["VECINO"], ["999"]])

    staged = tmp_path / "upload.bin"
    _write_xlsx(staged, [["ORIGEN"], ["1"]])

    result = spreadsheet_parse({"path": str(staged), "format_hint": "xlsx"})

    assert result["sheets"][0]["rows"][0] == ["ORIGEN"]
    assert result["sheets"][0]["rows"][1] == ["1"]


def test_parse_xlsx_streams_and_preserves_user_file_with_temp_prefix(tmp_path: Path, monkeypatch) -> None:
    from backend.handlers.spreadsheet import _INLINE_TEMP_PREFIX

    staged = tmp_path / f"{_INLINE_TEMP_PREFIX}ventas.xlsx"
    _write_xlsx(staged, [["A", "B"], ["value"]])

    def fail_read_bytes(_path: Path) -> bytes:
        raise AssertionError("spreadsheet parsing must not eagerly read the full file")

    monkeypatch.setattr(Path, "read_bytes", fail_read_bytes)

    result = spreadsheet_parse({"path": str(staged), "format_hint": "xlsx"})

    assert result["sheets"][0]["rows"] == [["A", "B"], ["value"]]
    assert staged.is_file()


def test_parse_xlsx_only_serializes_each_rows_used_width(tmp_path: Path, monkeypatch) -> None:
    from backend.handlers import spreadsheet as ss

    staged = tmp_path / "sparse.xlsx"
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    assert sheet is not None
    sheet.append(["id", "label"])
    sheet.cell(row=4, column=1, value=0)
    sheet.cell(row=5, column=1, value=False)
    sheet.cell(row=5, column=120, value="edge")
    workbook.create_sheet("Vacía")
    workbook.save(staged)
    workbook.close()

    serialize_cell = ss._serialize_cell
    serialized_cells = 0

    def count_cell(value: object) -> object:
        nonlocal serialized_cells
        serialized_cells += 1
        return serialize_cell(value)

    monkeypatch.setattr(ss, "_serialize_cell", count_cell)
    result = spreadsheet_parse({"path": str(staged), "format_hint": "xlsx"})

    assert result["sheets"] == [
        {"name": "Sheet", "rows": [["id", "label"], [0], [False, *([None] * 118), "edge"]]},
        {"name": "Vacía", "rows": []},
    ]
    assert result["sheets"][0]["rows"][2][0] is False
    assert serialized_cells == 123


def test_parse_xlsx_recovers_values_outside_declared_sheet_dimensions(tmp_path: Path) -> None:
    original = tmp_path / "original.xlsx"
    _write_xlsx(original, [["HEADER", "VALOR"], ["primero", None, 0], ["último", False]])
    staged = tmp_path / "incorrect-dimensions.xlsx"
    with ZipFile(original) as source, ZipFile(staged, "w") as target:
        for entry in source.infolist():
            data = source.read(entry)
            if entry.filename == "xl/worksheets/sheet1.xml":
                assert b'<dimension ref="A1:C3"/>' in data
                data = data.replace(b'<dimension ref="A1:C3"/>', b'<dimension ref="A1:A2"/>', 1)
            target.writestr(entry, data)

    result = spreadsheet_parse({"path": str(staged), "format_hint": "xlsx"})

    assert result["sheets"] == [
        {"name": "Sheet", "rows": [["HEADER", "VALOR"], ["primero", None, 0], ["último", False]]},
    ]


def test_parse_csv_names_sheet_after_the_original_file(tmp_path: Path) -> None:
    staged = tmp_path / "antares-staged_582036a6ee22484c89d120462dcb27ae_ordenes.csv"
    staged.write_text("A,B\n1,2\n", encoding="utf-8")

    result = spreadsheet_parse({"path": str(staged), "_resolved_file_token_name": "ordenes.csv"})

    assert result["sheets"][0]["name"] == "ordenes"


@pytest.mark.parametrize(("filename", "encoding", "content", "expected"), [
    ("datos.csv.tmp", "utf-8-sig", "A;B\n1;2\n", [["A", "B"], ["1", "2"]]),
    ("ansi.csv.tmp", "cp1252", "Localidad;Provincia\nChascomús;Buenos Aires\n",
     [["Localidad", "Provincia"], ["Chascomús", "Buenos Aires"]]),
    ("datos.csv", "utf-8", "A;detalle,B\n1;2,3\n", [["A;detalle", "B"], ["1;2", "3"]]),
], ids=["bom", "windows-ansi", "comma-over-semicolon"])
def test_parse_csv_encoding_and_delimiter(tmp_path: Path, filename, encoding, content, expected) -> None:
    staged = tmp_path / filename
    staged.write_text(content, encoding=encoding)
    result = spreadsheet_parse({"path": str(staged), "format_hint": "csv"})
    assert result["sheets"][0]["rows"] == expected


def test_csv_sniffing_accepts_utf8_split_at_sample_boundary(tmp_path: Path) -> None:
    staged = tmp_path / "datos.csv"
    prefix = "A\n" + "a" * (64 * 1024 - 3)
    staged.write_text(f"{prefix}ú\n", encoding="utf-8")

    result = spreadsheet_parse({"path": str(staged), "format_hint": "csv"})

    assert result["sheets"][0]["rows"] == [["A"], [f"{prefix[2:]}ú"]]


def test_b64_inline_uses_unique_temp_file() -> None:
    from backend.handlers.spreadsheet import _resolve_input_path

    b64 = _xlsx_b64([["A", "B"]])

    p1, is_temp1 = _resolve_input_path({"xlsx_b64": b64})
    p2, is_temp2 = _resolve_input_path({"xlsx_b64": b64})

    try:
        assert is_temp1 and is_temp2, "b64 inline payloads must be flagged as temp"
        assert p1 != p2, "concurrent b64 parses must not share a fixed temp filename"
        assert p1.exists()
        assert p2.exists()
    finally:
        p1.unlink(missing_ok=True)
        p2.unlink(missing_ok=True)


def test_b64_inline_decodes_in_bounded_chunks(monkeypatch) -> None:
    from backend.handlers import spreadsheet as ss
    from backend.handlers.spreadsheet import _resolve_input_path

    content = b"x" * (ss._INLINE_B64_CHUNK_CHARS + 17)
    b64 = base64.b64encode(content).decode("ascii")
    calls: list[int] = []
    real_decode = ss.base64.b64decode

    def tracking_decode(payload, *args, **kwargs):
        calls.append(len(payload))
        return real_decode(payload, *args, **kwargs)

    monkeypatch.setattr(ss.base64, "b64decode", tracking_decode)
    path, is_temp = _resolve_input_path({"xlsx_b64": b64})

    try:
        assert is_temp
        assert path.read_bytes() == content
        assert calls
        assert max(calls) <= ss._INLINE_B64_CHUNK_CHARS
        assert max(calls) < len(b64)
    finally:
        path.unlink(missing_ok=True)


def test_b64_inline_temp_file_removed_after_parse(tmp_path: Path, monkeypatch) -> None:
    from backend.handlers.spreadsheet import _INLINE_TEMP_PREFIX

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    b64 = _xlsx_b64([["A", "B"]])

    result = spreadsheet_parse({"xlsx_b64": b64})

    assert result["sheets"][0]["rows"][0] == ["A", "B"]
    assert list(tmp_path.glob(f"{_INLINE_TEMP_PREFIX}*")) == []


def test_b64_inline_parse_succeeds_even_if_temp_unlink_locked(tmp_path: Path, monkeypatch) -> None:
    from backend.handlers import spreadsheet as ss

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    b64 = _xlsx_b64([["A", "B"]])

    def locked_unlink(_self, *_a, **_kw) -> None:
        raise PermissionError(13, "Permission denied", "antares_inline_x")

    monkeypatch.setattr(Path, "unlink", locked_unlink)

    result = ss.spreadsheet_parse({"xlsx_b64": b64})

    assert result["sheets"][0]["rows"][0] == ["A", "B"]


def test_b64_inline_write_failure_removes_temp_file(tmp_path: Path, monkeypatch) -> None:
    from backend.handlers import spreadsheet as ss

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    b64 = base64.b64encode(b"x" * 64).decode("ascii")

    def failing_write(_fd: int, _data: bytes) -> int:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(ss.os, "write", failing_write)

    with pytest.raises(OSError, match="No space"):
        ss._resolve_input_path({"xlsx_b64": b64})

    assert list(tmp_path.iterdir()) == []


def test_b64_inline_rejects_oversized_payload(monkeypatch) -> None:
    from backend.handlers import spreadsheet as ss

    monkeypatch.setattr(ss, "MAX_SPREADSHEET_BYTES", 100)
    oversized_b64 = base64.b64encode(b"x" * 200).decode("ascii")

    with pytest.raises(ValueError, match="excede"):
        ss._resolve_input_path({"xlsx_b64": oversized_b64})


def test_get_rows_observes_indexed_spill_changes(tmp_path: Path, monkeypatch) -> None:
    from backend.handlers import spreadsheet as ss
    from backend.handlers.spreadsheet import spreadsheet_get_rows

    monkeypatch.setattr(ss, "INLINE_RESULT_MAX_BYTES", 500)
    monkeypatch.setattr(ss, "_spill_cache", OrderedDict())
    staged = tmp_path / "inv.xlsx"
    rows = [[f"H{c}" for c in range(8)]] + [
        [str(r), "a", "b", "c", "d", "e", "f", "g"] for r in range(30)
    ]
    _write_xlsx(staged, rows)

    parsed = spreadsheet_parse({"path": str(staged), "format_hint": "xlsx"})
    spill_path = Path(parsed["result_path"]).resolve()

    first = spreadsheet_get_rows(
        {"result_path": parsed["result_path"], "offset": 0, "limit": 10},
    )
    assert first["total"] == 31

    with sqlite3.connect(spill_path) as conn:
        conn.execute(
            "INSERT INTO rows (sheet_index, row_index, row_json) VALUES (?, ?, ?)",
            (0, 31, json.dumps(["nueva", "fila"], ensure_ascii=False)),
        )
        conn.execute("UPDATE sheets SET row_count = 32 WHERE sheet_index = 0")

    second = spreadsheet_get_rows(
        {"result_path": parsed["result_path"], "offset": 0, "limit": 10},
    )
    assert not ss._spill_cache
    assert second["rows"] == rows[:10]
    assert second["total"] == 32
    assert second["has_more"] is True


def test_only_legacy_json_within_entry_limit_is_cached(tmp_path: Path, monkeypatch) -> None:
    from backend.handlers import spreadsheet as ss

    monkeypatch.setattr(ss, "_spill_dir", lambda: tmp_path)
    monkeypatch.setattr(ss, "_spill_cache", OrderedDict())
    path = tmp_path / "legacy.json"
    rows = [["Col1", "Col2"], ["Val1", "Val2"]]
    path.write_text(json.dumps({"sheets": [{"name": "S", "rows": rows}]}), encoding="utf-8")
    params = {"result_path": str(path), "offset": 0, "limit": 10}
    size = path.stat().st_size

    monkeypatch.setattr(ss, "_SPILL_CACHE_MAX_ENTRY_BYTES", size - 1)
    page = ss.spreadsheet_get_rows(params)
    assert page["rows"] == rows
    assert page["total"] == 2
    assert not ss._spill_cache

    monkeypatch.setattr(ss, "_SPILL_CACHE_MAX_ENTRY_BYTES", size)
    assert ss.spreadsheet_get_rows(params) == page
    assert len(ss._spill_cache) == 1
