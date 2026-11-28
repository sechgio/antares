from __future__ import annotations

import base64
import csv
import io
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import pytest

from backend.core.history import _ensure_table, save_run
from backend.core.repository import close_connection, get_connection
from backend.handlers.history import HANDLERS


@pytest.fixture
def seeded_db(tmp_path, monkeypatch):
    db_file = tmp_path / "test.db"
    monkeypatch.setattr("backend.core.history.get_db_path", lambda: db_file)
    _ensure_table()

    runs = [
        ("2026-01-01T10:00:00", "conversion", "JPEG", 5, 0, 1500),
        ("2026-01-15T10:00:00", "conversion", "PNG", 3, 1, 2200),
        ("2026-02-01T10:00:00", "formato", "PDF-A4", 1, 0, 800),
    ]
    for ts, run_type, formato, ok, err, dur in runs:
        from datetime import datetime

        class FakeDateTime:
            @classmethod
            def now(cls, tz=None, _ts=ts):
                return datetime.fromisoformat(_ts)

        monkeypatch.setattr("backend.core.history.datetime", FakeDateTime)
        save_run(
            files=["a.jpg"],
            options={"formato": formato, "calidad": 90},
            patron="test",
            formato=formato,
            calidad=90,
            resize=None,
            ok_count=ok,
            err_count=err,
            run_type=run_type,
            duration_ms=dur,
        )
    return db_file


def test_history_list_filters_by_date_range(seeded_db) -> None:
    result = HANDLERS["history_list"]({"date_from": "2026-01-10T00:00:00", "date_to": "2026-01-31T23:59:59"})
    timestamps = [r["timestamp"] for r in result["runs"]]
    assert any("2026-01-15" in ts for ts in timestamps)
    assert not any("2026-01-01" in ts for ts in timestamps)
    assert not any("2026-02-01" in ts for ts in timestamps)


def test_history_save_receipt_survives_replay_concurrency_and_restart(
    seeded_db: Path,
) -> None:
    params = {"operation_id": str(uuid4()), "files": ["fixture.jpg"], "options": {"formato": "PNG", "calidad": 90}}
    query = {"operation_id": params["operation_id"]}
    assert HANDLERS["history_save_status"](query) == {"id": None}
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(HANDLERS["history_save"], (params, params))
    assert first == second
    close_connection()
    assert HANDLERS["history_save_status"](query) == first
    with pytest.raises(ValueError, match="otros datos"):
        HANDLERS["history_save"]({**params, "files": ["different.jpg"]})
    with sqlite3.connect(seeded_db) as conn:
        assert conn.execute("SELECT count(*) FROM historial").fetchone()[0] == 4
    assert HANDLERS["history_delete"](first) == {"deleted_id": first["id"]}
    assert HANDLERS["history_save"](params) == first
    assert all(run["id"] != first["id"] for run in HANDLERS["history_list"]({})["runs"])


def test_history_save_rolls_back_when_receipt_cannot_be_recorded(seeded_db: Path) -> None:
    conn = get_connection(seeded_db)
    conn.execute("""
        CREATE TRIGGER reject_history_receipt BEFORE INSERT ON historial_save_receipts
        BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END
    """)
    params = {"operation_id": str(uuid4()), "files": ["fixture.jpg"]}
    with pytest.raises(sqlite3.IntegrityError, match="fixture receipt failure"):
        HANDLERS["history_save"](params)
    assert conn.execute("SELECT count(*) FROM historial").fetchone()[0] == 3
    assert not conn.in_transaction
    conn.execute("DROP TRIGGER reject_history_receipt")
    assert HANDLERS["history_save"](params)["id"] > 0


def test_history_list_combines_type_and_date(seeded_db) -> None:
    result = HANDLERS["history_list"]({
        "run_type": "formato",
        "date_from": "2026-01-01T00:00:00",
        "date_to": "2026-12-31T23:59:59",
    })
    assert len(result["runs"]) == 1
    assert result["runs"][0]["run_type"] == "formato"


def test_history_export_csv_with_filter(seeded_db) -> None:
    result = HANDLERS["history_export"]({
        "run_type": "conversion",
        "date_from": "2026-01-01T00:00:00",
        "date_to": "2026-01-31T23:59:59",
    })
    assert result["count"] == 2
    text = base64.b64decode(result["csv"]).decode("utf-8")
    reader = csv.DictReader(io.StringIO(text))
    rows = list(reader)
    assert len(rows) == 2
    columns = reader.fieldnames or []
    for required in ("id", "run_type", "timestamp", "duration_ms", "app_version", "schema_version"):
        assert required in columns


def test_history_export_csv_by_ids(seeded_db) -> None:
    db_file = seeded_db
    import sqlite3
    with sqlite3.connect(str(db_file)) as conn:
        ids = [row[0] for row in conn.execute("SELECT id FROM historial ORDER BY id LIMIT 2").fetchall()]

    result = HANDLERS["history_export"]({"ids": ids})
    assert result["count"] == 2
    text = base64.b64decode(result["csv"]).decode("utf-8")
    reader = csv.DictReader(io.StringIO(text))
    rows = list(reader)
    exported_ids = {int(r["id"]) for r in rows}
    assert exported_ids == set(ids)


def test_history_export_csv_skips_missing_ids(seeded_db) -> None:
    result = HANDLERS["history_export"]({"ids": [1, 999, 2]})
    assert result["count"] == 2


def test_history_delete_many(seeded_db) -> None:
    result = HANDLERS["history_delete_many"]({"ids": [1, 2]})
    assert result == {"deleted_count": 2, "requested": 2}
    remaining = HANDLERS["history_list"]({})["runs"]
    assert len(remaining) == 1


def test_history_export_csv_drops_missing_gracefully(seeded_db) -> None:
    result = HANDLERS["history_export"]({"ids": [998, 999]})
    assert result["count"] == 0
    text = base64.b64decode(result["csv"]).decode("utf-8")
    rows = list(csv.DictReader(io.StringIO(text)))
    assert rows == []


def test_history_export_csv_neutraliza_formulas(seeded_db) -> None:
    save_run(
        files=["a.jpg"],
        options={"formato": "JPEG", "calidad": 90},
        patron="=HYPERLINK(\"http://evil.example\",\"gano\")",
        formato="=cmd|'/c calc'!A1",
        calidad=90,
        resize=None,
        ok_count=1,
        err_count=0,
        run_type="conversion",
        duration_ms=10,
    )
    result = HANDLERS["history_export"]({})
    text = base64.b64decode(result["csv"]).decode("utf-8")
    assert not any(line.startswith("=") for line in text.splitlines())
    assert "'=HYPERLINK" in text
    assert "'=cmd" in text


def test_history_get_returns_run_with_parsed_json(seeded_db) -> None:
    result = HANDLERS["history_get"]({"id": 1})
    run = result["run"]
    assert run["id"] == 1
    assert isinstance(run["files"], list)
    assert isinstance(run["options"], dict)


def test_history_get_raises_for_missing_id(seeded_db) -> None:
    with pytest.raises(ValueError, match="Run not found: 999999"):
        HANDLERS["history_get"]({"id": 999999})


def test_history_get_rejects_invalid_id(seeded_db) -> None:
    with pytest.raises(ValueError, match="id inválido"):
        HANDLERS["history_get"]({})
