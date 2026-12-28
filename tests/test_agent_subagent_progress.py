import json

import pytest

from backend.core.agent import agent, agent_chat, subagent
from backend.core.agent.cancel import _CancelEvent
from tests.subagent_fixtures import subagent_call as _call
from tests.subagent_fixtures import subagent_profile as _profile
from tests.subagent_fixtures import subagent_session as _session


def test_subagent_emite_error_si_el_proveedor_falla(monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("proveedor caído")

    monkeypatch.setattr(agent_chat, "chat", broken)
    events = []

    with pytest.raises(RuntimeError, match="proveedor caído"):
        subagent.run(
            provider="local",
            model="prueba",
            agent=_profile(),
            task="Investiga",
            tools=[],
            execute=lambda name, params: "{}",
            on_event=events.append,
        )

    assert events[0]["event"] == "start"
    assert events[-1]["event"] == "error"
    assert "proveedor caído" in events[-1]["detail"]


def test_subagent_emite_progreso_por_notificacion_y_token(tmp_path, monkeypatch):
    store, session = _session(tmp_path)
    replies = [
        {"text": "", "calls": [{"id": "t1", "name": "canvas_list", "params": {}}]},
        {"text": "Listo", "calls": []},
        {"text": "Segunda llamada", "calls": []},
    ]
    monkeypatch.setattr(agent_chat, "chat", lambda *args, **kwargs: replies.pop(0))
    sent = []

    def capture(session_id, source, event, **fields):
        sent.append({"session_id": session_id, "source": source, "event": event, **fields})

    monkeypatch.setattr(agent.agent_progress, "emit", capture)
    runner = agent.AgentRunner(store, lambda name: lambda params: {"documents": []})
    token = _CancelEvent()

    receipt = json.loads(runner._execute(_call(session), token))

    assert receipt["status"] == "done"
    assert [event["event"] for event in sent] == ["start", "step", "finish"]
    assert sent[0]["name"] == "Investigador" and sent[0]["status"] == "running"
    assert sent[0]["task"] == "¿Qué plantillas hay?"
    assert sent[1]["tool"] == "canvas_list" and sent[1]["status"] == "done"
    assert sent[2]["steps"] == 1
    assert sent[0]["source"] == "subagent"
    assert sent[0]["session_id"] == session["id"]
    assert sent[-1]["status"] == "done"
    assert "inicio" in token.progress and "fin" in token.progress

    runner._execute(_call(session, id="c2"), None)
    assert [event["id"] for event in sent if event["event"] == "start"] == ["c1", "c2"]
