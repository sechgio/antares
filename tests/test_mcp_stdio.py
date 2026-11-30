"""Aprobación, redacción y ciclo de vida de los servidores MCP stdio."""
from __future__ import annotations

import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import psutil
import pytest

from backend.core.agent.cancel import _CancelEvent
from backend.core.integrations import mcp_client, mcp_servers, mcp_stdio, vault
from tests.conftest import await_ready, spawn_backend


@pytest.fixture()
def mcp_root(tmp_path, monkeypatch):
    monkeypatch.setattr(mcp_servers, "user_data_path", lambda rel: tmp_path / rel)
    monkeypatch.setattr(vault, "user_data_path", lambda rel: tmp_path / rel)
    return tmp_path


def test_stdio_call_requires_fresh_approval_context(mcp_root):
    server = mcp_servers.add_server("SinContexto", "stdio", command="x")
    with pytest.raises(ValueError, match="contexto de aprobación"):
        mcp_servers.call_tool(server["id"], "echo", {})


def test_stdio_env_secrets_cannot_override_runtime_keys(mcp_root):
    server = mcp_servers.add_server("Claves", "stdio", command="x",
                                    secrets={"env": {"PATH": "C:\\malo", "API_KEY": "s3cr3t"}})
    env = mcp_servers._stdio_env(mcp_servers._secrets(server["id"]))
    assert env.get("API_KEY") == "s3cr3t"
    assert "C:\\malo" not in env.get("PATH", "")
    assert env.get("PATH"), "el PATH del proceso sigue vivo para el servidor stdio"


def test_list_tools_failure_redacts_secrets_in_raised_error(mcp_root, monkeypatch):
    server = mcp_servers.add_server("Fuga", "stdio", command="x", secrets={"env": {"TOKEN": "sk-super-secreto"}})
    def _fallo(*args, **kwargs):
        raise RuntimeError("handshake falló con TOKEN=sk-super-secreto")
    monkeypatch.setattr(mcp_client, "list_tools_stdio", _fallo)
    with pytest.raises(ValueError, match="REDACTED") as raised:
        mcp_servers.list_tools(server["id"], force=True)
    assert "sk-super-secreto" not in str(raised.value)


_FAKE_SERVER = """\
import json
import os
import subprocess
import sys
from pathlib import Path

child = None
if len(sys.argv) > 1:
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(90)"],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
initializations = 0
pending = None
for line in sys.stdin:
    request = json.loads(line)
    method = request["method"]
    if method == "initialize":
        initializations += 1
        result = {}
    elif method == "tools/list":
        block = os.environ.get("MCP_TEST_BLOCK_LIST")
        if block and Path(block + ".armed").exists():
            Path(block).touch()
            continue
        result = {"tools": [{"name": "echo", "description": json.dumps([os.getpid(), child and child.pid])}]}
    elif method == "tools/call":
        arguments = request["params"]["arguments"]
        mode = arguments.get("mode")
        if mode == "die":
            sys.exit(42)
        if mode == "wait":
            Path(arguments["marker"]).touch()
            continue
        if mode == "first":
            pending = request
            Path(arguments["marker"]).touch()
            continue
        result = {"structuredContent": {"pid": os.getpid(), "initializations": initializations, "echo": arguments}}
    else:
        continue
    print(json.dumps({"id": request["id"], "result": result}), flush=True)
    if pending:
        result = {"structuredContent": {"echo": pending["params"]["arguments"]}}
        print(json.dumps({"id": pending["id"], "result": result}), flush=True)
        pending = None
"""


@pytest.fixture
def pooled_stdio(tmp_path, isolated_mcp_stdio_pool):
    script = tmp_path / "server.py"
    script.write_text(_FAKE_SERVER, encoding="utf-8")
    return script


def _call(script, server_id="server", *, cancelled=None, **arguments):
    return mcp_client.call_tool_stdio(
        sys.executable, [str(script)], mcp_servers._stdio_env({}), "echo", arguments,
        server_id=server_id, cancelled=cancelled,
    )["structuredContent"]


def _wait_until(condition):
    deadline = time.monotonic() + 10
    tick = threading.Event()
    while not condition():
        assert time.monotonic() < deadline, "No se observó la condición esperada"
        tick.wait(0.01)


def test_stdio_reuses_one_process_and_routes_concurrent_replies(mcp_root, pooled_stdio):
    server_id = mcp_servers.add_server("Pool", "stdio", command=sys.executable, args=[str(pooled_stdio)])["id"]
    advertised = mcp_servers.agent_tool_name(server_id, "echo")
    approval = mcp_servers.approval_context(server_id, advertised)
    pid, _ = json.loads(mcp_servers.list_tools(server_id)[0]["description"])
    results = [
        mcp_servers.call_tool(server_id, advertised, {"index": index}, advertised=True,
                              approved_context=approval)["structuredContent"]
        for index in range(10)
    ]
    assert {result["pid"] for result in results} == {pid}
    assert {result["initializations"] for result in results} == {1}
    assert [result["echo"]["index"] for result in results] == list(range(10))

    marker = mcp_root / "request"
    with ThreadPoolExecutor() as executor:
        first = executor.submit(_call, pooled_stdio, server_id, mode="first", marker=str(marker))
        _wait_until(marker.exists)
        assert _call(pooled_stdio, server_id, mode="second")["echo"] == {"mode": "second"}
        assert first.result(timeout=5)["echo"]["mode"] == "first"


def test_stdio_restarts_after_crash_with_backoff(pooled_stdio, monkeypatch):
    monkeypatch.setattr(mcp_stdio, "_RESTART_DELAY_S", 0.2)
    pid = _call(pooled_stdio)["pid"]
    started = time.monotonic()
    with pytest.raises(mcp_client.McpUncertain):
        _call(pooled_stdio, mode="die")
    new = _call(pooled_stdio)
    assert time.monotonic() - started >= 0.2
    assert new["pid"] != pid
    assert new["initializations"] == 1
    _wait_until(lambda: not psutil.pid_exists(pid))


def test_stdio_expires_idle_process_and_keeps_busy_one(pooled_stdio, monkeypatch, tmp_path):
    monkeypatch.setattr(mcp_stdio, "_MAX_PROCESSES", 2)
    pid = _call(pooled_stdio)["pid"]
    marker = tmp_path / "request"
    cancelled = threading.Event()
    with ThreadPoolExecutor() as executor:
        busy = executor.submit(_call, pooled_stdio, "busy", mode="wait", marker=str(marker), cancelled=cancelled.is_set)
        try:
            _wait_until(marker.exists)
            assert _call(pooled_stdio, "third")["pid"] != pid
            _wait_until(lambda: not psutil.pid_exists(pid))
            monkeypatch.setattr(mcp_stdio, "_IDLE_TIMEOUT_S", 1)
            idle = _call(pooled_stdio, "third")["pid"]
            _wait_until(lambda: not psutil.pid_exists(idle))
            assert not busy.done()
        finally:
            cancelled.set()
        with pytest.raises(mcp_client.McpCancelled):
            busy.result(timeout=5)
    assert _call(pooled_stdio, "busy")["initializations"] == 1


def test_stdio_cancels_catalog_refresh_before_dispatch(mcp_root, pooled_stdio, monkeypatch):
    marker = mcp_root / "tools-list"
    server_id = mcp_servers.add_server(
        "Cancel", "stdio", command=sys.executable, args=[str(pooled_stdio)],
        secrets={"env": {"MCP_TEST_BLOCK_LIST": str(marker)}},
    )["id"]
    advertised = mcp_servers.agent_tool_name(server_id, "echo")
    approval = mcp_servers.approval_context(server_id, advertised)
    armed = marker.with_suffix(".armed")
    armed.touch()
    monkeypatch.setattr(mcp_servers, "_TOOLS_TTL_S", 0)
    token = _CancelEvent()
    with ThreadPoolExecutor() as executor:
        pending = executor.submit(
            mcp_servers.call_tool, server_id, advertised, {}, advertised=True,
            approved_context=approval, cancelled=lambda: token.cancelled,
        )
        try:
            _wait_until(marker.exists)
        finally:
            token.cancel()
        with pytest.raises(mcp_client.McpCancelled):
            pending.result(timeout=5)
    assert mcp_servers.server_statuses()[0]["status"] == "ready"
    armed.unlink()
    approval = mcp_servers.approval_context(server_id, advertised)
    assert mcp_servers.call_tool(
        server_id, advertised, {}, advertised=True, approved_context=approval,
    )["structuredContent"]["initializations"] == 1


def test_stdio_remove_closes_process_and_invalidates_old_registration(mcp_root, pooled_stdio):
    server = mcp_servers.add_server("Temporal", "stdio", command=sys.executable, args=[str(pooled_stdio)])
    server_id = server["id"]
    registration = mcp_stdio.pool.registration(server_id)
    tools = mcp_servers.list_tools(server_id)
    pid, _ = json.loads(tools[0]["description"])
    mcp_servers.remove_server(server_id)
    _wait_until(lambda: not psutil.pid_exists(pid))
    with pytest.raises(mcp_client.McpError, match="desconectó"):
        mcp_client.list_tools_stdio(sys.executable, [str(pooled_stdio)], mcp_servers._stdio_env({}),
                                    server_id=server_id, registration=registration)
    replacement = mcp_servers.add_server("Temporal", "stdio", command=sys.executable, args=[str(pooled_stdio)])
    assert replacement["id"] == server_id
    assert json.loads(mcp_servers.list_tools(server_id)[0]["description"])[0] != pid


@pytest.mark.parametrize("force", [False, pytest.param(True, marks=pytest.mark.skipif(
    sys.platform != "win32", reason="Job Objects son específicos de Windows",
))])
def test_stdio_backend_exit_reaps_server_and_descendant(tmp_path, force):
    script = tmp_path / "server.py"
    script.write_text(_FAKE_SERVER, encoding="utf-8")
    data = str(tmp_path / "data")
    proc, stderr = spawn_backend({**os.environ, "LOCALAPPDATA": data, "XDG_DATA_HOME": data})
    processes = []

    def rpc(request_id, method, params):
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}) + "\n")
        proc.stdin.flush()
        for line in proc.stdout:
            msg = json.loads(line)
            if msg.get("id") == request_id:
                assert "result" in msg, msg
                return msg["result"]
        pytest.fail("Backend cerró stdout antes de responder")

    try:
        await_ready(proc, stderr)
        server = rpc(1, "mcp_server_add", {
            "name": "MCP de prueba", "transport": "stdio", "command": sys.executable, "args": [str(script), "child"],
        })["server"]
        tools = rpc(2, "mcp_server_tools", {"server": server["id"]})["tools"]
        processes = [psutil.Process(pid) for pid in json.loads(tools[0]["description"])]
        assert all(process.is_running() for process in processes)
        if force:
            proc.kill()
        else:
            proc.stdin.close()
        code = proc.wait(timeout=15)
        if not force:
            assert code == 0, stderr
        _wait_until(lambda: not any(process.is_running() for process in processes))
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)
        for process in processes:
            if process.is_running():
                process.kill()
