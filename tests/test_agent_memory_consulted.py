import pytest

from backend.core.agent import memory
from tests.test_agent_memory import store as store


def test_consulted_checks_current_scope_and_share_version(store):
    mem = memory.memory_for(store)
    mem.context("owner", "", {}, profile_id="owner")
    item = mem.remember("owner", {"kind": "fact", "title": "Informe norte", "content": "Plantilla N-1"}, message_id="12")
    item = mem.update(item["id"], {"action": "confirm"})
    mem.share(item["id"], item["version"], ["reader"])
    trace = mem.context("chat", "Informe norte", {}, profile_id="reader")["consulted"]
    assert len(trace) == 1 and trace[0]["version"] == 1

    def read(scope="shared-read", edit=None):
        return mem.consulted(trace, session_id="chat", profile_id="reader", memory_scope=scope, edit=edit)[0]

    assert read()["text"] == "Plantilla N-1"
    assert read()["scope"] == "shared"
    assert read("none") == read("own") == trace[0]
    assert "message_origin" not in read() and "current" not in read()
    with pytest.raises(ValueError, match="disponible para editar"):
        read(edit={"id": item["id"], "action": "disable", "version": 1})
    mem.share(item["id"], 1, [])
    assert read() == trace[0]
    assert mem.search("Informe norte", session_id="chat") == []
    mem.share(item["id"], 1, ["reader"])
    mem.context("chat", "", {}, profile_id="reader", incognito=True)
    assert read() == trace[0]
    assert mem.search("Informe norte", session_id="chat") == []


def test_ambiguous_reports_and_one_off_template_stay_outside_memory(store):
    mem = memory.memory_for(store)
    mem.context("north", "", {}, profile_id="bot")
    template = mem.remember("north", {"kind": "preference", "title": "Plantilla informe mensual", "content": "Formato N-1"})
    decision = mem.remember("north", {"kind": "fact", "title": "Decisión informe mensual", "content": "Revisar anexos A"})
    mem.context("south", "", {}, profile_id="bot")
    other = mem.remember("south", {"kind": "fact", "title": "Otro informe mensual", "content": "Formato S-2"})
    params = {"profile_id": "bot", "work_session_ids": ["north"]}
    selected = mem.context("new", "Informe mensual", {}, **params)
    assert {entry["id"] for entry in selected["consulted"]} == {template["id"], decision["id"]}
    assert "Formato N-1" not in selected["context"] and "Revisar anexos A" not in selected["context"]
    assert {v["content"] for v in mem.search("Informe mensual", session_id="new")} == {"Formato N-1", "Revisar anexos A"}
    assert other["id"] not in {entry["id"] for entry in mem.search("Informe mensual", session_id="new")}
    assert not mem.context("new", "Zyzzyva", {}, **params)["consulted"]
    assert not mem.context("new", "Informe mensual", {}, profile_id="bot", work_session_ids=[])["consulted"]
    with pytest.raises(ValueError, match="indicación puntual"):
        mem.remember("new", {"kind": "preference", "title": "Plantilla", "content": "Hoy usa otra plantilla"})
    capture = mem.capture("new", None, [], [{"message_id": "m1", "title": "Plantilla", "content": "Hoy usa otra plantilla"}], 100)
    assert capture["rejected"] == 1
    assert {item["id"] for item in mem.items()} == {template["id"], decision["id"], other["id"]}


def test_consulted_active_workstream_corrects_the_step_sent_to_the_model(store):
    mem = memory.memory_for(store)
    item = mem.remember("chat", {
        "kind": "workstream", "title": "Informe", "content": "Inspección mensual",
        "status": "activo", "next_step": "Consultar plano A-123",
    })
    refs = mem.context("chat", "", {})["consulted"]
    rows = mem.consulted(refs, session_id="chat", profile_id=None, memory_scope=None, edit={
        "id": item["id"], "version": 1, "action": "edit", "next_step": "Consultar plano B-456",
    })
    assert rows[0]["text"] == "Consultar plano A-123"
    selection = mem.context("chat", "", {})
    assert "Consultar plano B-456" in selection["context"]
    assert selection["withdrawn"] and "Consultar plano A-123" not in selection["context"]
