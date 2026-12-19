from __future__ import annotations

import importlib
import os
import subprocess
import sys
import time
from contextlib import nullcontext
from pathlib import Path

import pytest


def test_core_startup_defers_template_excel_and_pdf_dependencies(tmp_path: Path) -> None:
    subprocess.run(
        [sys.executable, "-c", """
import sys
before = set(sys.modules)
from backend.main import HANDLERS
assert not HANDLERS.warm_core()
assert not (set(sys.modules) - before) & {'jinja2', 'zipfile', 'shutil', 'tempfile', 'csv'}
from backend.core.formatos import list_formats
list_formats()
assert 'pypdf' not in sys.modules
from backend.handlers.templates import template_get, templates_list
templates = templates_list({})["templates"]
assert 'jinja2' not in sys.modules
template_get({"name": templates[0]["filename"]})
assert 'jinja2' in sys.modules
"""],
        check=True,
        env={**os.environ, "LOCALAPPDATA": str(tmp_path), "XDG_DATA_HOME": str(tmp_path), "HOME": str(tmp_path)},
    )


def test_fichas_create_resolves_without_waiting_on_heavy_imports(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.handlers import HandlerRegistry

    heavy = {
        "backend.handlers.conversion",
        "backend.handlers.sellador",
        "backend.handlers.ubicaciones",
        "backend.handlers.panel_aviso_corte",
        "backend.handlers.optimizer",
        "backend.handlers.formatos",
    }
    for name in heavy:
        importlib.import_module(name)

    orig_import = importlib.import_module
    sleeps = {"n": 0}

    def slow_import(name: str, package: str | None = None):
        if name in heavy:
            sleeps["n"] += 1
            time.sleep(5)
        return orig_import(name, package)

    monkeypatch.setattr(importlib, "import_module", slow_import)

    reg = HandlerRegistry()
    t0 = time.perf_counter()
    handler = reg.get("fichas_tecnicas_create")
    elapsed = time.perf_counter() - t0

    assert handler is not None
    assert elapsed < 2.0, f"expected <2s lazy resolve, got {elapsed:.2f}s (heavy sleeps={sleeps['n']})"
    assert sleeps["n"] == 0, "fichas resolve must not import heavy unrelated modules"


def test_technical_reports_create_resolves_without_waiting_on_heavy_imports(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.handlers import HandlerRegistry

    heavy = {
        "backend.handlers.conversion",
        "backend.handlers.sellador",
        "backend.handlers.ubicaciones",
        "backend.handlers.panel_aviso_corte",
    }
    for name in heavy:
        importlib.import_module(name)

    orig_import = importlib.import_module

    def slow_import(name: str, package: str | None = None):
        if name in heavy:
            time.sleep(5)
        return orig_import(name, package)

    monkeypatch.setattr(importlib, "import_module", slow_import)

    reg = HandlerRegistry()
    t0 = time.perf_counter()
    handler = reg.get("technical_reports_create")
    elapsed = time.perf_counter() - t0

    assert handler is not None
    assert elapsed < 2.0, f"expected <2s lazy resolve, got {elapsed:.2f}s"


def test_unknown_method_does_not_eager_load_all_modules(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.handlers import HandlerRegistry

    imports: list[str] = []
    orig_import = importlib.import_module

    def tracking_import(name: str, package: str | None = None):
        if name.startswith("backend.handlers."):
            imports.append(name)
        return orig_import(name, package)

    monkeypatch.setattr(importlib, "import_module", tracking_import)

    reg = HandlerRegistry()
    assert "nonexistent_method" not in reg
    assert imports == []


def test_warm_core_skips_deferred_modules(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.handlers import (
        _CORE_HANDLER_MODULES,
        _DEFERRED_HANDLER_MODULES,
        _POST_READY_HANDLER_MODULES,
        HandlerRegistry,
    )

    imported: list[str] = []
    orig_import = importlib.import_module

    def tracking_import(name: str, package: str | None = None):
        if name.startswith("backend.handlers."):
            imported.append(name)
        return orig_import(name, package)

    monkeypatch.setattr(importlib, "import_module", tracking_import)

    reg = HandlerRegistry()
    for name in _CORE_HANDLER_MODULES:
        importlib.import_module(name)
    imported.clear()

    reg.warm_core()
    deferred_hits = [m for m in imported if m in _DEFERRED_HANDLER_MODULES]
    assert deferred_hits == [], f"warm_core must not import deferred: {deferred_hits}"
    post_hits = [m for m in imported if m in _POST_READY_HANDLER_MODULES]
    assert post_hits == [], f"warm_core must not import post-ready: {post_hits}"


def test_warm_core_excludes_pillow_conversion() -> None:
    from backend.handlers import _CORE_HANDLER_MODULES, _POST_READY_HANDLER_MODULES

    assert "backend.handlers.conversion" not in _CORE_HANDLER_MODULES
    assert "backend.handlers.conversion" in _POST_READY_HANDLER_MODULES
    assert "backend.handlers.canvas" in _POST_READY_HANDLER_MODULES


def test_post_ready_methods_resolve_without_prior_warm_core_of_those_modules(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.handlers import (
        _CORE_HANDLER_MODULES,
        _POST_READY_HANDLER_MODULES,
        HandlerRegistry,
    )

    imported: list[str] = []
    orig_import = importlib.import_module

    def tracking_import(name: str, package: str | None = None):
        if name.startswith("backend.handlers."):
            imported.append(name)
        return orig_import(name, package)

    monkeypatch.setattr(importlib, "import_module", tracking_import)

    reg = HandlerRegistry()
    for name in _CORE_HANDLER_MODULES:
        orig_import(name)
    imported.clear()
    reg.warm_core()
    assert all(m not in imported for m in _POST_READY_HANDLER_MODULES)

    imported.clear()
    preview = reg.get("preview")
    assert preview is not None
    assert "backend.handlers.conversion" in imported

    imported.clear()
    canvas_list = reg.get("canvas_list")
    assert canvas_list is not None
    assert "backend.handlers.canvas" in imported


def test_warm_core_faster_than_full_warm_when_deferred_are_slow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.handlers import (
        _CORE_HANDLER_MODULES,
        _DEFERRED_HANDLER_MODULES,
        HandlerRegistry,
    )

    for name in (*_CORE_HANDLER_MODULES, *_DEFERRED_HANDLER_MODULES):
        importlib.import_module(name)

    orig_import = importlib.import_module

    def slow_deferred(name: str, package: str | None = None):
        if name in _DEFERRED_HANDLER_MODULES:
            time.sleep(0.05)
        return orig_import(name, package)

    monkeypatch.setattr(importlib, "import_module", slow_deferred)

    core_reg = HandlerRegistry()
    t0 = time.perf_counter()
    core_reg.warm_core()
    core_ms = (time.perf_counter() - t0) * 1000

    full_reg = HandlerRegistry()
    t1 = time.perf_counter()
    full_reg.warm()
    full_ms = (time.perf_counter() - t1) * 1000

    assert core_ms < full_ms, f"expected warm_core ({core_ms:.0f}ms) < warm all ({full_ms:.0f}ms)"
    assert full_ms - core_ms >= 200, f"expected >=200ms gap, got core={core_ms:.0f} full={full_ms:.0f}"


def test_every_electron_backend_method_resolves() -> None:
    import json
    from pathlib import Path

    from backend.core.ipc_catalog import handler_module_for
    from backend.handlers import HandlerRegistry

    catalog_path = Path(__file__).resolve().parent.parent / "shared" / "ipc-method-catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    methods = [
        name
        for name, entry in catalog["methods"].items()
        if str(entry.get("handler", "")).startswith("backend:")
    ]
    assert methods

    unmapped = [m for m in methods if handler_module_for(m) is None]
    assert unmapped == []

    reg = HandlerRegistry()
    unresolved = [m for m in methods if reg.get(m) is None]
    assert unresolved == []


def test_sync_resolve_during_post_ready_warm_does_not_deadlock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sys
    import threading
    import types

    from backend.handlers import HandlerRegistry

    canvas_started = threading.Event()
    release_canvas = threading.Event()
    orig_import = importlib.import_module

    def gated_import(name: str, package: str | None = None):
        if name == "backend.handlers.canvas":
            canvas_started.set()
            release_canvas.wait(timeout=60)
        return orig_import(name, package)

    monkeypatch.setattr(importlib, "import_module", gated_import)
    fake_pdf_html = types.SimpleNamespace(write_pdf_sanitized=lambda html: b"%PDF-fake")
    monkeypatch.setitem(sys.modules, "backend.utils.pdf_html", fake_pdf_html)

    reg = HandlerRegistry()
    warm_done = threading.Event()

    def do_warm() -> None:
        try:
            reg.warm_post_ready()
        finally:
            warm_done.set()

    threading.Thread(target=do_warm, daemon=True).start()
    assert canvas_started.wait(timeout=30), "post-ready warm never reached canvas import"

    reader_done = threading.Event()
    result: dict[str, object] = {}

    def do_reader() -> None:
        try:
            result["handler"] = reg.get("process_status")
        finally:
            reader_done.set()

    reader_thread = threading.Thread(target=do_reader, daemon=True)
    reader_thread.start()
    time.sleep(0.5)
    release_canvas.set()

    assert reader_done.wait(timeout=60), "reader quedó en deadlock contra warm_post_ready"
    assert result["handler"] is not None
    assert warm_done.wait(timeout=120)


@pytest.mark.parametrize("available_mib, expected_scan", [(700, False), (2047, False), (2048, True)])
def test_startup_preserves_canvas_recovery_and_defers_optional_work(
    monkeypatch: pytest.MonkeyPatch, available_mib: int, expected_scan: bool,
) -> None:
    import backend.core.canvas.store as canvas_store
    from backend.core import scheduler
    from backend.handlers import WARM_CRITICAL_DONE, HandlerRegistry

    monkeypatch.setenv("ANTARES_MEMORY_PRESSURE_FORCE", "1")
    monkeypatch.delenv("ANTARES_MEMORY_PRESSURE_DISABLE", raising=False)
    monkeypatch.setattr(scheduler, "_available_bytes", lambda: available_mib * 1024 * 1024)
    events: list[str] = []

    class Store:
        def list_documents(self) -> None:
            events.append("scan")

    def open_store() -> Store:
        events.append("recovery")
        return Store()

    monkeypatch.setattr(canvas_store, "get_canvas_store", open_store)
    monkeypatch.setattr(WARM_CRITICAL_DONE, "set", lambda: events.append("ready"))
    reg = HandlerRegistry()
    monkeypatch.setattr(reg, "_warm_formatos_core", lambda: events.append("formats"))
    monkeypatch.setattr(reg, "_warm_history_schema", lambda: events.append("history"))
    reg.warm_post_ready()
    expected = ["ready", "recovery"] + (["scan", "formats", "history"] if expected_scan else [])
    assert events == expected
    assert (reg.get_loaded("preview") is not None) == expected_scan
    assert callable(reg.get("preview"))
    assert callable(reg.get("canvas_list"))


def test_warm_post_ready_releases_critical_waiters_before_formatos_warm(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import sys
    import types

    from backend.handlers import WARM_CRITICAL_DONE, HandlerRegistry

    order: list[str] = []
    monkeypatch.setattr(WARM_CRITICAL_DONE, "set", lambda: order.append("critical_done"), raising=False)

    fake_pdf_html = types.SimpleNamespace(write_pdf_sanitized=lambda html: b"%PDF-fake")
    monkeypatch.setitem(sys.modules, "backend.utils.pdf_html", fake_pdf_html)
    monkeypatch.setattr("backend.handlers.serialized_import", nullcontext)

    reg = HandlerRegistry()
    monkeypatch.setattr(reg, "warm", lambda modules=None: order.append("handler_warm"))
    monkeypatch.setattr(reg, "_warm_formatos_core", lambda: order.append("formatos_import"))

    reg.warm_post_ready()

    assert "critical_done" in order, "WARM_CRITICAL_DONE must be set during warm_post_ready"
    assert "formatos_import" in order, "formatos warm must run during warm_post_ready"
    assert order.index("critical_done") < order.index("formatos_import"), (
        f"formatos warm must run after critical release, got order={order}"
    )


def test_warm_post_ready_releases_critical_waiters_before_canvas_store_scan(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import backend.core.canvas.store as canvas_store_module
    from backend.handlers import WARM_CRITICAL_DONE, HandlerRegistry

    order: list[str] = []
    monkeypatch.setattr(WARM_CRITICAL_DONE, "set", lambda: order.append("critical_done"), raising=False)

    class FakeStore:
        def list_documents(self) -> list:
            order.append("canvas_store_scan")
            return []

    monkeypatch.setattr(canvas_store_module, "get_canvas_store", lambda: FakeStore())

    reg = HandlerRegistry()
    monkeypatch.setattr(reg, "warm", lambda modules=None: order.append("handler_warm"))
    monkeypatch.setattr(reg, "_warm_formatos_core", lambda: None)

    reg.warm_post_ready()

    assert order.index("critical_done") < order.index("canvas_store_scan"), (
        f"canvas store scan must run after critical release, got order={order}"
    )
    assert order.index("handler_warm") < order.index("critical_done"), (
        f"critical release must wait for handler modules only, got order={order}"
    )


def test_warm_formatos_core_failure_is_non_fatal(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.handlers import HandlerRegistry

    real_import = importlib.import_module

    def failing_import(name: str, package: str | None = None):
        if name == "backend.core.formatos":
            raise ImportError("boom")
        return real_import(name, package)

    monkeypatch.setattr(importlib, "import_module", failing_import)
    monkeypatch.setattr("backend.handlers.serialized_import", nullcontext)

    reg = HandlerRegistry()
    reg._warm_formatos_core()


def test_warm_core_does_not_import_formatos_core(monkeypatch: pytest.MonkeyPatch) -> None:
    import sys

    from backend.handlers import HandlerRegistry

    saved = sys.modules.pop("backend.core.formatos", None)
    try:
        reg = HandlerRegistry()
        reg.warm_core()
        assert "backend.core.formatos" not in sys.modules
    finally:
        if saved is not None:
            sys.modules["backend.core.formatos"] = saved
