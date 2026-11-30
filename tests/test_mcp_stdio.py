from __future__ import annotations

import hashlib
import json
import sys

import pytest

from backend.core.exceptions import ValidationError
from backend.core.integrations import mcp_client, mcp_servers, mcp_stdio, vault
from backend.handlers import mcp


@pytest.fixture()
def mcp_root(tmp_path, monkeypatch):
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


@pytest.mark.skipif(sys.platform != "win32", reason="SystemRoot es específico de Windows")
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

    monkeypatch.setattr(mcp_client.subprocess, "Popen", intercept)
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
    assert json.loads(env) == {"MCP_DECLARED": "<REDACTED>"}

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
