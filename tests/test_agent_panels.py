from __future__ import annotations

import json
import time

import pytest

from backend.core.agent import agent, agent_tools
from backend.handlers import agent_internal


@pytest.fixture()
def dispatch(tmp_path, monkeypatch):
    store = agent.AgentStore(tmp_path / "agent")
    runner = agent.AgentRunner(store, lambda _: None)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    monkeypatch.setattr(agent, "get_agent_runner", lambda: runner)

    def run(call_id: str, name: str, params: dict) -> dict:
        call = {"session_id": "s1", "call_id": call_id, "name": name, "params": params}
        out = agent_internal.HANDLERS["agent_internal_dispatch"](call)
        deadline = time.monotonic() + 10
        while out["result"] is None and time.monotonic() < deadline:
            time.sleep(0.02)
            out = agent_internal.HANDLERS["agent_internal_dispatch_result"]({"session_id": "s1", "call_id": call_id})
        result = json.loads(out["result"])
        assert isinstance(result, dict)
        return result

    return run


@pytest.mark.parametrize(("options", "response", "status", "message"), [
    (["PDF", "Excel"], {"choice": "Excel"}, "answered", "Opción elegida: Excel"),
    (["PDF"], {"dismissed": True}, "dismissed", "El usuario omitió el panel sin responder."),
])
def test_choice_panel_persists_its_single_decision(dispatch, tmp_path, options, response, status, message):
    result = dispatch("ask-1", "panel_show", {"type": "choice", "props": {"prompt": "¿Formato?", "options": list(options)}})
    panel_id = result["panel"]["id"]
    assert result["panel"] == {"id": panel_id, "type": "choice"}
    assert "panel_show" in agent_tools.READ_TOOLS
    [panel] = agent_internal.HANDLERS["agent_internal_artifacts"]({"session_id": "s1"})["panels"]
    assert panel["call_id"] == "ask-1" and panel["status"] == "open" and panel["props"]["options"] == options
    respond = agent_internal.HANDLERS["agent_panel_respond"]
    out = respond({"session_id": "s1", "panel_id": panel_id, "response": dict(response)})
    assert out["message"] == f"[panel:{panel_id}] {message}"
    assert out["panel"]["status"] == status
    with pytest.raises(Exception, match="ya no está activo"):
        respond({"session_id": "s1", "panel_id": panel_id, "response": {"choice": "PDF"}})
    [reloaded] = agent.AgentStore(tmp_path / "agent").panels_for("s1")
    assert reloaded["status"] == status and reloaded["response"] == response


def test_form_response_lists_values_and_other_sessions_are_isolated(dispatch):
    panel_id = dispatch("form-1", "panel_show", {"type": "form", "props": {"fields": [{"name": "zona", "label": "Zona"}]}})["panel"]["id"]
    respond = agent_internal.HANDLERS["agent_panel_respond"]
    with pytest.raises(Exception, match="ya no está activo"):
        respond({"session_id": "other", "panel_id": panel_id, "response": {"values": {"zona": "Norte"}}})
    with pytest.raises(Exception, match="necesita valores"):
        respond({"session_id": "s1", "panel_id": panel_id, "response": {}})
    out = respond({"session_id": "s1", "panel_id": panel_id, "response": {"values": {"zona": "Norte", "urgente": True}}})
    assert out["message"] == f"[panel:{panel_id}] Formulario enviado:\n- zona: Norte\n- urgente: true"


def test_panel_delivery_keeps_the_first_decision_until_the_chat_accepts_it(dispatch, tmp_path):
    panel_id = dispatch("delivery-1", "panel_show", {"type": "choice", "props": {"prompt": "¿Formato?", "options": ["PDF", "Excel"]}})["panel"]["id"]
    prepare = agent_internal.HANDLERS["agent_internal_panel_prepare_delivery"]
    complete = agent_internal.HANDLERS["agent_internal_panel_complete_delivery"]
    address = {"session_id": "s1", "panel_id": panel_id}
    with pytest.raises(Exception, match=r"supera 12\.000"):
        prepare({**address, "response": {"choice": "a" * 12_000}})
    first = prepare({**address, "response": {"choice": "PDF"}})
    assert first["panel"]["delivery_pending"] is True
    assert prepare({**address, "response": {"choice": "PDF"}}) == first
    with pytest.raises(Exception, match="ya no está activo"):
        prepare({**address, "response": {"choice": "Excel"}})
    with pytest.raises(Exception, match="no tiene una respuesta preparada"):
        complete({**address, "session_id": "s2"})
    [saved] = agent.AgentStore(tmp_path / "agent").panels_for("s1")
    assert saved["delivery_pending"] is True and saved["response"] == {"choice": "PDF"}
    delivered = complete(address)
    assert delivered["panel"]["delivery_pending"] is False
    assert complete(address) == delivered


def test_invalid_panels_are_rejected_and_tables_take_no_answers(dispatch):
    assert "error" in dispatch("bad-1", "panel_show", {"type": "page", "props": {}})
    assert "error" in dispatch("bad-2", "panel_show", {"type": "choice", "props": {"text": "x" * 210_000}})
    panel_id = dispatch("table-1", "panel_show", {"type": "table", "props": {"columns": ["OT"], "rows": [[1]]}})["panel"]["id"]
    for response in ({"choice": "x"}, {"dismissed": True}):
        with pytest.raises(Exception, match="no admite respuestas"):
            agent_internal.HANDLERS["agent_panel_respond"]({"session_id": "s1", "panel_id": panel_id, "response": dict(response)})
    assert [panel["type"] for panel in agent.get_agent_store().panels_for("s1")] == ["table"]


def test_page_create_emits_a_page_panel(dispatch):
    result = dispatch("page-1", "page_create", {"title": "Avance", "html": "<h1>Avance</h1>", "script": ""})
    [panel] = agent.get_agent_store().panels_for("s1")
    assert result["panel"] == {"id": panel["id"], "type": "page"}
    assert panel["props"] == {"artifact_id": result["artifact"]["id"], "sha256": result["artifact"]["files"][0]["sha256"],
                              "title": "Avance"}


def test_table_reads_only_completed_result_in_session(dispatch):
    store = agent.get_agent_store()
    path = store.drafts_dir("s1") / "rows.csv"
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text("name,value\nA,1\nB,2\n")
    data = dispatch("first", "file_read", {"path": str(path), "max_rows": 1})
    assert data["total_rows"] == 2
    props = {"type": "table", "props": {"result_call_id": "first"}}
    result = dispatch("second", "panel_show", props)
    assert result["panel"]["revision"] == 1
    saved = store.panels_for("s1")[0]["props"]
    assert saved["rows"] == [["A", "1"]] and saved["sample"]
    with pytest.raises(ValueError):
        agent_tools.run("panel_show", props, store, "s2")
