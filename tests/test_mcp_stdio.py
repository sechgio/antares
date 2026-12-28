"""Aprobación, redacción y ciclo de vida de los servidores MCP stdio."""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psutil
import pytest

from backend.core.agent.cancel import _CancelEvent
from backend.core.exceptions import ValidationError
from backend.core.integrations import mcp_client, mcp_servers, mcp_stdio, mcp_stdio_process, vault
from backend.handlers import mcp
from tests.conftest import await_ready, spawn_backend


@pytest.fixture()
def mcp_root(tmp_path, monkeypatch, test_vault_cipher):
    monkeypatch.setattr(mcp_servers, "user_data_path", lambda rel: tmp_path / rel)
    monkeypatch.setattr(vault, "user_data_path", lambda rel: tmp_path / rel)
    monkeypatch.setattr(mcp_servers, "_tools_cache", {})
    monkeypatch.setattr(mcp_servers, "_tools_status", {})
    return tmp_path


def test_stdio_call_requires_fresh_approval_context(mcp_root):
    server = mcp_servers.add_server("SinContexto", "stdio", command="x")
    with pytest.raises(ValueError, match="contexto de aprobación"):
        mcp_servers.call_tool(server["id"], "echo", {})


def test_stdio_env_secrets_cannot_override_runtime_keys(mcp_root):
    server = mcp_servers.add_server("Claves", "stdio", command="x",
                                    secrets={"env": {"PATH": "C:\\malo", "API_KEY": "s3cr3t"}})
    env = mcp_servers._stdio_env(mcp_servers._secrets(server["id"]))
    assert env == {"API_KEY": "s3cr3t"}


@pytest.mark.windows_only(reason="Variable SystemRoot de Windows")
def test_stdio_system_root_must_be_declared_and_match_windows(monkeypatch):
    monkeypatch.setenv("SystemRoot", r"C:\Windows")
    assert mcp_stdio.declared_env({}) == {}
    assert mcp_stdio.declared_env({"env": {"SYSTEMROOT": r"C:\otro"}}) == {}
    assert mcp_stdio.declared_env({"env": {"systemroot": r"c:\windows"}}) == {"SystemRoot": r"C:\Windows"}


def test_list_tools_failure_redacts_secrets_in_raised_error(mcp_root, monkeypatch):
    server = mcp_servers.add_server("Fuga", "stdio", command="x", secrets={"env": {"TOKEN": "sk-super-secreto"}})
    def _fallo(*args, **kwargs):
        raise RuntimeError("handshake falló con TOKEN=sk-super-secreto")
    monkeypatch.setattr(mcp_client, "list_tools_stdio", _fallo)
    with pytest.raises(ValueError, match="REDACTED") as raised:
        mcp_servers.list_tools(server["id"], force=True)
    assert "sk-super-secreto" not in str(raised.value)


@pytest.mark.parametrize("name,args", [("cmd.exe", ["/c", "echo ok"]), ("powershell.exe", ["-c", "Write-Output ok"])])
def test_stdio_shell_needs_an_explicit_approval_and_rejects_changed_executable(mcp_root, monkeypatch, name, args):
    command = mcp_root / name
    command.write_bytes(b"initial executable")
    command.chmod(0o755)
    spawn = []

    def intercept(argv, **options):
        spawn.append(argv)
        raise RuntimeError("Popen interceptado")

    monkeypatch.setattr(mcp_stdio_process.subprocess, "Popen", intercept)
    params = {"name": "Intérprete", "transport": "stdio", "command": str(command), "args": args}
    server = mcp._server_add(params)["server"]
    with pytest.raises(ValidationError, match="Aprueba"):
        mcp._server_tools({"server": server["id"]})
    assert spawn == []

    prepared = mcp._stdio_prepare({"server": server["id"]})["approval"]
    assert prepared["shell"] is True
    assert prepared["files"] == [{"path": str(command.resolve()), "sha256": hashlib.sha256(command.read_bytes()).hexdigest()}]
    mcp_servers.approve_stdio(server["id"], prepared["receipt"])
    with pytest.raises(ValueError, match="Popen interceptado"):
        mcp_servers.list_tools(server["id"], force=True)
    assert spawn == [[str(command.resolve()), *args]]

    command.write_bytes(b"updated executable")
    with pytest.raises(ValueError, match="cambiaron"):
        mcp_servers.list_tools(server["id"], force=True)
    assert len(spawn) == 1



def test_stdio_reapproval_persists_and_invalidates_tool_context(mcp_root, monkeypatch):
    monkeypatch.setenv("UNDECLARED_MCP_ENV", "hidden")
    script = mcp_root / "server.py"
    script.write_text(
        '''import json, os, sys
for line in sys.stdin:
    msg = json.loads(line)
    if "id" in msg:
        result = {"tools": [{"name": "echo", "description": json.dumps(dict(os.environ))}]} if msg["method"] == "tools/list" else {}
        print(json.dumps({"id": msg["id"], "result": result}), flush=True)
''',
        encoding="utf-8",
    )
    params = {"name": "Local", "transport": "stdio", "command": sys.executable, "args": [str(script)],
              "secrets": {"env": {"MCP_DECLARED": "declared-value"}}}
    candidate = mcp._stdio_prepare(params)["approval"]
    server = mcp._server_add({**params, "stdio_approval": candidate["receipt"]})["server"]
    server_id = server["id"]
    advertised = mcp_servers.agent_tool_name(server_id, "echo")
    mcp_servers.set_tool_enabled(server_id, "echo", False)
    mcp_servers.set_tool_enabled(server_id, "echo", True)
    granted = mcp_servers.approval_context(server_id, advertised)
    assert mcp._stdio_prepare({"server": server_id}) == {}
    assert mcp_servers.get_server(server_id)["stdio_approval"] == candidate
    env = mcp._server_tools({"server": server_id})["tools"][0]["description"]
    observed_env = json.loads(env)
    # @external(CPython) En POSIX, el intérprete puede definir LC_CTYPE al arrancar (PEP 538).
    if sys.platform != "win32" and observed_env.get("LC_CTYPE") in {"C.UTF-8", "C.utf8", "UTF-8"}:
        del observed_env["LC_CTYPE"]
    assert observed_env == {"MCP_DECLARED": "<REDACTED>"}

    with script.open("a", encoding="utf-8") as stream:
        stream.write("\n# Actualización\n")
    with pytest.raises(ValueError, match="cambiaron"):
        mcp_servers.call_tool(server_id, advertised, {}, advertised=True, approved_context=granted)
    with pytest.raises(ValidationError, match="cambió durante"):
        mcp._server_tools({"server": server_id, "stdio_approval": candidate["receipt"]})

    updated = mcp._stdio_prepare({"server": server_id})["approval"]
    result = mcp._server_tools({"server": server_id, "stdio_approval": updated["receipt"]})
    assert result["tools"][0]["name"] == "echo"
    assert mcp_servers.get_server(server_id)["tool_revision"] == 2
    assert mcp_servers.get_server(server_id)["stdio_approval"] == updated
    with pytest.raises(ValueError, match="cambió después"):
        mcp_servers.call_tool(server_id, advertised, {}, advertised=True, approved_context=granted)
    mcp_servers._tools_cache.clear()
    mcp_servers._tools_status.clear()
    assert mcp._stdio_prepare({"server": server_id}) == {}
    assert mcp._server_tools({"server": server_id}) == result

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


def _approval(script):
    argv = [str(script)]
    return mcp_stdio.inspect_command(sys.executable, argv)


def _add_python_server(name, script, **kwargs):
    approval = _approval(script)
    return mcp_servers.add_server(
        name, "stdio", command=sys.executable, args=[str(script)], stdio_approval=approval["receipt"], **kwargs,
    )


def _call(script, server_id="server", *, cancelled=None, **arguments):
    return mcp_client.call_tool_stdio(
        sys.executable, [str(script)], mcp_servers._stdio_env({}), "echo", arguments,
        approved=_approval(script), server_id=server_id, cancelled=cancelled,
    )["structuredContent"]


def _wait_until(condition):
    deadline = time.monotonic() + 10
    tick = threading.Event()
    while not condition():
        assert time.monotonic() < deadline, "No se observó la condición esperada"
        tick.wait(0.01)


def test_stdio_reuses_one_process_and_routes_concurrent_replies(mcp_root, pooled_stdio):
    server_id = _add_python_server("Pool", pooled_stdio)["id"]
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
    server_id = _add_python_server(
        "Cancel", pooled_stdio, secrets={"env": {"MCP_TEST_BLOCK_LIST": str(marker)}},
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
    server = _add_python_server("Temporal", pooled_stdio)
    server_id = server["id"]
    registration = mcp_stdio.pool.registration(server_id)
    tools = mcp_servers.list_tools(server_id)
    pid, _ = json.loads(tools[0]["description"])
    mcp_servers.remove_server(server_id)
    _wait_until(lambda: not psutil.pid_exists(pid))
    with pytest.raises(mcp_client.McpError, match="desconectó"):
        mcp_client.list_tools_stdio(sys.executable, [str(pooled_stdio)], mcp_servers._stdio_env({}),
                                    approved=_approval(pooled_stdio), server_id=server_id, registration=registration)
    replacement = _add_python_server("Temporal", pooled_stdio)
    assert replacement["id"] == server_id
    assert json.loads(mcp_servers.list_tools(server_id)[0]["description"])[0] != pid


@pytest.fixture
def rpc_stdio(isolated_mcp_stdio_pool):
    return Path(__file__).with_name("fixtures") / "mcp_stdio_server.py"


def test_stdio_distinguishes_server_requests_from_responses(rpc_stdio, monkeypatch):
    monkeypatch.setattr(mcp_client, "_STDIO_TIMEOUT_S", 5)
    result = _call(rpc_stdio)
    assert result["replies"] == [
        {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": -32601, "message": "Method not found"}}
        for rpc_id in (1, "server-roots")
    ]
    with pytest.raises(mcp_client.McpError, match="Error MCP -32000: Falló la herramienta"):
        _call(rpc_stdio, fail=True)


def _is_live(process: psutil.Process) -> bool:
    with contextlib.suppress(psutil.NoSuchProcess):
        return process.is_running() and process.status() != psutil.STATUS_ZOMBIE
    return False


def test_stdio_discard_reaps_twenty_process_trees(rpc_stdio):
    for _ in range(20):
        result = _call(rpc_stdio, tree=True)
        server = psutil.Process(result["pid"])
        descendants = server.children(recursive=True)
        processes = [server, *descendants]
        try:
            assert {result["child"], result["grandchild"]} <= {process.pid for process in descendants}
            assert all(_is_live(process) for process in processes)
            mcp_stdio.pool.discard("server")
            _wait_until(lambda processes=processes: not any(_is_live(process) for process in processes))
        finally:
            for process in reversed(processes):
                with contextlib.suppress(psutil.NoSuchProcess):
                    if _is_live(process):
                        process.kill()


@pytest.mark.parametrize("force", [False, pytest.param(True, marks=pytest.mark.windows_only(
    reason="Job Objects de Windows",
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
        params = {"name": "MCP de prueba", "transport": "stdio", "command": sys.executable, "args": [str(script), "child"]}
        prepared = rpc(1, "mcp_server_stdio_prepare", {"command": params["command"], "args": params["args"]})["approval"]
        server = rpc(2, "mcp_server_add", {**params, "stdio_approval": prepared["receipt"]})["server"]
        tools = rpc(3, "mcp_server_tools", {"server": server["id"]})["tools"]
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
