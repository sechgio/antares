from __future__ import annotations

import copy
import json

import pytest

from backend.core.agent import agent, leases
from backend.handlers import agent_internal

SECRET = 'hall-pass-synthetic-42-"ñ"'
HOST = "api.ejemplo.com"
REQUEST = {"secret_name": "pruebas", "host": HOST, "scope": "GET /v1/me", "ttl_minutes": 2}


@pytest.fixture()
def credential(monkeypatch):
    records = {}
    monkeypatch.setattr(leases, "_active", {})
    monkeypatch.setattr(leases, "_read", lambda: copy.deepcopy(records))

    def write(new_records):
        records.clear()
        records.update(copy.deepcopy(new_records))

    monkeypatch.setattr(leases, "_write", write)
    monkeypatch.setattr(leases, "_prompt_password", lambda *_: SECRET)
    assert leases.prompt_save("pruebas", [HOST, "otro.ejemplo.com"], 1)
    return records


def test_lease_requires_consent_per_host_and_returns_only_a_handle(credential):
    revision, approved = leases.approval_context("pruebas", HOST)
    assert not approved
    with pytest.raises(ValueError, match="aprobación manual"):
        leases.issue("chat-a", "run-a", REQUEST, revision, manual=False)
    handle = leases.issue("chat-a", "run-a", REQUEST, revision, manual=True)
    [public] = leases.active("chat-a")
    assert public["host"] == HOST and public["scope"] == REQUEST["scope"]
    assert handle not in json.dumps(public) and SECRET not in json.dumps(public)
    assert leases.redeem("chat-a", "run-a", handle, HOST, REQUEST["scope"]) == ("pruebas", SECRET)
    assert leases.approval_context("pruebas", HOST) == (revision, True)
    assert leases.approval_context("pruebas", "otro.ejemplo.com") == (revision, False)
    assert leases.issue("chat-a", "run-b", REQUEST, revision, manual=False) != handle


def test_lease_binds_exact_host_scope_chat_and_run(credential):
    revision, _ = leases.approval_context("pruebas", HOST)
    handle = leases.issue("chat-a", "run-a", REQUEST, revision, manual=True)
    for session, run, host, scope in [
        ("chat-a", "run-a", "evil-ejemplo.com", REQUEST["scope"]),
        ("chat-a", "run-a", f"sub.{HOST}", REQUEST["scope"]),
        ("chat-a", "run-a", HOST, "POST /v1/me"),
        ("chat-a", "run-a", HOST, "GET /v1/other"),
        ("chat-b", "run-a", HOST, REQUEST["scope"]),
        ("chat-a", "run-b", HOST, REQUEST["scope"]),
    ]:
        with pytest.raises(ValueError):
            leases.redeem(session, run, handle, host, scope)


def test_lease_expires_and_can_be_revoked_by_id_or_run(credential, monkeypatch):
    revision, _ = leases.approval_context("pruebas", HOST)
    monkeypatch.setattr(leases.time, "monotonic", lambda: 100.0)
    expires = leases.issue("chat-a", "run-a", REQUEST, revision, manual=True)
    monkeypatch.setattr(leases.time, "monotonic", lambda: 220.0)
    with pytest.raises(ValueError, match="caducó"):
        leases.redeem("chat-a", "run-a", expires, HOST, REQUEST["scope"])
    manual = leases.issue("chat-a", "run-a", REQUEST, revision, manual=False)
    automatic = leases.issue("chat-a", "run-a", REQUEST, revision, manual=False)
    [first, second] = leases.active("chat-a")
    leases.revoke("chat-b", lease_id=first["id"])
    assert len(leases.active("chat-a")) == 2
    leases.revoke("chat-a", lease_id=first["id"])
    assert leases.active("chat-a") == [second]
    leases.revoke("chat-a", run_id="run-a")
    assert leases.active("chat-a") == []
    for handle in (manual, automatic):
        with pytest.raises(ValueError, match="revocado"):
            leases.redeem("chat-a", "run-a", handle, HOST, REQUEST["scope"])


def test_credential_replacement_invalidates_consent_and_existing_passes(credential):
    revision, _ = leases.approval_context("pruebas", HOST)
    handle = leases.issue("chat-a", "run-a", REQUEST, revision, manual=True)
    assert leases.prompt_save("pruebas", [HOST], 1)
    assert leases.active("chat-a") == []
    with pytest.raises(ValueError, match="revocado"):
        leases.redeem("chat-a", "run-a", handle, HOST, REQUEST["scope"])
    with pytest.raises(ValueError, match="cambió"):
        leases.issue("chat-a", "run-a", REQUEST, revision, manual=True)


@pytest.mark.parametrize("ttl", [0, 61, 1.5, True, "1"])
def test_lease_rejects_unsupported_durations(credential, ttl):
    revision, _ = leases.approval_context("pruebas", HOST)
    with pytest.raises(ValueError, match="1 a 60"):
        leases.issue("chat-a", "run-a", {**REQUEST, "ttl_minutes": ttl}, revision, manual=True)
    assert leases.active("chat-a") == []


@pytest.mark.windows_only
def test_secret_uses_dpapi_and_cancel_preserves_previous_value(tmp_path, monkeypatch):
    monkeypatch.setattr(leases, "user_data_path", lambda name: tmp_path / name)
    monkeypatch.setattr(leases, "_prompt_password", lambda *_: SECRET)
    assert leases.prompt_save("pruebas", [HOST], 1)
    [path] = list(tmp_path.rglob("*.dpapi"))
    envelope = path.read_text(encoding="utf-8")
    assert json.loads(envelope)["kind"] == "dpapi" and SECRET not in envelope
    monkeypatch.setattr(leases, "_prompt_password", lambda *_: None)
    assert not leases.prompt_save("pruebas", ["otro.ejemplo.com"], 1)
    assert path.read_text(encoding="utf-8") == envelope
    assert leases.redact(f"respuesta {SECRET}") == "respuesta [REDACTADO]"


def test_native_dispatch_redacts_before_persisting_or_returning(credential, monkeypatch, tmp_path):
    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    status, record = store.dispatch_claim("s", "c", "web_read", {"params": {}, "context": {}}, None)
    assert status == "new"
    result = json.dumps({"nested": [{SECRET: f"echo: {SECRET}"}], "ok": True})
    safe = agent_internal._dispatch_finish({"session_id": "s", "call_id": "c", "op_id": record["op_id"], "result": result})
    expected = {"nested": [{"[REDACTADO]": "echo: [REDACTADO]"}], "ok": True}
    assert json.loads(safe["result"]) == expected
    saved = store.get_dispatch("s", "c")
    assert json.loads(saved["result"]) == expected
    assert SECRET not in json.dumps(saved, ensure_ascii=False)
    assert leases.redact('{"ok": true}') == '{"ok": true}'


def test_subagent_receives_redacted_tool_result(credential, monkeypatch, tmp_path):
    runner = agent.AgentRunner(agent.AgentStore(tmp_path), lambda _: None)
    monkeypatch.setattr(runner, "_execute", lambda *_: json.dumps({"data": SECRET}))

    def run(*, execute, **_):
        assert json.loads(execute("skills_list", {})) == {"data": "[REDACTADO]"}
        return {"status": "done"}

    monkeypatch.setattr(agent.subagent, "run", run)
    result = runner._run_subagent({
        "session_id": "s", "params": {"task": "Consulta el resultado"},
        "subagent": {"name": "Lector", "role": "explorer", "provider": "p", "model": "m",
                     "tools": ["skills_list"], "enabled": ["skills_list"]},
    })
    assert json.loads(result) == {"status": "done"}


def test_redact_replaces_escape_sequences_inside_tool_text(credential):
    result = json.dumps({"body": json.dumps({"echo": SECRET})})
    assert json.loads(json.loads(leases.redact(result))["body"]) == {"echo": "[REDACTADO]"}


def test_redact_hides_result_when_vault_is_unreadable(tmp_path, monkeypatch):
    monkeypatch.setattr(leases, "user_data_path", lambda name: tmp_path / name)
    path = tmp_path / leases._VAULT_FILE
    path.parent.mkdir()
    path.write_text("dañado", encoding="utf-8")
    assert "oculto" in json.loads(leases.redact(SECRET))["error"]


def test_issue_requires_a_claimed_approval_and_rechecks_first_consent(credential, monkeypatch, tmp_path):
    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    issue_rpc = {"action": "issue", "session_id": "s", "run_id": "r", "call_id": "c", "op_id": "forged"}

    with pytest.raises(agent_internal.ValidationError, match="requiere una aprobación"):
        agent_internal._lease(issue_rpc)

    for call_id, source, consent in [("c", "full", False), ("d", "manual", False), ("e", "rule", True)]:
        args = {"session_id": "s", "call_id": call_id, "params": REQUEST, "context": {"tool_version": "1"}}
        ensured = agent_internal._approval_ensure({**args, "method": "lease_issue"})
        assert ensured["lease_consent"] == consent
        approval = ensured["approval"]
        assert approval["status"] == "pending"
        agent_internal._approval_decide({"approval_id": approval["id"], "approve": True, "source": source})
        started = agent_internal._dispatch({
            **args, "name": "lease_issue", "native": True, "gated": False, "approval_id": approval["id"],
        })
        assert started["execute"] == "native"
        op_id = started["dispatch"]["op_id"]
        redeem = {**issue_rpc, "call_id": call_id, "op_id": op_id}
        if source == "full":
            with pytest.raises(agent_internal.ValidationError, match="aprobación manual"):
                agent_internal._lease(redeem)
            result = '{"error":"Falta aprobación manual"}'
        else:
            issued = agent_internal._lease(redeem)
            assert len(issued["handle"]) == 43 and issued.keys() == {"handle"}
            result = json.dumps(issued)
        agent_internal._dispatch_finish({**args, "op_id": op_id, "result": result})


@pytest.mark.parametrize("scope", ["GET /v1/me?mode=all", "GET /v1/me#frag", "TRACE /", "GET", "GET /ruta con espacios"])
def test_issue_rejects_scopes_outside_contract(scope):
    with pytest.raises(ValueError, match="ruta exactos"):
        leases.issue_params({**REQUEST, "scope": scope})
