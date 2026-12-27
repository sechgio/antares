from __future__ import annotations

from pathlib import Path

import pytest


def test_reused_sqlite_connection_uses_bounded_default_settings(tmp_path, monkeypatch) -> None:
    from backend.core.repository import close_connection, get_connection

    monkeypatch.delenv("ANTARES_SQLITE_TEMP_STORE", raising=False)
    db_path = tmp_path / "test.db"
    try:
        conn = get_connection(db_path)
        assert get_connection(db_path) is conn
        assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        assert conn.execute("PRAGMA synchronous").fetchone()[0] == 1
        assert -16000 <= conn.execute("PRAGMA cache_size").fetchone()[0] <= -4000
        assert conn.execute("PRAGMA temp_store").fetchone()[0] == 1
        assert conn.execute("PRAGMA mmap_size").fetchone()[0] <= 16 * 1024 * 1024
    finally:
        close_connection()


def test_sqlite_temp_store_can_be_configured_to_use_memory(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    from backend.core.repository import close_connection, get_connection

    monkeypatch.setenv("ANTARES_SQLITE_TEMP_STORE", "MEMORY")
    try:
        conn = get_connection(tmp_path / "mem.db")
        assert conn.execute("PRAGMA temp_store").fetchone()[0] == 2
    finally:
        close_connection()


def test_read_connection_is_readonly(tmp_path) -> None:
    from backend.core.repository import close_connection, get_connection, get_read_connection

    db_path = tmp_path / "ro.db"
    try:
        write = get_connection(db_path)
        write.execute("CREATE TABLE t (id INTEGER)")
        write.execute("INSERT INTO t (id) VALUES (1)")
        write.commit()

        read = get_read_connection(db_path)
        row = read.execute("SELECT id FROM t").fetchone()
        assert row[0] == 1
        import sqlite3

        try:
            read.execute("INSERT INTO t (id) VALUES (2)")
            raise AssertionError("read connection allowed INSERT")
        except sqlite3.OperationalError as exc:
            assert "readonly" in str(exc).lower() or "read-only" in str(exc).lower()
    finally:
        close_connection()


def test_batch_lookup_respects_sqlite_param_limit(tmp_path, monkeypatch) -> None:
    from backend.core import database as db
    from backend.core.config_fields import save_fields
    from backend.core.database import buscar_por_columna
    from backend.core.repository import _db_lock, close_connection, get_connection

    db_file = tmp_path / "test_audit.db"
    monkeypatch.setattr(db, "get_db_path", lambda: db_file)
    monkeypatch.setattr(
        "backend.core.config_fields._config_file",
        lambda: tmp_path / "fields_config.json",
    )
    save_fields([
        {"name": "codigo", "type": "TEXT", "required": True, "unique": True},
        {"name": "nombre", "type": "TEXT"},
    ])
    db.init_db()

    try:
        conn = get_connection(db_file)
        values = [(f"CODE_{i:04d}",) for i in range(1000)]
        conn.executemany("INSERT INTO imagenes (codigo) VALUES (?)", values)
        conn.commit()

        codes = [f"CODE_{i:04d}" for i in range(2000)]
        with _db_lock:
            result = buscar_por_columna(codes, "codigo")

        assert len(result) == 1000, f"Expected 1000 results, got {len(result)}"
    finally:
        close_connection()


def test_get_all_does_not_renormalize_stored_items(tmp_path) -> None:
    from backend.core.json_store import JsonDocumentStore

    calls = 0

    def counting(item):
        nonlocal calls
        calls += 1
        return dict(item)

    store = JsonDocumentStore(tmp_path / "s.json", counting)
    store.insert({"id": "a", "title": "x"})
    calls = 0
    store.get_all()
    store.get("a")
    assert calls == 0


def test_warm_prewarms_history_schema_without_pandas_sync() -> None:
    import inspect

    from backend.handlers import HandlerRegistry

    post_ready = inspect.getsource(HandlerRegistry.warm_post_ready)
    assert "self._warm_history_schema()" in post_ready
    post_ready += inspect.getsource(HandlerRegistry._warm_history_schema)
    post_ready += inspect.getsource(HandlerRegistry._recover_canvas_store)
    assert "_ensure_table" in post_ready
    post_ready_imports = [
        ln.strip() for ln in post_ready.splitlines() if ln.strip().startswith("import ")
    ]
    assert not any("pandas" in ln or "openpyxl" in ln for ln in post_ready_imports)

    assert "write_pdf_sanitized" not in post_ready
    assert "pdf_html" not in post_ready


def test_cold_imports_are_serialized_against_cextension_deadlock() -> None:
    import inspect

    from backend.core import database as db
    from backend.core import excel_table
    from backend.handlers import history as history_handlers
    from backend.utils import pdf_html

    import_source = inspect.getsource(db.importar_excel)
    assert "serialized_import" in import_source
    assert "load_workbook" in import_source
    assert "import pandas" not in import_source
    export_source = inspect.getsource(db.exportar_excel)
    assert "write_table" in export_source
    analyze_source = inspect.getsource(db.parse_id_rename_mapping_full)
    assert "read_table" in analyze_source
    assert "serialized_import" in inspect.getsource(excel_table.read_table)
    assert "serialized_import" in inspect.getsource(excel_table.write_table)
    pdf_source = inspect.getsource(pdf_html.write_pdf_sanitized)
    assert "serialized_import" in pdf_source
    assert "from weasyprint import HTML" in pdf_source

    from backend.core.panel_aviso_corte.importer import parse_excel_bytes
    importer_source = inspect.getsource(parse_excel_bytes)
    assert "serialized_import" in importer_source
    assert "import openpyxl" in importer_source

    handler_source = inspect.getsource(history_handlers)
    assert "def _core_history" in handler_source
    assert "with serialized_import():" in handler_source

    from backend.core import ipc_catalog

    validator_source = inspect.getsource(ipc_catalog._schema_validator_for)
    assert "serialized_import" in validator_source


def test_cold_import_requests_wait_for_warm_critical(monkeypatch) -> None:
    import backend.main as main
    from backend.handlers import HandlerRegistry

    assert "db_import" in main._WARM_WAIT_METHODS
    assert "preview" in main._WARM_WAIT_METHODS
    assert "technical_reports_render_html" in main._WARM_WAIT_METHODS
    assert "canvas_save" not in main._WARM_WAIT_METHODS
    assert "canvas_get" not in main._WARM_WAIT_METHODS
    assert "version" not in main._WARM_WAIT_METHODS
    assert "process_status" not in main._WARM_WAIT_METHODS

    import inspect

    source = inspect.getsource(HandlerRegistry.warm_post_ready)
    assert "WARM_CRITICAL_DONE.set()" in source
    assert "self._recover_canvas_store(" in source
    assert source.index("WARM_CRITICAL_DONE.set()") < source.index("self._recover_canvas_store(")
    assert "list_documents" in inspect.getsource(HandlerRegistry._recover_canvas_store)

    waited: list[float | None] = []

    class FakeEvent:
        def wait(self, timeout: float | None = None) -> bool:
            waited.append(timeout)
            return True

    monkeypatch.setattr(main, "WARM_CRITICAL_DONE", FakeEvent())
    responses: list[tuple] = []
    monkeypatch.setattr(
        main,
        "send_response",
        lambda result, msg_id, **kw: responses.append((result, msg_id)),
    )

    main._dispatch(lambda _p: {"ok": True}, {}, "w1", "db_import")
    assert len(waited) == 1, "db_import must wait for the warm"
    main._dispatch(lambda _p: {"ok": True}, {}, "w2", "version")
    assert len(waited) == 1, "version must not wait for the warm"
    main._dispatch(lambda _p: {"ok": True}, {}, "w3", "canvas_save")
    assert len(waited) == 1, "canvas_save must not wait for the warm"
    assert len(responses) == 3


def test_json_document_store_uses_compact_serialization(tmp_path) -> None:
    from backend.core.json_store import JsonDocumentStore

    db_path = tmp_path / "store.json"
    store = JsonDocumentStore(db_path, lambda d: d)
    store._items = {
        "1": {"id": "1", "title": "Doc 1", "data": [1, 2, 3]},
        "2": {"id": "2", "title": "Doc 2", "data": [4, 5, 6]},
    }
    store._save(store._items)

    raw_text = db_path.read_text(encoding="utf-8")
    assert "\n" not in raw_text
    assert ": " not in raw_text
    assert ", " not in raw_text
    assert '{"1":{"id":"1"' in raw_text or '{"2":{"id":"2"' in raw_text


