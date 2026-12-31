import pytest

from backend.core.agent import memory, memory_index
from backend.handlers import agent_internal
from tests.test_agent_memory_search import pytestmark as pytestmark
from tests.test_agent_memory_search import reopen_memory as reopen_memory
from tests.test_agent_memory_search import store as store


@pytest.fixture()
def mem(store):
    instance = memory.memory_for(store)
    instance.context("s", "", {}, profile_id="p")
    return instance


def test_inferred_lifetime_tracks_usage_across_restarts(mem, monkeypatch, reopen_memory):
    now = memory._now()
    monkeypatch.setattr(memory, "_now", lambda: now)
    mem.promote("s", [{"kind": "fact", "title": title, "content": title, "message_id": title}
                      for title in ("Arándanos", "Castillo", "Papel", "Sellos")])
    ids = {row["title"]: row["id"] for row in mem.items()}
    mem.update(ids["Papel"], {"action": "pin"})
    mem.update(ids["Sellos"], {"action": "confirm"})
    now += 28 * 86400000
    used = mem.context("s", "Arándanos", {}, profile_id="p")["items"]
    assert ids["Arándanos"] in used and ids["Castillo"] not in used
    now += 3 * 86400000
    reopened = reopen_memory()
    assert {row["title"] for row in reopened.search("", session_id="s")} == {"Arándanos", "Papel", "Sellos"}
    reopened.update(ids["Papel"], {"action": "unpin"})
    now += 31 * 86400000
    assert [row["title"] for row in reopened.search("", session_id="s")] == ["Sellos"]


def journal(mem):
    return mem.remember("s", {"kind": "journal", "title": "Visita", "content": "La oficina está en Lima"})["id"]


def events():
    return agent_internal.HANDLERS["agent_memory_consolidations"]({})["events"]


def decide(action, decision):
    return agent_internal.HANDLERS["agent_memory_decide"]({"id": action["id"], "decision": decision})


def test_audit_and_independent_undo_after_restart(mem, reopen_memory):
    old = mem.remember("s", {"kind": "fact", "title": "Sede", "content": "Quito"})
    source = journal(mem)
    entry = {"title": "Destino", "content": "Lima", "sources": [source], "explicit": True}
    mem.consolidate("p", None, [source], [entry], [], [old["id"]])
    event = events()[0]
    assert event["counts"]["obsoleted"] == 1
    actions = {a["action"]: a for a in event["actions"]}
    assert actions["promoted"]["evidence"][0]["snippet"] == "La oficina está en Lima"
    decide(actions["suspended"], "undo")
    assert len(mem.search("", kind="fact")) == 2
    decide(actions["promoted"], "undo")
    assert [row["title"] for row in reopen_memory().search("", kind="fact")] == ["Sede"]
    assert events()[0]["actions"][0]["state"] == "undone"
    assert events()[0]["actions"][0]["decided_at"] >= event["at"]


@pytest.mark.parametrize("semantic", [False, True])
def test_merge_is_only_proposed_and_survives_restart(mem, monkeypatch, reopen_memory, semantic):
    first = "Prefiere los informes mensuales en formato PDF"
    second = "Envía el reporte como documento portátil" if semantic else "Prefiere informes mensuales en PDF"
    if semantic:
        monkeypatch.setattr(memory_index, "active_embedder", lambda: lambda texts: [[1., 0.] for _ in texts])
    old = mem.remember("s", {"kind": "preference", "title": "Formato", "content": first})
    source = journal(mem)
    entry = {"title": "Reportes", "content": second, "sources": [source], "explicit": True}
    mem.consolidate("p", None, [source], [], [entry], [])
    assert mem.search("", kind="preference") == [old]
    proposal = events()[0]["actions"][0]
    assert proposal["action"] == "merge" and proposal["state"] == "pending"
    decide(proposal, "accept")
    assert reopen_memory().search("", kind="preference")[0]["content"] == second
    applied = next(a for e in events() for a in e["actions"] if a["action"] == "merged")
    assert any(e.get("by_user") and applied in e["actions"] for e in events())
    decide(applied, "undo")
    assert mem.search("", kind="preference")[0]["content"] == first


def test_two_existing_memories_offer_merge_without_new_journals(mem):
    for title, text in (("Pedidos", "Recibe los pedidos de almacén en Lima"),
                        ("Destino", "Recibe pedidos de almacén en Lima los lunes")):
        mem.remember("s", {"kind": "fact", "title": title, "content": text})
    mem.consolidate("p", None, [], [], [], [])
    assert len(mem.search("")) == 2
    proposal = events()[0]["actions"][0]
    assert proposal["action"] == "merge"
    decide(proposal, "accept")
    assert len(mem.search("")) == 1
    decide(next(a for e in events() for a in e["actions"] if a["action"] == "merged"), "undo")
    assert len(mem.search("")) == 2


def test_quota_proposes_only_a_quarter_and_releases_space(mem, monkeypatch, reopen_memory):
    monkeypatch.setattr(memory, "MAX_ITEMS", 8)
    monkeypatch.setattr(memory, "AUTO_HEADROOM", 2)
    sources = [mem.remember("s", {"kind": "journal", "title": str(i), "content": "Visita"})["id"]
               for i in range(6)]
    mem.update(sources[0], {"action": "confirm"})
    mem.consolidate("p", None, sources, [], [], [])
    proposals = [a for a in events()[0]["actions"] if a["action"] == "archive"]
    assert len(proposals) == 1 and proposals[0]["title"] != "0"
    decide(proposals[0], "accept")
    assert mem.promote("s", [{"kind": "fact", "message_id": "m", "title": "Color", "content": "Azul"}])["promoted"] == 1
    assert len(reopen_memory().search("", kind="journal")) == 5
    decide(next(a for e in events() for a in e["actions"] if a["action"] == "archived"), "undo")
    assert len(mem.search("", kind="journal")) == 6


def test_full_memory_can_save_after_consolidation(mem, monkeypatch):
    monkeypatch.setattr(memory, "MAX_ITEMS", 4)
    monkeypatch.setattr(memory, "AUTO_HEADROOM", 1)
    source = journal(mem)
    for title in ("Azul", "Texto", "Verde"):
        mem.remember("s", {"kind": "fact", "title": title, "content": title})
    mem.consolidate("p", None, [source], [], [], [])
    mem.remember("s", {"kind": "fact", "title": "Nuevo", "content": "Dato"})
    assert len(mem.search("")) == 4
    assert any(a["action"] == "archived" for e in events() for a in e["actions"])


@pytest.mark.parametrize("title", ["Sede", "Oficina nueva"])
def test_conflict_requires_decision_and_undo_restores_confirmation(mem, title, reopen_memory):
    old = mem.remember("s", {"kind": "fact", "title": "Sede", "content": "Quito"})
    mem.update(old["id"], {"action": "confirm"})
    source = journal(mem)
    entry = {"title": title, "content": "Lima", "sources": [source], "explicit": True, "supersedes": old["id"]}
    mem.consolidate("p", None, [source], [entry], [], [])
    assert [row["content"] for row in reopen_memory().search("", kind="fact")] == ["Quito"]
    conflict = events()[0]["actions"][0]
    assert conflict["action"] == "conflict" and conflict["state"] == "pending"
    assert conflict["previous"] == "Quito" and conflict["content"] == "Lima"
    decide(conflict, "accept")
    assert [row["content"] for row in mem.search("", kind="fact")] == ["Lima"]
    decide(next(a for e in events() for a in e["actions"] if a["action"] == "superseded"), "undo")
    [restored] = reopen_memory().search("", kind="fact")
    assert restored["content"] == "Quito" and restored["confidence"] == "confirmed"


def test_later_edit_prevents_undo(mem):
    from backend.core.exceptions import ValidationError

    source = journal(mem)
    entry = {"title": "Destino", "content": "Lima", "sources": [source], "explicit": True}
    mem.consolidate("p", None, [source], [entry], [], [])
    action = events()[0]["actions"][0]
    mem.update(mem.search("", kind="fact")[0]["id"], {"action": "edit", "content": "Cusco"})
    with pytest.raises(ValidationError, match="cambió"):
        decide(action, "undo")
    assert mem.search("", kind="fact")[0]["content"] == "Cusco"


def test_full_batch_promotes_fact_without_losing_the_diary(mem, monkeypatch, reopen_memory):
    monkeypatch.setattr(memory, "MAX_ITEMS", 4)
    monkeypatch.setattr(memory, "AUTO_HEADROOM", 1)
    source = journal(mem)
    for title in ("Mar", "Río", "Lago"):
        mem.remember("s", {"kind": "fact", "title": title, "content": title})
    entry = {"title": "Oficina", "content": "Lima", "sources": [source], "explicit": True}
    assert mem.consolidate("p", None, [source], [entry], [], [])["promoted"] == 1
    assert any(row["id"] == source and row["status"] == "archived" for row in reopen_memory().items())


def test_candidates_within_one_batch_are_compared(mem):
    source = journal(mem)
    entries = [{"title": title, "content": text, "sources": [source], "explicit": True}
               for title, text in (("Oficina", "La oficina principal está en Lima"),
                                   ("Sede", "La oficina principal está en Lima norte"))]
    mem.consolidate("p", None, [source], entries, [], [])
    assert len(mem.search("", kind="fact")) == 1
    assert any(a["action"] == "merge" for a in events()[0]["actions"])


def test_rejected_conflict_keeps_the_confirmed_value(mem, reopen_memory):
    old = mem.remember("s", {"kind": "fact", "title": "Sede", "content": "Quito"})
    mem.update(old["id"], {"action": "confirm"})
    source = journal(mem)
    entry = {"title": "Ubicación", "content": "Lima", "sources": [source], "explicit": True, "supersedes": old["id"]}
    mem.consolidate("p", None, [source], [entry], [], [])
    decide(events()[0]["actions"][0], "dismiss")
    assert [row["content"] for row in reopen_memory().search("", kind="fact")] == ["Quito"]
    assert events()[0]["actions"][0]["state"] == "dismissed"


def test_undo_replacement_restores_both_sides_and_ignores_later_reads(mem, reopen_memory):
    old = mem.remember("s", {"kind": "fact", "title": "Sede", "content": "Quito"})
    source = journal(mem)
    entry = {"title": "Nueva sede", "content": "Lima", "sources": [source], "explicit": True, "supersedes": old["id"]}
    mem.consolidate("p", None, [source], [entry], [], [])
    action = events()[0]["actions"][0]
    assert action["action"] == "superseded"
    assert mem.context("s", "Lima", {}, profile_id="p")["items"]
    decide(action, "undo")
    [restored] = reopen_memory().search("", kind="fact")
    assert restored["id"] == old["id"] and not restored.get("superseded_by")


def test_removing_a_memory_also_hides_its_audit_text(mem):
    source = journal(mem)
    entry = {"title": "Destino", "content": "Lima", "sources": [source], "explicit": True}
    mem.consolidate("p", None, [source], [entry], [], [])
    mem.delete(source)
    assert not events()[0]["actions"][0]["evidence"]
    mem.delete(mem.search("", kind="fact")[0]["id"])
    assert "Lima" not in str(events()) and "Destino" not in str(events())


def test_edited_journal_cannot_authorize_old_merge(mem):
    from backend.core.exceptions import ValidationError

    mem.remember("s", {"kind": "fact", "title": "Ubicación", "content": "Oficina principal Lima"})
    source = journal(mem)
    entry = {"title": "Sede", "content": "Oficina principal Lima norte", "sources": [source], "explicit": True}
    mem.consolidate("p", None, [source], [entry], [], [])
    proposal = events()[0]["actions"][0]
    mem.update(source, {"action": "edit", "content": "La oficina ya no está en Lima"})
    with pytest.raises(ValidationError):
        decide(proposal, "accept")
    assert mem.search("", kind="fact")[0]["content"] == "Oficina principal Lima"


def test_archived_entries_are_not_overwritten_by_later_writes(mem):
    source = journal(mem)
    entry = {"title": "Destino", "content": "Lima", "sources": [source], "explicit": True}
    mem.consolidate("p", None, [source], [entry], [], [])
    decide(events()[0]["actions"][0], "undo")
    mem.remember("s", {"kind": "fact", "title": "Destino", "content": "Quito"})
    assert [i["content"] for i in mem.search("", kind="fact")] == ["Quito"]


def test_ignored_archive_is_not_applied_when_memory_fills(mem, monkeypatch):
    monkeypatch.setattr(memory, "MAX_ITEMS", 5)
    monkeypatch.setattr(memory, "AUTO_HEADROOM", 1)
    sources = [mem.remember("s", {"kind": "journal", "title": str(i), "content": "Visita"})["id"]
               for i in range(4)]
    mem.consolidate("p", None, sources, [], [], [])
    proposal = next(a for a in events()[0]["actions"] if a["action"] == "archive")
    decide(proposal, "dismiss")
    mem.remember("s", {"kind": "fact", "title": "Sede", "content": "Lima"})
    mem.consolidate("p", None, [], [], [], [])
    assert proposal["title"] in {i["title"] for i in mem.search("", kind="journal")}


def test_audit_distinguishes_marked_journals_from_space_released(mem):
    source = journal(mem)
    mem.consolidate("p", None, [source], [], [], [])
    event = events()[0]
    assert event["counts"]["archived"] == 0
    [mark] = event["actions"]
    assert mark["action"] == "consolidated"
    decide(mark, "undo")
    assert not mem.dream_input("p", 7)["journals"][0]["archived"]


def test_exact_match_wins_over_a_similar_memory(mem):
    mem.remember("s", {"kind": "fact", "title": "Vía", "content": "Oficina principal Lima norte"})
    mem.remember("s", {"kind": "fact", "title": "Oficina", "content": "Oficina principal Lima"})
    source = journal(mem)
    entry = {"title": "Sede", "content": "Oficina principal Lima norte", "sources": [source], "explicit": True}
    mem.consolidate("p", None, [source], [entry], [], [])
    assert events()[0]["actions"][0]["action"] == "deduplicated"
