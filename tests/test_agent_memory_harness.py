import pytest

from backend.core.agent import agent, agent_tools, memory
from backend.handlers import agent_internal
from tests.test_agent_memory import VERSIONS
from tests.test_agent_memory import store as store
from tests.test_agent_memory_search import pytestmark as pytestmark
from tests.test_agent_memory_search import reopen_memory as reopen_memory


def test_typed_snapshot_prioritizes_confirmed_rules_and_active_work(store, reopen_memory):
    mem = memory.memory_for(store)

    def context(session="s1", profile="bot"):
        return mem.context(session, "entrega", {}, profile_id=profile)

    context()
    rule = mem.remember("s1", {"kind": "rule", "title": "Formato", "content": "Usa PDF"})
    work = mem.remember("s1", {"kind": "workstream", "title": "Entrega",
                               "content": "Informe", "status": "activo", "next_step": "Revisar anexos"})
    fact = mem.remember("s1", {"kind": "fact", "title": "Fecha de entrega", "content": "Hoy"})
    assert context()["items"] == [work["id"], fact["id"]]
    with pytest.raises(ValueError, match="La regla cambió"):
        mem.update(rule["id"], {"action": "confirm", "version": 0})
    mem.update(rule["id"], {"action": "confirm", "version": rule["version"]})
    assert context()["items"] == [rule["id"], work["id"], fact["id"]]
    assert "Usa PDF" in context("s2")["context"]
    assert context("s3", "otro")["items"] == []
    mem.update(work["id"], {"action": "edit", "workstream_status": "pausado"})
    assert "Trabajos en curso activos" not in context()["context"]
    mem.update(work["id"], {"action": "edit", "workstream_status": "activo"})
    assert "Revisar anexos" in context()["context"]
    reopened = reopen_memory()
    assert reopened.context("s4", "hola", {}, profile_id="bot")["items"] == [rule["id"], work["id"]]
    with pytest.raises(ValueError, match="espacio disponible"):
        mem.update(rule["id"], {"action": "edit", "content": "á" * memory.RULES_MAX_BYTES})
    mem.update(rule["id"], {"action": "disable"})
    assert "Usa PDF" not in context()["context"]
    mem.update(rule["id"], {"action": "enable"})
    assert "Usa PDF" in context()["context"]


def test_work_that_needs_the_user_comes_first_with_what_it_needs(store):
    mem = memory.memory_for(store)

    def context():
        return mem.context("s1", "entrega", {}, profile_id="bot")

    with pytest.raises(ValueError, match="needs"):
        mem.remember("s1", {"kind": "workstream", "title": "Contrato", "content": "Firma", "status": "necesita_usuario"})
    active = mem.remember("s1", {"kind": "workstream", "title": "Entrega", "content": "Informe",
                                 "status": "activo", "next_step": "Revisar anexos"})
    blocked = mem.remember("s1", {"kind": "workstream", "title": "Contrato", "content": "Firma del cliente",
                                  "status": "necesita_usuario", "needs": "El NIF del cliente"})
    snapshot = context()
    assert snapshot["items"][:2] == [blocked["id"], active["id"]]
    assert "- Contrato — Necesita del usuario: El NIF del cliente" in snapshot["context"]
    assert snapshot["context"].index("Contrato") < snapshot["context"].index("Entrega")

    mem.update(blocked["id"], {"action": "edit", "workstream_status": "activo", "next_step": "Enviar el contrato"})
    assert "Necesita del usuario" not in context()["context"]
    assert "Enviar el contrato" in context()["context"]


def test_automatic_memory_cannot_create_a_rule(store):
    mem = memory.memory_for(store)
    proposal = {"kind": "rule", "title": "Formato", "content": "Usa PDF", "confidence": "confirmed"}
    assert mem.promote("s1", [proposal])["rejected"] == 1
    mem.capture("s1", None, [proposal], [proposal], 1)
    assert {item["kind"] for item in mem.items()} <= {"fact", "preference"}


def test_memory_write_tools_are_not_approval_gated():
    specs = {spec["name"]: spec for spec in memory.TOOL_SPECS}
    assert specs["memory_remember"]["gated"] is False
    assert specs["procedure_learn"]["gated"] is False
    assert specs["memory_search"]["gated"] is False
    essential = specs["memory_remember"]["inputSchema"]["properties"]["essential"]
    assert essential["type"] == "boolean"
    assert "essential" not in specs["memory_remember"]["inputSchema"]["required"]


@pytest.mark.parametrize("action", ["edit", "confirm"])
def test_agent_cannot_overwrite_or_supersede_a_human_confirmed_memory(store, action, reopen_memory):
    original = {"kind": "preference", "title": "Formato del informe", "content": "Usa PDF"}
    created = agent_tools.run("memory_remember", original, store, "s1")["remembered"]
    confirmed = memory.memory_for(store).update(created["id"], {"action": action, "content": "Usa DOCX"})
    overwrite = {**original, "content": "Usa XLSX"}
    supersede = {**overwrite, "title": "Nuevo formato del informe", "supersedes": created["id"]}

    for params in (overwrite, supersede):
        with pytest.raises(ValueError, match="Propón el cambio en el chat"):
            agent_tools.run("memory_remember", params, store, "s2")

    assert reopen_memory().items() == [confirmed]


def test_essential_memory_is_injected_without_relevance(store):
    mem = memory.memory_for(store)
    pinned = agent_tools.run(
        "memory_remember",
        {"kind": "fact", "title": "Zapatos de seguridad", "content": "La bodega exige casco", "essential": True},
        store,
        "s1",
    )["remembered"]
    assert pinned["essential"] is True
    unrelated = agent_tools.run(
        "memory_remember",
        {"kind": "fact", "title": "Formato carta", "content": "Los informes van en carta"},
        store,
        "s1",
    )["remembered"]
    assert "essential" not in unrelated
    rendered = mem.context("s1", "cuánto vale el tornillo de 3 pulgadas", VERSIONS)
    assert "Zapatos de seguridad" in rendered["context"], "el recuerdo fijado entra sin relevancia temática"
    assert "Formato carta" not in rendered["context"], "el no fijado sigue compitiendo por relevancia"
    assert str(pinned["id"]) in rendered["items"]


def test_essential_memories_do_not_consume_the_ranked_item_budget(store):
    mem = memory.memory_for(store)
    for index in range(3):
        agent_tools.run(
            "memory_remember",
            {"kind": "fact", "title": f"Fijado {index}", "content": f"hecho fijado {index}", "essential": True},
            store,
            "s1",
        )
    words = ["alfa", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliett"]
    for index in range(memory.CONTEXT_ITEMS + 2):
        agent_tools.run(
            "memory_remember",
            {"kind": "fact", "title": f"Dato {words[index]}", "content": f"el valor de {words[index]} es {index}"},
            store,
            "s1",
        )
    rendered = mem.context("s1", " ".join(words), VERSIONS)
    lines = [line for line in rendered["context"].splitlines() if line.startswith("- ")]
    pinned_lines = [line for line in lines if "Fijado" in line]
    ranked_lines = [line for line in lines if "Dato" in line]
    assert len(pinned_lines) == 3, "los fijados entran todos sin consumir el cupo"
    assert len(ranked_lines) == memory.CONTEXT_ITEMS, "el cupo de relevancia se mantiene para el resto"


def test_essential_requires_boolean_and_rejects_journals(store):
    with pytest.raises(ValueError, match="verdadero o falso"):
        agent_tools.run(
            "memory_remember", {"kind": "fact", "title": "X", "content": "Y", "essential": "sí"}, store, "s1"
        )
    with pytest.raises(ValueError, match="diario es episódico"):
        agent_tools.run(
            "memory_remember",
            {"kind": "journal", "title": "Bitácora", "content": "hoy pasó algo", "essential": True},
            store,
            "s1",
        )


def test_pin_and_unpin_actions_toggle_injection(store):
    mem = memory.memory_for(store)
    remembered = agent_tools.run(
        "memory_remember", {"kind": "fact", "title": "Tono", "content": "Prefiere respuestas breves"}, store, "s1"
    )["remembered"]
    text = "presupuesto anual de tuberías"
    assert remembered["title"] not in mem.context("s1", text, VERSIONS)["context"]
    pinned = mem.update(remembered["id"], {"action": "pin"})
    assert pinned["essential"] is True
    assert "Tono" in mem.context("s1", text, VERSIONS)["context"]
    unpinned = mem.update(remembered["id"], {"action": "unpin"})
    assert "essential" not in unpinned
    assert "Tono" not in mem.context("s1", text, VERSIONS)["context"]


def test_pin_rejects_journals_and_procedures(store):
    journal = agent_tools.run(
        "memory_remember", {"kind": "journal", "title": "Bitácora", "content": "hoy pasó algo"}, store, "s1"
    )["remembered"]
    mem = memory.memory_for(store)
    with pytest.raises(ValueError, match="hechos y preferencias"):
        mem.update(journal["id"], {"action": "pin"})
    with pytest.raises(ValueError, match="Acción de memoria no válida"):
        mem.update(journal["id"], {"action": "fijar"})


def test_pin_unpin_roundtrip_through_ipc_handler(store, monkeypatch):
    remembered = agent_tools.run(
        "memory_remember", {"kind": "fact", "title": "Puerto", "content": "El servidor usa el 8443"}, store, "s1"
    )["remembered"]
    result = agent_internal._memory_update({"id": remembered["id"], "action": "pin"})
    assert result["item"]["essential"] is True
    result = agent_internal._memory_update({"id": remembered["id"], "action": "unpin"})
    assert "essential" not in result["item"]


def test_capture_absorbs_memories_and_advances_watermark(store):
    mem = memory.memory_for(store)
    counts = mem.capture(
        "s1",
        None,
        [{"title": "Puerto del servidor", "content": "El servidor usa el 8443"}],
        [{"title": "Tono breve", "content": "Prefiere respuestas breves"}],
        up_to_ts=5000,
    )
    assert counts["promoted"] == 2
    assert mem.capture_watermark("s1") == 5000
    titles = {item["title"] for item in mem.items()}
    assert {"Puerto del servidor", "Tono breve"} <= titles
    sources = {item["source"].get("via") for item in mem.items()}
    assert "capture" in sources
    again = mem.capture(
        "s1", None, [{"title": "Puerto del servidor", "content": "El servidor usa el 8443"}], [], up_to_ts=6000
    )
    assert again["promoted"] == 0 and again["deduplicated"] + again["updated"] == 1
    assert mem.capture_watermark("s1") == 6000


def test_capture_watermark_never_goes_backwards_and_persists(store, tmp_path):
    mem = memory.memory_for(store)
    mem.capture("s1", None, [], [], up_to_ts=9000)
    mem.capture("s1", None, [], [], up_to_ts=3000)
    assert mem.capture_watermark("s1") == 9000
    monkeypatch_store = agent.AgentStore(tmp_path)
    reloaded = memory.memory_for(monkeypatch_store)
    assert reloaded.capture_watermark("s1") == 9000, "la marca sobrevive a la relectura del disco"


def test_capture_respects_scope_none_and_incognito(store):
    mem = memory.memory_for(store)
    with pytest.raises(ValueError, match="no usa memoria"):
        mem.capture("s1", "none", [{"title": "X", "content": "Y"}], [], up_to_ts=1000)
    mem._incognito.add("s9")
    counts = mem.capture("s9", None, [{"title": "X", "content": "Y"}], [], up_to_ts=1000)
    assert counts["rejected"] == 1
    assert not any(item["title"] == "X" for item in mem.items())


def test_capture_input_lists_active_memories_for_dedupe(store):
    mem = memory.memory_for(store)
    agent_tools.run(
        "memory_remember",
        {"kind": "fact", "title": "Formato carta", "content": "Los informes van en carta"},
        store,
        "s1",
    )
    result = mem.capture_input("s1", None)
    assert any(entry["title"] == "Formato carta" for entry in result["memories"])
    assert result["since_ts"] == 0
