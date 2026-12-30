import json

import pytest

from backend.core.agent import memory
from tests.test_agent_memory import store as store
from tests.test_agent_memory_search import reopen_memory as reopen_memory


@pytest.mark.parametrize("raw", [
    b'{"items":', b"\xff", b"[]", b'{"items":null}', b'{"items":{},"schema_version":2}',
    b'{"items":{"x":{"kind":"future"}}}', b'{"items":{},"scopes":{"chat":"future"}}',
])
def test_unreadable_or_unknown_format_is_never_replaced(tmp_path, reopen_memory, raw):
    path = tmp_path / "memory.json"
    path.write_bytes(raw)
    with pytest.raises(ValueError, match=r"memory\.json"):
        reopen_memory().context("chat", "", {}, profile_id="bot")
    assert path.read_bytes() == raw


def test_memory_read_error_is_not_a_new_store(tmp_path, reopen_memory):
    (tmp_path / "memory.json").mkdir()
    with pytest.raises(OSError):
        reopen_memory()


def test_legacy_items_and_failed_save_survive_next_write(store, tmp_path, reopen_memory, monkeypatch):
    item = memory.memory_for(store).remember("chat", {"kind": "fact", "title": "Sede", "content": "Lima"})
    path = tmp_path / "memory.json"
    legacy = {"items": json.loads(path.read_text(encoding="utf-8"))["items"]}
    path.write_text(json.dumps(legacy), encoding="utf-8")
    mem = reopen_memory()

    def fail(*args):
        raise OSError("disco lleno")

    with monkeypatch.context() as patch:
        patch.setattr("backend.utils.atomic_write.os.replace", fail)
        with pytest.raises(OSError, match="disco lleno"):
            mem.delete(item["id"])
    assert mem.items() == [item]
    assert mem.current_revision() == 0
    assert not mem.context("chat", "Sede", {})["withdrawn"]
    assert reopen_memory().search("Lima")[0]["id"] == item["id"]


@pytest.mark.parametrize("operation", ["forget", "tidy", "replace"])
def test_shared_read_does_not_grant_global_writes(store, operation):
    mem = memory.memory_for(store)
    general = mem.remember("general", {"kind": "fact", "title": "Sede", "content": "Lima"})
    mem.context("chat", "", {}, profile_id="bot", memory_scope="shared-read")
    assert mem.search("Lima", session_id="chat")
    if operation == "forget":
        result = memory.run("memory_forget", {"query": "Sede"}, store, "chat")
        assert not result["forgotten"]
    elif operation == "tidy":
        assert not memory.run("memory_tidy", {"action": "snapshot"}, store, "chat")["lines"]
    else:
        with pytest.raises(ValueError, match="ya no existe"):
            mem.remember("chat", {"kind": "fact", "title": "Cambio", "content": "Cusco", "supersedes": general["id"]})
    assert mem.items() == [general]


def test_work_filter_covers_explanations_updates_capture_and_forgetting(store):
    mem = memory.memory_for(store)
    mem.context("south", "", {}, profile_id="bot")
    south = mem.remember("south", {"kind": "fact", "title": "Informe", "content": "Sur"})
    mem.context("north", "", {}, profile_id="bot", work_session_ids=["north"])
    with pytest.raises(ValueError, match="ya no existe"):
        mem.explain(south["id"], session_id="north")
    with pytest.raises(ValueError, match="ya no existe"):
        mem.remember("north", {"kind": "fact", "title": "Cambio", "content": "Norte", "supersedes": south["id"]})
    assert not mem.capture_input("north", None)["memories"]
    north = mem.remember("north", {"kind": "fact", "title": "Informe", "content": "Norte"})
    assert north["id"] != south["id"]
    assert mem.capture("north", None, [{"message_id": "m1", "title": "Informe", "content": "Nuevo norte"}], [], 1)["updated"] == 1
    assert mem.search("Nuevo", session_id="north")[0]["id"] == north["id"]
    result = memory.run("memory_forget", {"query": "Informe"}, store, "north")
    assert [row["id"] for row in result["forgotten"]] == [north["id"]]
    with pytest.raises(ValueError, match="ya no existe"):
        mem.explain(north["id"], session_id="north")
    assert mem.explain(north["id"])["item"]["status"] == "forgotten"
    assert mem.explain(south["id"])["item"] == south
    mem.update(north["id"], {"action": "enable"})
    assert mem.explain(north["id"], session_id="north")["item"]["content"] == "Nuevo norte"


def test_corrected_identifier_stays_in_history_only(store, reopen_memory):
    mem = memory.memory_for(store)
    fact = {"kind": "fact", "title": "Identificador de Mirador Azul"}
    first = mem.remember("chat", {**fact, "content": "Proyecto Mirador Azul: identificador MA-917366."})
    mem.remember("next", {**fact, "content": "Identificador MA-620902 (actualizado por el usuario; antes MA-917366)."})
    reopened = reopen_memory()
    context = reopened.context("new", "Mirador Azul", {})
    assert "MA-917366" not in context["context"]
    assert reopened.search("Mirador Azul", session_id="new")[0]["content"] == "Identificador MA-620902."
    assert memory._fingerprints({"content": "MA-917366"}) <= set(context["withdrawn"])
    assert reopened.items()[0]["version"] == 2
    reopened.update(first["id"], {"action": "revert", "version": 1})
    assert reopen_memory().items()[0]["content"] == first["content"]


@pytest.mark.parametrize("renamed", [False, True])
def test_background_capture_cannot_restore_retired_identifiers(store, reopen_memory, renamed):
    mem = memory.memory_for(store)
    mem.context("chat", "", {}, profile_id="bot")
    fact = {"kind": "fact", "title": "Proyecto Mirador Azul"}
    first = mem.remember("chat", {**fact, "content": "Identificador MA-565961"})
    if renamed:
        fact.update(title="Código vigente de Mirador Azul", supersedes=first["id"])
    current = mem.remember("chat", {**fact, "content": "Identificador MA-274649"})
    stale = {"message_id": "m1", "title": "Referencia", "content": "El código inicial era MA-565961."}
    assert mem.capture("chat", None, [stale], [], 100)["rejected"] == 1
    memory.run("memory_forget", {"id": current["id"]}, store, "chat")
    mem = reopen_memory()
    quote = {"message_id": "m1", "title": "Identificador del proyecto", "content": "Mirador Azul ahora es MA-274649 (antes MA-565961)."}
    latest = {"message_id": "m1", "title": "Dato", "content": "Mirador Azul usa MA-274649."}
    assert mem.capture("chat", None, [quote, latest], [], 200)["rejected"] == 2
    assert not mem.search("Mirador Azul", session_id="chat")
    mem.context("other", "", {}, profile_id="other")
    assert mem.capture("other", None, [latest], [], 300)["promoted"] == 1
    mem.update(current["id"], {"action": "enable"})
    assert mem.search("Mirador Azul", session_id="chat")[0]["id"] == current["id"]


def test_identifier_cleanup_requires_a_verified_previous_value(store):
    mem = memory.memory_for(store)
    fact = {"kind": "fact", "title": "Mirador Azul"}
    mem.remember("chat", {**fact, "content": "Identificador MA-917366"})
    content = "Referencia MA-620902 (antes MA-555555)."
    updated = mem.remember("chat", {**fact, "content": content})
    assert updated["content"] == content
    edited = "Referencia MA-710101 (antes MA-620902)."
    assert mem.update(updated["id"], {"action": "edit", "content": edited})["content"] == edited


def test_conditional_answer_is_not_a_durable_preference(store):
    mem = memory.memory_for(store)
    entry = {"message_id": "m1", "title": "Respuesta", "content": "Si desconoces el dato, dilo sin suponerlo."}
    durable = {"message_id": "m1", "title": "Formato", "content": "Prefiero recibir siempre los informes en formato ODT."}
    assert mem.capture("chat", None, [], [entry, durable], 100)["rejected"] == 1
    assert [item["content"] for item in mem.items()] == [durable["content"]]
    with pytest.raises(ValueError, match="indicación puntual"):
        mem.remember("chat", {"kind": "preference", **entry})
    recurring = "Si no lo sabes, dímelo siempre."
    assert mem.remember("chat", {"kind": "preference", **entry, "content": recurring})["content"] == recurring


def test_late_or_repeated_capture_cannot_undo_a_newer_value(store, reopen_memory):
    mem = memory.memory_for(store)
    mem.capture("chat", None, [{"message_id": "m1", "title": "Sede", "content": "Lima"}], [], 200)
    saved = reopen_memory()
    revision = saved.current_revision()
    for timestamp in (100, 200):
        counts = saved.capture("chat", None, [{"message_id": "m1", "title": "Sede", "content": "Piura"}], [], timestamp)
        assert counts["updated"] == 0
        assert saved.current_revision() == revision
        assert saved.items()[0]["content"] == "Lima"
    assert saved.capture("chat", None, [{"message_id": "m1", "title": "Sede", "content": "Cusco"}], [], 300)["updated"] == 1
    assert reopen_memory().items()[0]["content"] == "Cusco"


def test_capture_does_not_confuse_a_title_with_another_facts_content(store):
    mem = memory.memory_for(store)
    first = mem.remember("chat", {"kind": "fact", "title": "Sede", "content": "Lima"})
    counts = mem.capture("chat", None, [{"message_id": "m1", "title": "Lima", "content": "La oficina abre los lunes"}], [], 10)
    assert counts["promoted"] == 1
    assert mem.explain(first["id"])["item"] == first
    counts = mem.capture("chat", None, [{"message_id": "m1", "title": "Sede", "content": "Cusco"}], [], 20)
    assert counts["updated"] == 1
    assert mem.explain(first["id"])["item"]["content"] == "Cusco"


def test_matching_fact_precedes_generic_preferences_even_for_long_queries(store):
    mem = memory.memory_for(store)
    for topic in ("Papel", "Fechas", "Correo", "Firma", "Color", "Idioma", "Hora", "Estilo"):
        mem.remember("chat", {"kind": "preference", "title": topic, "content": f"Uso habitual de {topic}"})
    fact = mem.remember("chat", {"kind": "fact", "title": "Orquídea", "content": "Oficina central"})
    selection = mem.context("chat", "¿Recuerdas dónde queda exactamente aquel proyecto Orquídea que mencioné ayer?", {})
    assert selection["items"][0] == fact["id"]
    assert selection["matched"]
    assert not mem.context("chat", "¿Recuerdas Tulipán?", {})["matched"]


def test_unknown_short_alias_never_lists_unrelated_memories(store):
    mem = memory.memory_for(store)
    mem.remember("chat", {"kind": "fact", "title": "Oficina", "content": "Lima"})
    assert mem.search("R7") == []
    assert mem.search("  ")


def test_dream_cannot_replace_a_fact_with_a_read_only_duplicate(store):
    mem = memory.memory_for(store)
    general = mem.remember("general", {"kind": "fact", "title": "Sede", "content": "Lima"})
    mem.context("chat", "", {}, profile_id="bot")
    own = mem.remember("chat", {"kind": "fact", "title": "Base", "content": "Cusco"})
    journal = mem.remember("chat", {"kind": "journal", "title": "Visita", "content": "Confirmo Lima"})
    source = journal["id"]
    entry = {"message_id": "m1", "title": "Sede", "content": "Lima", "sources": [source], "explicit": True, "supersedes": own["id"]}
    result = mem.consolidate("bot", None, [source], [entry], [], [])
    assert result["superseded"] == 0
    assert mem.explain(general["id"])["item"] == general
    assert mem.explain(own["id"])["item"] == own


def test_disabled_journal_is_not_evidence_for_pending_consolidation(store):
    mem = memory.memory_for(store)
    mem.context("chat", "", {}, profile_id="bot")
    journal = mem.remember("chat", {"kind": "journal", "title": "Visita", "content": "Confirmo Lima"})
    source = journal["id"]
    entry = {"message_id": "m1", "title": "Sede", "content": "Lima", "sources": [source], "explicit": True}
    old = mem.remember("chat", {"kind": "fact", "title": "Oficina", "content": "Cusco"})
    mem.update(source, {"action": "disable"})
    result = mem.consolidate("bot", None, [source], [entry], [], [old["id"]])
    assert result["promoted"] == result["archived"] == result["obsoleted"] == 0
    assert result["rejected"] == 2
    mem.update(source, {"action": "enable"})
    assert mem.consolidate("bot", None, [source], [entry], [], [])["promoted"] == 1
    fact = mem.search("Sede", kind="fact")[0]
    assert mem.explain(fact["id"], session_id="chat")["explanation"]["evidence"]
    mem.update(source, {"action": "disable"})
    assert "Confirmo Lima" not in str(mem.explain(fact["id"], session_id="chat"))
