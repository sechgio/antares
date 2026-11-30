from __future__ import annotations

import atexit
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import pytest

BACKEND_ROOT = Path(__file__).resolve().parent.parent

# Los tests no deben tocar el store real del usuario (%LOCALAPPDATA%\Antares):
# la redirección ocurre al importar conftest, antes de que los módulos de test
# importen backend y se calculen constantes de rutas, y la heredan los backend
# lanzados como subprocesos. mkdtemp es único por proceso, así los workers de
# xdist no comparten store.
_TEST_USER_DATA_ROOT = Path(tempfile.mkdtemp(prefix="antares-test-userdata-"))
os.environ["LOCALAPPDATA"] = str(_TEST_USER_DATA_ROOT)
os.environ["XDG_DATA_HOME"] = str(_TEST_USER_DATA_ROOT)


def _cleanup_test_user_data() -> None:
    shutil.rmtree(_TEST_USER_DATA_ROOT, ignore_errors=True)


atexit.register(_cleanup_test_user_data)


def drain_stderr(proc: subprocess.Popen, sink: list[str]) -> None:
    if proc.stderr is None:
        return
    for line in iter(proc.stderr.readline, ""):
        sink.append(line)


def spawn_backend(env: dict[str, str] | None = None) -> tuple[subprocess.Popen, list[str]]:
    proc = subprocess.Popen(
        [sys.executable, "-m", "backend.main"],
        cwd=str(BACKEND_ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        env=env,
    )
    stderr_lines: list[str] = []
    threading.Thread(target=drain_stderr, args=(proc, stderr_lines), daemon=True).start()
    return proc, stderr_lines


def await_ready(proc: subprocess.Popen, stderr_lines: list[str], timeout: float = 10.0) -> None:
    buffer = ""
    start = time.time()
    while time.time() - start < timeout:
        line = proc.stdout.readline()
        if not line:
            break
        buffer += line
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        if msg.get("method") == "db_init_failed":
            proc.kill()
            proc.wait()
            pytest.fail(
                f"Backend db_init_failed during startup: {msg.get('params')}\n"
                f"stderr: {''.join(stderr_lines)}"
            )
        if msg.get("method") == "ready":
            return
    proc.kill()
    proc.wait()
    pytest.fail(
        f"Backend did not send ready within {timeout}s.\n"
        f"stdout buffer: {buffer!r}\n"
        f"stderr: {''.join(stderr_lines)}"
    )


def stop_backend(proc: subprocess.Popen) -> None:
    if proc.stdin is not None:
        proc.stdin.close()
    proc.kill()
    proc.wait()


def patch_field_names(monkeypatch, *names: str) -> None:
    monkeypatch.setattr("backend.core.renamer.get_field_names", lambda: list(names))


@pytest.fixture
def isolated_mcp_stdio_pool(monkeypatch):
    from backend.core.integrations import mcp_stdio

    pool = mcp_stdio.McpStdioPool()
    monkeypatch.setattr(mcp_stdio, "pool", pool)
    try:
        yield
    finally:
        pool.shutdown()


@pytest.fixture
def backend_process():
    proc, stderr_lines = spawn_backend()
    await_ready(proc, stderr_lines)
    proc.stderr_lines = stderr_lines
    yield proc
    stop_backend(proc)
