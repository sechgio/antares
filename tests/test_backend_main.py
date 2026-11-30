import json
import logging
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import Future
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from backend import main as backend_main
from backend.core.scheduler import WorkScheduler

pytestmark = pytest.mark.usefixtures("isolated_mcp_stdio_pool")


class _ImmediateThread:
    def __init__(self, *args, target=None, **kwargs):
        self._target = target

    def start(self) -> None:
        if self._target:
            self._target()

    def is_alive(self) -> bool:
        return False

    def join(self, timeout: float | None = None) -> None:
        return None


class _ShutdownRecorderScheduler:
    def __init__(self, events: list[str]) -> None:
        self._events = events

    def shutdown(self, *, wait: bool) -> None:
        assert wait is True
        self._events.append("scheduler_shutdown")


def _run_main_until_eof(monkeypatch, *, warm_env: str | None) -> dict[str, int]:
    counts = {"warm_deferred": 0}

    if warm_env is None:
        monkeypatch.delenv("ANTARES_WARM_DEFERRED", raising=False)
    else:
        monkeypatch.setenv("ANTARES_WARM_DEFERRED", warm_env)

    monkeypatch.setattr(backend_main, "init_db", lambda: None)

    class FakeHandlers:
        def warm_core(self) -> None:
            pass

        def warm_deferred(self) -> None:
            counts["warm_deferred"] += 1

        def warm_post_ready(self) -> None:
            pass

        def get(self, _method: str):
            return None

        def get_loaded(self, _method: str, default=None):
            return default

        def is_known(self, _method: str) -> bool:
            return False

    monkeypatch.setattr(backend_main, "HANDLERS", FakeHandlers())

    monkeypatch.setattr(backend_main.threading, "Thread", _ImmediateThread)

    def fake_notify(method: str, params: dict) -> None:
        pass

    monkeypatch.setattr(backend_main, "send_notification", fake_notify)
    monkeypatch.setattr(backend_main, "read_message", lambda: None)
    monkeypatch.setattr(backend_main, "close_connection", lambda: None)

    scheduler = MagicMock()
    monkeypatch.setattr(backend_main, "get_scheduler", lambda: scheduler)

    backend_main.main()
    scheduler.shutdown.assert_called_once_with(wait=True)
    return counts


def test_main_warms_deferred_for_true_yes_env(monkeypatch) -> None:
    for value in ("true", "YES"):
        counts = _run_main_until_eof(monkeypatch, warm_env=value)
        assert counts["warm_deferred"] == 1, f"expected warm for ANTARES_WARM_DEFERRED={value!r}"


def test_backend_boot_smoke_ready_and_lazy_deferred_methods(tmp_path: Path) -> None:
    root = Path(__file__).resolve().parent.parent
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    env["LOCALAPPDATA"] = str(tmp_path)
    env["XDG_DATA_HOME"] = str(tmp_path / "xdg")
    env.pop("ANTARES_WARM_DEFERRED", None)

    proc = subprocess.Popen(
        [sys.executable, str(root / "backend" / "main.py")],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=str(root),
        env=env,
    )
    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None

    stderr_lines: list[str] = []

    def _drain_stderr() -> None:
        assert proc.stderr is not None
        for err_line in iter(proc.stderr.readline, b""):
            stderr_lines.append(err_line.decode("utf-8", "replace"))

    drainer = threading.Thread(target=_drain_stderr, daemon=True)
    drainer.start()

    def _readline(timeout_s: float = 30.0) -> dict:
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                err = "".join(stderr_lines[-20:])
                raise AssertionError(f"stdout EOF before message; stderr tail:\n{err}")
            return json.loads(line.decode("utf-8"))
        raise AssertionError("timeout waiting for backend line")

    try:
        ready = None
        deadline = time.time() + 30
        while time.time() < deadline:
            msg = _readline(timeout_s=max(1.0, deadline - time.time()))
            if msg.get("method") == "ready":
                ready = msg
                break
        assert ready is not None, "backend did not emit ready"
        assert ready.get("params", {}).get("status") == "ok"

        def rpc(method: str, mid: int, params: dict | None = None) -> dict:
            req = {"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}}
            proc.stdin.write((json.dumps(req) + "\n").encode("utf-8"))
            proc.stdin.flush()
            deadline_rpc = time.time() + 20
            while time.time() < deadline_rpc:
                msg = _readline(timeout_s=max(1.0, deadline_rpc - time.time()))
                if msg.get("id") == mid:
                    return msg
            raise AssertionError(f"timeout waiting for response id={mid} ({method})")

        version = rpc("version", 1)
        assert "result" in version and "error" not in version

        canvas = rpc("canvas_list", 2)
        assert canvas.get("error", {}).get("code") != -32601, canvas

        sellador = rpc("sellador_apply", 3, {})
        assert sellador.get("error", {}).get("code") != -32601, sellador
        assert "error" in sellador or "result" in sellador

        formatos = rpc("formatos_list", 4)
        assert formatos.get("error", {}).get("code") != -32601, formatos
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


def test_utf8_locale_candidates_on_windows_exclude_bare_es_mx(monkeypatch) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    candidates = backend_main._utf8_locale_candidates()
    assert "es-MX" not in candidates
    assert "es-MX.UTF-8" in candidates
    assert "Spanish_Mexico.UTF-8" in candidates


def test_future_callback_logs_unhandled_handler_errors(monkeypatch) -> None:
    logged = []
    monkeypatch.setattr(backend_main.logger, "exception", lambda *args: logged.append(args))

    future = Future()
    future.set_exception(RuntimeError("boom"))

    backend_main._log_future_exception(future)

    assert logged
    assert "Handler raised" in logged[0][0]


def test_dispatch_uses_heavy_scheduler_for_heavy_methods(monkeypatch) -> None:
    calls = []

    class FakeScheduler:
        def submit_heavy(self, fn, *args, **kwargs):
            calls.append(("heavy", args[3]))
            future = Future()
            future.set_result(None)
            return future

        def submit_light(self, fn, *args, **kwargs):
            calls.append(("light", args[3]))
            future = Future()
            future.set_result(None)
            return future

    monkeypatch.setattr(backend_main, "get_scheduler", lambda: FakeScheduler())
    monkeypatch.setattr(backend_main, "_dispatch", lambda *args: None)

    backend_main._submit_handler(lambda _params: {}, {}, "1", "db_import")
    backend_main._submit_handler(lambda _params: {}, {}, "2", "version")
    backend_main._submit_handler(lambda _params: {}, {}, "3", "fichas_tecnicas_render_html")
    backend_main._submit_handler(lambda _params: {}, {}, "4", "evidencia_volanteo_render")

    assert calls == [
        ("heavy", "db_import"),
        ("light", "version"),
        ("heavy", "fichas_tecnicas_render_html"),
        ("heavy", "evidencia_volanteo_render"),
    ]


def test_maybe_log_ipc_timing_logs_slow_handlers(monkeypatch) -> None:
    logged: list[tuple] = []
    monkeypatch.delenv("ANTARES_IPC_TELEMETRY", raising=False)
    monkeypatch.setattr(
        backend_main,
        "log_event",
        lambda _logger, level, event, **fields: logged.append((level, event, fields)),
    )

    backend_main._maybe_log_ipc_timing("canvas_save", 100.0, ok=True)
    assert logged == []

    backend_main._maybe_log_ipc_timing("canvas_save", 6_000.0, ok=True)
    assert len(logged) == 1
    level, event, fields = logged[0]
    assert level == logging.WARNING
    assert event == "backend.ipc.timing"
    assert fields["method"] == "canvas_save"
    assert fields["duration_ms"] == 6000
    assert fields["outcome"] == "success"
    assert fields["reason"] == "slow"
    assert "elapsed_ms" in fields["message"]


def test_maybe_log_ipc_timing_verbose_logs_fast_handlers(monkeypatch) -> None:
    logged: list[tuple] = []
    monkeypatch.setenv("ANTARES_IPC_TELEMETRY", "1")
    monkeypatch.setattr(
        backend_main,
        "log_event",
        lambda _logger, level, event, **fields: logged.append((level, event, fields)),
    )

    backend_main._maybe_log_ipc_timing("version", 2.0, ok=True)
    assert len(logged) == 1
    _level, event, fields = logged[0]
    assert event == "backend.ipc.timing"
    assert fields["method"] == "version"
    assert fields["duration_ms"] == 2
    assert fields["outcome"] == "success"
    assert "reason" not in fields


def test_maybe_log_ipc_timing_samples_successes_and_keeps_fast_failures(monkeypatch) -> None:
    logged: list[tuple] = []
    monkeypatch.delenv("ANTARES_IPC_TELEMETRY", raising=False)
    monkeypatch.setattr(
        backend_main,
        "log_event",
        lambda _logger, level, event, **fields: logged.append((level, event, fields)),
    )
    monkeypatch.setattr(backend_main.zlib, "crc32", lambda _value: 0)

    backend_main._maybe_log_ipc_timing("version", 2.0, ok=True, request_id="sampled-request")
    assert len(logged) == 1
    assert logged[0][1] == "backend.ipc.timing"

    logged.clear()
    monkeypatch.setattr(backend_main.zlib, "crc32", lambda _value: 1)
    backend_main._maybe_log_ipc_timing("version", 2.0, ok=True, request_id="unsampled-request")
    assert logged == []

    backend_main._maybe_log_ipc_timing("version", 2.0, ok=False, request_id="failed-request")
    assert len(logged) == 1
    assert logged[0][0] == logging.WARNING
    assert logged[0][2]["outcome"] == "failed"


def test_heartbeat_loop_emits_backend_heartbeat(monkeypatch) -> None:
    logged: list[tuple] = []
    monkeypatch.setattr(
        backend_main,
        "log_event",
        lambda _logger, level, event, **fields: logged.append((level, event, fields)),
    )
    monkeypatch.setattr(backend_main, "_heartbeat_interval_s", lambda: 0.01)
    monkeypatch.setattr(backend_main, "_heartbeat_process_snapshot", lambda: (12345, 7))

    class FakeScheduler:
        def metrics(self) -> dict:
            return {
                "light_active": 1,
                "light_queued": 0,
                "heavy_active": 0,
                "heavy_queued": 2,
                "light_rejected": 0,
                "heavy_rejected": 1,
                "memory_pressure": True,
                "system_ram_available_mb": 512,
            }

    stop = threading.Event()
    thread = threading.Thread(
        target=backend_main._heartbeat_loop, args=(stop, FakeScheduler()), daemon=True
    )
    thread.start()
    time.sleep(0.05)
    stop.set()
    thread.join(timeout=2)

    assert logged, "heartbeat debe emitir backend.heartbeat"

    level, event, fields = logged[0]
    assert event == "backend.heartbeat"
    assert level == logging.WARNING
    assert fields["bytes"] == 12345
    assert fields["count"] == 7
    assert fields["reason"] == "memory_pressure"
    compact = json.loads(fields["message"])
    assert compact["memory_pressure"] is True
    assert compact["heavy_queued"] == 2


def test_main_emits_ready_immediately_before_reading_stdin(monkeypatch) -> None:
    events: list[str] = []

    monkeypatch.delenv("ANTARES_WARM_DEFERRED", raising=False)
    monkeypatch.setattr(backend_main, "_shutdown_requested", False)
    monkeypatch.setattr(backend_main, "init_db", lambda: events.append("init_db"))
    monkeypatch.setattr(backend_main.HANDLERS, "warm_core", lambda: events.append("warm_core"))
    monkeypatch.setattr(backend_main.HANDLERS, "warm_deferred", lambda: events.append("warm_deferred"))
    monkeypatch.setattr(backend_main.HANDLERS, "warm_post_ready", lambda: events.append("warm_post_ready"))
    monkeypatch.setattr(backend_main.threading, "Thread", _ImmediateThread)
    monkeypatch.setattr(
        backend_main,
        "get_scheduler",
        lambda: events.append("get_scheduler") or _ShutdownRecorderScheduler(events),
    )
    monkeypatch.setattr(
        backend_main,
        "send_notification",
        lambda method, _params: events.append(method),
    )
    monkeypatch.setattr(
        backend_main,
        "read_message",
        lambda: events.append("read_message") or None,
    )
    monkeypatch.setattr(
        backend_main,
        "close_connection",
        lambda: events.append("close_connection"),
    )

    backend_main.main()

    assert events == [
        "init_db",
        "warm_core",
        "get_scheduler",
        "ready",
        "warm_post_ready",
        "read_message",
        "scheduler_shutdown",
        "close_connection",
    ]
    assert "warm_deferred" not in events


def test_main_emits_ready_after_opt_in_warm_deferred(monkeypatch) -> None:
    events: list[str] = []

    monkeypatch.setenv("ANTARES_WARM_DEFERRED", "1")
    monkeypatch.setattr(backend_main, "_shutdown_requested", False)
    monkeypatch.setattr(backend_main, "init_db", lambda: events.append("init_db"))
    monkeypatch.setattr(backend_main.HANDLERS, "warm_core", lambda: events.append("warm_core"))
    monkeypatch.setattr(backend_main.HANDLERS, "warm_deferred", lambda: events.append("warm_deferred"))
    monkeypatch.setattr(backend_main.HANDLERS, "warm_post_ready", lambda: events.append("warm_post_ready"))
    monkeypatch.setattr(backend_main.threading, "Thread", _ImmediateThread)
    monkeypatch.setattr(
        backend_main,
        "get_scheduler",
        lambda: events.append("get_scheduler") or _ShutdownRecorderScheduler(events),
    )
    monkeypatch.setattr(
        backend_main,
        "send_notification",
        lambda method, _params: events.append(method),
    )
    monkeypatch.setattr(
        backend_main,
        "read_message",
        lambda: events.append("read_message") or None,
    )
    monkeypatch.setattr(
        backend_main,
        "close_connection",
        lambda: events.append("close_connection"),
    )

    backend_main.main()

    assert events == [
        "init_db",
        "warm_core",
        "warm_deferred",
        "get_scheduler",
        "ready",
        "warm_post_ready",
        "read_message",
        "scheduler_shutdown",
        "close_connection",
    ]


def test_main_does_not_emit_ready_if_shutdown_arrives_during_startup(monkeypatch) -> None:
    notifications: list[str] = []

    class FakeScheduler:
        def __init__(self) -> None:
            backend_main._shutdown_requested = True

        def shutdown(self, *, wait: bool) -> None:
            assert wait is True

    def fail_if_read() -> None:
        raise AssertionError("stdin must not be read after startup shutdown")

    def fail_if_post_ready() -> None:
        raise AssertionError("post-ready warm must not run when ready is skipped")

    monkeypatch.delenv("ANTARES_WARM_DEFERRED", raising=False)
    monkeypatch.setattr(backend_main, "_shutdown_requested", False)
    monkeypatch.setattr(backend_main, "init_db", lambda: None)
    monkeypatch.setattr(backend_main.HANDLERS, "warm_core", lambda: None)
    monkeypatch.setattr(backend_main.HANDLERS, "warm_deferred", lambda: None)
    monkeypatch.setattr(backend_main.HANDLERS, "warm_post_ready", fail_if_post_ready)
    monkeypatch.setattr(backend_main, "get_scheduler", FakeScheduler)
    monkeypatch.setattr(
        backend_main,
        "send_notification",
        lambda method, _params: notifications.append(method),
    )
    monkeypatch.setattr(backend_main, "read_message", fail_if_read)
    monkeypatch.setattr(backend_main, "close_connection", lambda: None)

    backend_main.main()

    assert notifications == ["backend.shutdown"]


def test_submit_handler_sends_response_when_scheduler_submit_raises(monkeypatch) -> None:

    class BrokenScheduler:
        def submit_heavy(self, fn, *args, **kwargs):
            raise RuntimeError("cannot schedule new futures after shutdown")

        def submit_light(self, fn, *args, **kwargs):
            raise RuntimeError("cannot schedule new futures after shutdown")

        def metrics(self) -> dict:
            return {}

    responses: list[tuple] = []
    monkeypatch.setattr(backend_main, "get_scheduler", lambda: BrokenScheduler())
    monkeypatch.setattr(
        backend_main,
        "send_response",
        lambda result, msg_id, *, error=None, **kw: responses.append((msg_id, error)),
    )

    result = backend_main._submit_handler(lambda _p: {}, {}, "42", "db_import")

    assert result is None
    assert len(responses) == 1, "caller must receive a JSON-RPC error response"
    msg_id = responses[0][0]
    assert msg_id == "42"


def test_conditional_canvas_save_admission_does_not_spill_remote_payload(monkeypatch) -> None:
    from backend.core.exceptions import MemoryPressureError
    from backend.handlers import canvas as canvas_handlers

    class FakeScheduler:
        def metrics(self) -> dict:
            return {}

    payloads: list[object] = []

    def reject(document=None, *, context="canvas_save"):
        payloads.append(document)
        raise MemoryPressureError("Memoria baja")

    monkeypatch.setattr(backend_main, "get_scheduler", lambda: FakeScheduler())
    monkeypatch.setattr(backend_main, "is_memory_pressure", lambda: True)
    monkeypatch.setattr(canvas_handlers, "_check_memory_pressure_or_spill", reject)
    monkeypatch.setattr(backend_main, "send_response", lambda *args, **kwargs: None)
    assert backend_main._submit_handler(
        lambda _params: {}, {"document": {"id": "remote"}, "expected_updated_at": "base"}, "44", "canvas_save",
    ) is None
    assert payloads == [None]


def test_submit_handler_rejects_unexpected_memory_guard_failure(monkeypatch) -> None:
    from backend.handlers import canvas as canvas_handlers

    class FakeScheduler:
        def metrics(self) -> dict:
            return {}

    responses: list[tuple] = []
    monkeypatch.setattr(backend_main, "get_scheduler", lambda: FakeScheduler())

    def fail_memory_check(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("spill guard unavailable")

    monkeypatch.setattr(backend_main, "is_memory_pressure", lambda: True)
    monkeypatch.setattr(
        canvas_handlers,
        "_check_memory_pressure_or_spill",
        fail_memory_check,
    )
    monkeypatch.setattr(
        backend_main,
        "send_response",
        lambda result, msg_id, *, error=None, **kw: responses.append((msg_id, error)),
    )

    result = backend_main._submit_handler(
        lambda _params: {},
        {"document": {"id": "large-doc"}},
        "43",
        "canvas_save",
    )

    assert result is None
    assert responses == [("43", "Backend no disponible: no se pudo comprobar la presión de memoria")]


def test_main_resolves_deferred_method_in_worker_not_reader(monkeypatch) -> None:
    monkeypatch.setattr(backend_main, "init_db", lambda: None)

    loaded: dict[str, object] = {}
    reads: list[str] = []

    class DeferredHandlers:
        def warm_core(self) -> None:
            pass

        def warm_deferred(self) -> None:
            pass

        def warm_post_ready(self) -> None:
            pass

        def get(self, method: str, default=None):
            reads.append(method)
            return loaded.get(method, default)

        def get_loaded(self, method: str, default=None):
            return loaded.get(method, default)

        def is_known(self, method: str) -> bool:
            return method == "generar_ubicaciones"

    calls: list[tuple] = []

    class FakeScheduler:
        def submit_light(self, fn, *args, **kwargs):
            calls.append(("light", args))
            return None

        def submit_heavy(self, fn, *args, **kwargs):
            calls.append(("heavy", args))
            return None

        def metrics(self) -> dict:
            return {}

        def shutdown(self, wait=True):
            pass

    monkeypatch.setattr(backend_main, "HANDLERS", DeferredHandlers())
    monkeypatch.setattr(backend_main, "get_scheduler", lambda: FakeScheduler())
    monkeypatch.setattr(backend_main, "WARM_CRITICAL_DONE", type("Ev", (), {"wait": lambda self, timeout=None: True})())
    monkeypatch.setattr(backend_main, "read_message", iter([type("M", (), {"method": "generar_ubicaciones", "params": {}, "id": "d1"})(), None]).__next__)
    monkeypatch.setattr(backend_main, "send_response", lambda *a, **k: None)
    monkeypatch.setattr(backend_main, "close_connection", lambda: None)

    backend_main.main()

    assert calls, "método deferred debe enviarse al scheduler (worker)"
    assert reads == [], "el reader no debe importar módulos deferred"


def test_pandas_preload_does_not_block_process_status(monkeypatch) -> None:
    import_started = threading.Event()
    status_received = threading.Event()
    unblocked_by_status: list[bool] = []
    responses: list[tuple[str, object]] = []

    class Handlers:
        def warm_core(self):
            return []

        def warm_post_ready(self):
            pass

        def get_loaded(self, method, default=None):
            if method == "db_export":
                return lambda _params: {"exported": True}
            if method == "process_status":
                return lambda _params: status_received.set() or {"running": True}
            return default

        def is_known(self, method):
            return False

    def slow_preload(method, _params):
        if method == "db_export":
            import_started.set()
            unblocked_by_status.append(status_received.wait(0.5))

    def read_next(messages):
        message = next(messages)
        if message is not None and message.method == "process_status":
            assert import_started.wait(1), "el preload debe empezar antes del status"
        return message

    messages = iter([
        type("Msg", (), {"method": "db_export", "params": {"path": "export.xlsx"}, "id": "export"})(),
        type("Msg", (), {"method": "process_status", "params": {}, "id": "status"})(),
        None,
    ])
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1)
    ready = threading.Event()
    ready.set()
    monkeypatch.setattr(backend_main, "_shutdown_requested", False)
    monkeypatch.setenv("ANTARES_HEARTBEAT_INTERVAL_S", "0")
    monkeypatch.delenv("ANTARES_WARM_DEFERRED", raising=False)
    monkeypatch.setattr(backend_main, "init_db", lambda: None)
    monkeypatch.setattr(backend_main, "HANDLERS", Handlers())
    monkeypatch.setattr(backend_main, "WARM_CRITICAL_DONE", ready)
    monkeypatch.setattr(backend_main, "get_scheduler", lambda: scheduler)
    monkeypatch.setattr(backend_main, "_preload_pandas_for_worker", slow_preload)
    monkeypatch.setattr(backend_main, "read_message", lambda: read_next(messages))
    monkeypatch.setattr(backend_main, "send_notification", lambda *_args: None)
    monkeypatch.setattr(backend_main, "send_response", lambda result, msg_id: responses.append((msg_id, result)))
    monkeypatch.setattr(backend_main, "close_connection", lambda: None)

    backend_main.main()

    assert unblocked_by_status == [True]
    assert ("status", {"running": True}) in responses
    assert ("export", {"exported": True}) in responses


def test_heavy_method_concurrency_cap_rejects_same_method(monkeypatch) -> None:
    responses: list[tuple[int, object, object]] = []
    holders: list[Future] = []
    submitted: list[str] = []

    class PendingScheduler:
        heavy_workers = 2

        def submit_heavy(self, fn, *args, **kwargs):
            future = Future()
            holders.append(future)
            submitted.append(args[3])
            return future

        def submit_light(self, fn, *args, **kwargs):
            raise AssertionError("light no participa en el tope por método")

        def metrics(self) -> dict:
            return {}

    monkeypatch.setattr(backend_main, "get_scheduler", lambda: PendingScheduler())
    monkeypatch.setattr(
        backend_main,
        "send_response",
        lambda result, msg_id, error=None: responses.append((msg_id, result, error)),
    )
    backend_main._method_heavy_inflight.clear()

    def handler(_params: object) -> dict[str, bool]:
        return {"ok": True}

    try:
        f1 = backend_main._submit_handler(handler, {}, 11, "db_export")
        f2 = backend_main._submit_handler(handler, {}, 12, "db_export")
        f3 = backend_main._submit_handler(handler, {}, 13, "db_export")
        assert f1 is not None and f2 is not None
        assert f3 is None, "el tercer submit del mismo método debe rechazarse"
        assert submitted == ["db_export", "db_export"]
        msg_id, result, error = responses[-1]
        assert (msg_id, result) == (13, None)
        payload = error.to_dict() if hasattr(error, "to_dict") else error
        assert payload["category"] == "CAPACITY_EXCEEDED"
        assert payload["details"]["reason"] == "method_busy"
        assert payload["details"]["retryable"] is True

        f4 = backend_main._submit_handler(handler, {}, 14, "spreadsheet_parse")
        assert f4 is not None
        assert submitted == ["db_export", "db_export", "spreadsheet_parse"]

        holders[0].set_result(None)
        f5 = backend_main._submit_handler(handler, {}, 15, "db_export")
        assert f5 is not None
        assert submitted[-1] == "db_export"
    finally:
        for fut in holders:
            if not fut.done():
                fut.set_result(None)
        backend_main._method_heavy_inflight.clear()


def test_heavy_method_concurrency_cap_releases_on_submit_failure(monkeypatch) -> None:
    responses: list[tuple[int, object, object]] = []

    class FailingScheduler:
        heavy_workers = 1

        def submit_heavy(self, fn, *args, **kwargs):
            raise RuntimeError("boom")

        def submit_light(self, fn, *args, **kwargs):
            raise RuntimeError("boom")

        def metrics(self) -> dict:
            return {}

    monkeypatch.setattr(backend_main, "get_scheduler", lambda: FailingScheduler())
    monkeypatch.setattr(
        backend_main,
        "send_response",
        lambda result, msg_id, error=None: responses.append((msg_id, result, error)),
    )
    backend_main._method_heavy_inflight.clear()

    def handler(_params: object) -> dict[str, bool]:
        return {"ok": True}

    try:
        assert backend_main._submit_handler(handler, {}, 21, "db_export") is None
        assert backend_main._method_heavy_inflight == {}, "el ticket debe liberarse si submit falla"
        assert responses and responses[0][0] == 21
    finally:
        backend_main._method_heavy_inflight.clear()


def test_main_unknown_method_rejected_without_import(monkeypatch) -> None:

    class StrictHandlers:
        def warm_core(self) -> None:
            pass

        def warm_deferred(self) -> None:
            pass

        def warm_post_ready(self) -> None:
            pass

        def get(self, method: str, default=None):
            raise AssertionError("get() no debe llamarse para métodos desconocidos")

        def get_loaded(self, method: str, default=None):
            return default

        def is_known(self, method: str) -> bool:
            return False

    responses: list[tuple] = []
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1)
    monkeypatch.setattr(backend_main, "get_scheduler", lambda: scheduler)
    monkeypatch.setattr(backend_main, "HANDLERS", StrictHandlers())
    monkeypatch.setattr(
        backend_main,
        "read_message",
        iter([type("M", (), {"method": "no_existe", "params": {}, "id": "u1"})(), None]).__next__,
    )
    monkeypatch.setattr(
        backend_main,
        "send_response",
        lambda result, msg_id, *, error=None, **kw: responses.append((msg_id, error)),
    )
    monkeypatch.setattr(backend_main, "close_connection", lambda: None)

    backend_main.main()

    assert len(responses) == 1
    assert "Método desconocido" in str(responses[0][1])


def test_main_preloads_numpy_before_ready(monkeypatch) -> None:
    events: list[str] = []

    monkeypatch.delenv("ANTARES_WARM_DEFERRED", raising=False)
    monkeypatch.setattr(backend_main, "_shutdown_requested", False)
    monkeypatch.setattr(backend_main, "init_db", lambda: None)
    monkeypatch.setattr(backend_main.HANDLERS, "warm_core", lambda: None)
    monkeypatch.setattr(backend_main.HANDLERS, "warm_post_ready", lambda: None)
    monkeypatch.setattr(backend_main.threading, "Thread", _ImmediateThread)
    monkeypatch.setattr(
        backend_main,
        "get_scheduler",
        lambda: _ShutdownRecorderScheduler(events),
    )
    monkeypatch.setattr(
        backend_main,
        "_preload_numpy_before_ready",
        lambda: events.append("numpy_preload"),
    )
    monkeypatch.setattr(
        backend_main,
        "send_notification",
        lambda method, _params: events.append(method),
    )
    monkeypatch.setattr(backend_main, "read_message", lambda: None)
    monkeypatch.setattr(backend_main, "close_connection", lambda: None)

    backend_main.main()

    assert events.index("numpy_preload") < events.index("ready")


def test_preload_numpy_before_ready_imports_numpy_only_on_windows(monkeypatch) -> None:
    imported: list[str] = []
    monkeypatch.setattr(backend_main.importlib, "import_module", imported.append)

    monkeypatch.setattr(backend_main.sys, "platform", "win32")
    backend_main._preload_numpy_before_ready()
    assert imported == ["numpy"]

    imported.clear()
    monkeypatch.setattr(backend_main.sys, "platform", "linux")
    backend_main._preload_numpy_before_ready()
    assert imported == []


def test_heavy_deps_trigger_warms_only_deps_of_the_method(monkeypatch) -> None:
    warmed: list[tuple[str, ...]] = []

    class FakeHandlers:
        def warm_heavy_deps(self, deps: tuple[str, ...]) -> None:
            warmed.append(deps)

    monkeypatch.setattr(backend_main, "HANDLERS", FakeHandlers())
    monkeypatch.setattr(backend_main.threading, "Thread", _ImmediateThread)

    backend_main._trigger_heavy_deps_warm("db_import")
    assert warmed == [("openpyxl",)]

    backend_main._trigger_heavy_deps_warm("design_export_pdf")
    assert warmed == [("openpyxl",), ("weasyprint",)]

    backend_main._trigger_heavy_deps_warm("db_export")
    assert warmed[-1] == ("pandas", "openpyxl")


def test_heavy_deps_trigger_skips_methods_without_deps(monkeypatch) -> None:
    warmed: list[tuple[str, ...]] = []

    class FakeHandlers:
        def warm_heavy_deps(self, deps: tuple[str, ...]) -> None:
            warmed.append(deps)

    monkeypatch.setattr(backend_main, "HANDLERS", FakeHandlers())
    monkeypatch.setattr(backend_main.threading, "Thread", _ImmediateThread)

    backend_main._trigger_heavy_deps_warm("db_clear")
    backend_main._trigger_heavy_deps_warm("spreadsheet_get_rows")
    backend_main._trigger_heavy_deps_warm("metodo_inexistente")
    assert warmed == [], "métodos sin deps no deben disparar warm"

    backend_main._trigger_heavy_deps_warm("canvas_export_cmyk_pdf")
    assert warmed == [("pymupdf",)]


def test_heavy_deps_mapping_covers_every_heavy_method_with_known_modules() -> None:
    from backend.core.ipc_catalog import HEAVY_METHODS
    from backend.handlers import HEAVY_METHOD_DEPS

    assert set(HEAVY_METHOD_DEPS) == set(HEAVY_METHODS), (
        "todo método heavy debe tener una entrada deliberada en HEAVY_METHOD_DEPS: "
        f"faltan={sorted(set(HEAVY_METHODS) - set(HEAVY_METHOD_DEPS))} "
        f"sobran={sorted(set(HEAVY_METHOD_DEPS) - set(HEAVY_METHODS))}"
    )
    known = {"pandas", "openpyxl", "pymupdf", "docx", "weasyprint"}
    for method, deps in HEAVY_METHOD_DEPS.items():
        assert all(dep in known for dep in deps), f"{method}: deps desconocidas {deps}"
        assert len(set(deps)) == len(deps), f"{method}: deps duplicadas {deps}"


def test_warm_heavy_deps_imports_each_dep_once_across_calls(monkeypatch) -> None:
    import importlib

    from backend.handlers import HandlerRegistry

    attempts: list[str] = []
    real_import = importlib.import_module

    def tracking_import(name, *args, **kwargs):
        if name.startswith("dep_fake_"):
            attempts.append(name)
            raise ModuleNotFoundError(name)
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(importlib, "import_module", tracking_import)

    reg = HandlerRegistry()
    reg.warm_heavy_deps(("dep_fake_a", "dep_fake_b"))
    reg.warm_heavy_deps(("dep_fake_b", "dep_fake_c"))
    reg.warm_heavy_deps(())

    assert attempts == ["dep_fake_a", "dep_fake_b", "dep_fake_c"], (
        "deps ya calentadas no deben reimportarse; las vacías no importan nada"
    )
