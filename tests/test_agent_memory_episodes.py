from datetime import date

import pytest

from backend.core.agent import memory
from backend.handlers import agent_internal
from tests.test_agent_memory import VERSIONS, _learn, _receipt
from tests.test_agent_memory import store as store
from tests.test_agent_memory_search import pytestmark as pytestmark
from tests.test_agent_memory_search import reopen_memory as reopen_memory


def test_flush_journal_writes_only_brief_valid_entries(store):
    mem = memory.memory_for(store)
    entry = {"title": "Decisión de formato", "content": "El informe quedará en CSV"}
    result = mem.flush_journal("s1", [
        entry,
        {"title": "Secreto", "content": "token=abc123"},
        {"title": "", "content": "sin título"},
    ])
    assert result == {"saved": 1, "rejected": 2, "deduplicated": 0}
    items = mem.search("CSV", session_id="s1")
    assert len(items) == 1
    assert items[0]["kind"] == "journal"
    assert items[0]["date"]

    assert mem.flush_journal("s1", [entry]) == {"saved": 0, "rejected": 0, "deduplicated": 1}
    repeated = mem.search("CSV", session_id="s1")
    assert [item["id"] for item in repeated] == [items[0]["id"]]
    assert len(repeated[0]["versions"]) == 1


def test_flush_journal_limits_entries(store):
    with pytest.raises(ValueError, match="hasta 5"):
        memory.memory_for(store).flush_journal("s1", [{"title": str(i), "content": "x"} for i in range(6)])


def test_layered_index_and_episode_evidence_across_restart(store, reopen_memory):
    mem = memory.memory_for(store)
    mem.context("s1", "", VERSIONS, profile_id="bot")
    project = mem.remember("s1", {"kind": "entity", "entity_type": "proyecto", "title": "Proyecto Sur",
                                  "content": "Carpeta azul", "aliases": ["PS"]})
    assert project["layer"] == "semantic"
    mem.remember("s1", {"kind": "preference", "title": "Idioma", "content": "Español", "essential": True})
    mem.remember("s1", {"kind": "fact", "title": "Proyecto Sur · sede", "content": "Oficina en Lima"})
    _receipt(store, "s1", "c1", "document_generate", "succeeded")
    _receipt(store, "s1", "c2", "artifact_print", "submitted")
    proc = _learn(store)
    assert proc["layer"] == "procedural" and proc["source"]["source_layer"] == "episodic"
    assert proc["source"]["evidence_ids"] == proc["source"]["op_ids"]
    entry = {"title": "Resumen de sesión · Informe", "content": "Objetivo: Informe mensual. Resultado: aprobado. "
             "Entregables: Sur.pdf. Correcciones: el usuario prefiere formato A4."}
    assert mem.flush_journal("s1", [entry])["saved"] == 1
    assert mem.flush_journal("s1", [entry])["deduplicated"] == 1
    mem.context("s2", "", VERSIONS, profile_id="bot")
    assert mem.flush_journal("s2", [entry])["saved"] == 1
    context = mem.context("s1", "Proyecto Sur informe mensual A4", VERSIONS, profile_id="bot")["context"]
    assert len(context.splitlines()) <= 10 and len(context) <= memory.CONTEXT_CHARS
    assert "Proyecto Sur (2)" in context and "Español" in context and "memory_search" in context
    assert all(text not in context for text in ("Sur.pdf", "A4", "Oficina en Lima", "Imprimir el PDF", "Carpeta azul"))
    assert memory.run("memory_search", {"query": "sede"}, store, "s1")["items"][0]["content"] == "Oficina en Lima"
    assert not memory.run("memory_search", {"query": "aprobado"}, store, "s1")["items"]
    found = memory.run("memory_search", {"query": "aprobado", "kind": "journal"}, store, "s1")["items"]
    assert {v["source"]["session_id"] for v in found} == {"s1", "s2"}
    assert all(v["layer"] == "episodic" and v["date"] == date.today().isoformat() for v in found)
    query = {"session_id": "s1", "query": "aprobado", "session_ids": ["s2"], "profile_id": "bot", "limit": 5}
    search = agent_internal.HANDLERS["agent_internal_memory_episodes"]
    episode, = search(query)["episodes"]
    assert episode["session_id"] == "s2"
    matched = {**query, "query": "sinónimo", "matched_sessions": ["s2"]}
    assert search(matched)["episodes"] == [episode]
    assert not search({**matched, "session_ids": ["s1"]})["episodes"]
    assert not search({**matched, "query": "sinónimo ayer"})["episodes"]
    assert not search({**query, "profile_id": "other"})["episodes"]
    assert not search({**query, "memory_scope": "none"})["episodes"]
    assert not search({**query, "session_ids": []})["episodes"]
    ids = [episode["journal_id"]]
    candidate = {"title": "Formato", "content": "Prefiere A4", "explicit": True, "sources": ids}
    assert mem.capture("s1", None, [], [candidate], 1)["rejected"] == 1
    assert mem.promote("s1", [{**candidate, "kind": "preference"}])["rejected"] == 1
    assert mem.consolidate("bot", "own", ids, [], [candidate], [])["promoted"] == 1
    reopened = reopen_memory()
    promoted = reopened.search("Formato", kind="preference")[0]
    assert promoted["content"] == "Prefiere A4"
    assert promoted["layer"] == "semantic" and promoted["source"]["source_layer"] == "episodic"
    assert promoted["source"]["evidence_ids"] == ids
    assert reopened.explain(promoted["id"])["explanation"]["evidence"][0]["journal_id"] == ids[0]
    assert reopened.search("PS", kind="entity")[0]["entity_type"] == "proyecto"
    reopened.update(ids[0], {"action": "disable"})
    assert not reopened.episodes("s1", "aprobado", {"s2"}, "bot", None, 5)
    reopened.update(ids[0], {"action": "enable"})
    assert reopened.episodes("s1", "aprobado", {"s2"}, "bot", None, 5) == [episode]


def test_index_reserves_room_for_open_work_and_caps_long_lines(store):
    mem = memory.memory_for(store)
    for n in range(12):
        rule = mem.remember("s", {"kind": "rule", "title": f"Nota {n}", "content": "Texto\nmultilínea"})
        mem.update(rule["id"], {"action": "confirm", "version": 1})
    mem.remember("s", {"kind": "workstream", "title": "Contrato", "content": "Datos del contrato",
                       "status": "activo", "next_step": "Firmar\nel lunes"})
    mem.remember("s", {"kind": "preference", "title": "Tono", "essential": True, "content": "Breve\ny directo"})
    for n in range(5):
        mem.remember("s", {"kind": "fact", "title": f"Dato {n}", "essential": True, "content": "x" * 2000})
    index = mem.context("s", "contrato", {})["context"]
    assert len(index.splitlines()) == 10 and len(index) <= memory.CONTEXT_CHARS
    assert "Texto multilínea" in index and "Firmar el lunes" in index and "Breve y directo" in index
    assert "Datos del contrato" not in index and "Reglas (12)" in index


def test_automatic_episodes_respect_private_scope_and_secrets(store):
    mem = memory.memory_for(store)
    episode = {"title": "Resumen de sesión · Prueba", "content": "Resultado privado"}
    mem.context("source", "", {}, profile_id="a", incognito=True)
    assert mem.flush_journal("source", [episode])["rejected"] == 1
    mem.context("source", "", {}, profile_id="a", incognito=False)
    assert mem.flush_journal("source", [{**episode, "content": "password=ejemplo123"}])["rejected"] == 1
    assert mem.flush_journal("source", [episode])["saved"] == 1
    selected = mem.context("source", "privado", {}, profile_id="a")
    assert "kind=journal" in selected["context"] and "Resultado privado" not in selected["context"]
    assert not selected["items"] and not selected["references"] and not selected["consulted"]
    mem.context("other", "", {}, profile_id="b")
    assert not mem.episodes("other", "privado", {"source"}, "a", None, 1)
    assert not mem.episodes("other", "privado", {"source"}, "b", None, 1)
    assert mem.context("other", "", {}, profile_id="b")["context"] == ""
