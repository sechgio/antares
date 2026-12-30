import json

import pytest

from backend.core.agent import agent
from backend.handlers import agent_internal
from tests.subagent_fixtures import subagent_session


def invoke(tmp_path, monkeypatch, name, results):
    store, session = subagent_session(tmp_path)
    attempts = []

    def run(*args, **kwargs):
        outcome = results[len(attempts)]
        attempts.append(name)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(agent.agent_tools, "run", run)
    runner = agent.AgentRunner(store, lambda _: None)
    result = runner._execute({"session_id": session["id"], "name": name, "params": {}})
    return attempts, json.loads(result)


def test_read_recovers_once_from_a_transport_failure(tmp_path, monkeypatch):
    attempts, result = invoke(tmp_path, monkeypatch, "fs_read", [TimeoutError("temporal"), {"content": "3 filas"}])
    assert result == {"content": "3 filas"}
    assert attempts == ["fs_read", "fs_read"]


def test_second_failure_stops_and_prompts_reflection(tmp_path, monkeypatch):
    attempts, result = invoke(tmp_path, monkeypatch, "fs_read", [ConnectionError("corte")] * 3)
    assert len(attempts) == 2
    assert result["code"] == "transient"
    assert result["effect_state"] == "none"
    assert result["attempts"] == 2
    assert "task_reflect" in result["next_action"]


@pytest.mark.parametrize(("error", "code"), [
    (PermissionError("denegado"), "permission"),
    (ValueError("El archivo no existe"), "not_found"),
    (ValueError("La ruta no está autorizada"), "permission"),
    (ValueError("Falta una columna"), "invalid_input"),
])
def test_non_retryable_error_preserves_detail(tmp_path, monkeypatch, error, code):
    attempts, result = invoke(tmp_path, monkeypatch, "fs_read", [error])
    assert attempts == ["fs_read"]
    assert result["code"] == code
    assert result["error"] == str(error)
    assert result["effect_state"] == "none"
    assert result["next_action"]


def test_unknown_write_is_not_repeated(tmp_path, monkeypatch):
    attempts, result = invoke(tmp_path, monkeypatch, "fs_write", [TimeoutError("conexión perdida")])
    assert attempts == ["fs_write"]
    assert result["uncertain"] is True
    assert result["effect_state"] == "unknown"
    assert result["code"] == "uncertain_effect"
    assert agent_internal._execution_status("fs_write", json.dumps(result)) == "uncertain"


def test_denial_takes_priority_over_missing_dependency(tmp_path, monkeypatch):
    missing = ModuleNotFoundError("No module named 'openpyxl'")
    attempts, result = invoke(tmp_path, monkeypatch, "fs_read", [missing])
    assert len(attempts) == 1
    assert "alternativa local autorizada" in result["next_action"]
    blocked = ImportError("Permission denied: openpyxl")
    attempts, result = invoke(tmp_path, monkeypatch, "fs_read", [blocked])
    assert len(attempts) == 1
    assert result["code"] == "permission"
    assert "alternativa" not in result["next_action"]
