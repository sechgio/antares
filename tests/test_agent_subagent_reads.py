import json
import threading

import pytest

from backend.core.agent import agent_chat, subagent
from backend.core.agent.cancel import RunCancelled, _CancelEvent
from backend.core.observability import get_context, request_context
from tests.subagent_fixtures import subagent_profile as _profile


@pytest.mark.parametrize("request_id", ["lote", "otra-sesion"])
def test_lecturas_independientes_conservan_orden_contexto_y_errores(monkeypatch, request_id):
    calls = [
        {"id": "a", "name": "fs_read", "params": {"path": "a.txt"}},
        {"id": "b", "name": "fs_list", "params": {"path": "privada"}},
        {"id": "c", "name": "fs_read", "params": {"path": "c.md"}},
    ]
    results = []
    ready = threading.Barrier(3, timeout=2)
    finished = threading.Event()

    def chat(provider, model, messages, **kwargs):
        if len(messages) == 1:
            return {"calls": calls}
        results.extend(messages[2:])
        return {"text": "Consulta parcial"}

    def execute(name, args):
        ready.wait()
        if args["path"] == "c.md":
            finished.set()
        if name == "fs_list":
            raise ValueError("Carpeta no autorizada")
        assert finished.wait(2)
        return json.dumps([args["path"], get_context()["request_id"]])

    monkeypatch.setattr(agent_chat, "chat", chat)
    with request_context(request_id=request_id):
        receipt = subagent.run(provider="faux", model="current", agent=_profile(), task="Consulta",
                               tools=[{"name": name, "gated": False} for name in ("fs_read", "fs_list")], execute=execute)
    assert [item["tool_use_id"] for item in results] == ["a", "b", "c"]
    assert [json.loads(item["content"]) for item in results] == [
        ["a.txt", request_id], {"error": "Carpeta no autorizada"}, ["c.md", request_id],
    ]
    assert [step["status"] for step in receipt["steps"]] == ["done", "failed", "done"]


@pytest.mark.parametrize("tool,path,gated", [
    ("fs_read", "plano.PDF", False), ("fs_read", "datos.csv", False), ("fs_read", "datos.txt", True),
    ("fs_write", "datos.txt", True), ("file_read", "datos.txt", False), ("no_ofrecida", "datos.txt", None),
])
def test_lote_mixto_se_mantiene_secuencial(monkeypatch, tool, path, gated):
    calls = [{"name": "fs_list"}, {"name": tool, "params": {"path": path}}]
    tools = [{"name": "fs_list", "gated": False}]
    if gated is not None:
        tools.append({"name": tool, "gated": gated})
    replies = [{"calls": calls}, {"text": "Fin"}]
    monkeypatch.setattr(agent_chat, "chat", lambda *args, **kwargs: replies.pop(0))
    executed = []

    def execute(name, args):
        executed.append((name, threading.current_thread()))
        return "{}"

    receipt = subagent.run(provider="faux", model="current", agent=_profile(), task="Consulta", tools=tools, execute=execute)
    assert executed == [(spec["name"], threading.current_thread()) for spec in tools]
    assert receipt["steps"][-1]["status"] == ("failed" if gated is None else "done")


def test_cancela_lecturas_en_cola_una_sola_vez(monkeypatch):
    token = _CancelEvent()
    events = []
    started = []
    calls = [{"name": "fs_read", "params": {"path": f"{i}.txt"}} for i in range(8)]
    monkeypatch.setattr(agent_chat, "chat", lambda *args, **kwargs: {"calls": calls})

    def execute(name, args):
        started.append(args["path"])
        if len(started) == 3:
            token.cancel()
        token.wait(2)
        raise RunCancelled()

    with pytest.raises(RunCancelled):
        subagent.run(provider="faux", model="current", agent=_profile(), task="Consulta",
                     tools=[{"name": "fs_read", "gated": False}], execute=execute,
                     cancelled=lambda: token.cancelled, on_event=events.append)
    assert sorted(started) == ["0.txt", "1.txt", "2.txt"]
    assert [event["status"] for event in events] == ["running", "cancelled"]
