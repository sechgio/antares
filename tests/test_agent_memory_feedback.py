import pytest

from backend.core.agent import memory
from backend.core.agent.memory_feedback import delivery_change
from tests.test_agent_memory import VERSIONS, _learn, _receipt
from tests.test_agent_memory import store as store
from tests.test_agent_memory_search import reopen_memory as reopen_memory


def observe(mem, text, session="a", message=1, scope="durable", **extra):
    mem.context(session, text, {}, feedback={"message_id": message, "text": text, "scope": scope, **extra})
    return mem.feedback(session)["cards"]


def test_temporary_and_explicit_consent(reopen_memory):
    mem = reopen_memory()
    assert not observe(mem, "No, solo hoy usa PDF")
    assert not mem.items()
    [proposal] = observe(mem, "Siempre usa PDF", message=2)
    assert proposal["status"] == "proposal"
    assert "PDF" not in mem.context("b", "Informe", {})["context"]
    assert not mem.items()
    mem.feedback("a", proposal["id"], "save")
    other = reopen_memory()
    assert "Siempre usa PDF" in other.context("b", "Informe", {})["context"]
    other.feedback("a", proposal["id"], "undo")
    assert "PDF" not in other.context("b", "Informe", {})["context"]


@pytest.mark.parametrize("action", ["save", "reject"])
def test_committed_decision_survives_feedback_write_failure(reopen_memory, monkeypatch, caplog, action):
    from backend.core.agent import memory_feedback

    mem = reopen_memory()
    [proposal] = observe(mem, "Siempre usa PDF")
    key = proposal["id"]

    def fail(*args):
        raise OSError("Disco lleno")

    with monkeypatch.context() as patch:
        patch.setattr(memory_feedback, "atomic_write_text", fail)
        result = mem.feedback("a", key, action)
    assert "propuesta" in caplog.text
    expected = ["saved"] if action == "save" else []
    assert [c["status"] for c in result["cards"]] == expected
    other = reopen_memory()
    assert [c["status"] for c in other.feedback("a")["cards"]] == expected
    [recovered] = memory_feedback._load(other)
    assert "content" not in recovered and "title" not in recovered
    with pytest.raises(ValueError):
        other.feedback("b", key, action)
    revision = other.current_revision()
    retried = other.feedback("a", key, action)
    assert [c["status"] for c in retried["cards"]] == expected
    assert other.current_revision() == revision
    if action == "save":
        assert retried["retire_message"] == proposal["message_id"]
        assert [item["version"] for item in other.items()] == [1]
        assert not other.feedback("a", key, "undo")["cards"]
    else:
        assert not observe(other, "Siempre usa PDF", session="b")
    reopened = reopen_memory()
    assert not reopened.items()
    assert not reopened.feedback("a")["cards"]


def test_undo_after_interrupted_retirement_does_not_reopen_proposal(reopen_memory):
    from backend.core.agent import memory_feedback

    mem = reopen_memory()
    [proposal] = observe(mem, "Siempre usa PDF")
    key = proposal["id"]
    pending = memory_feedback._load(mem)
    mem.feedback("a", key, "save")
    memory_feedback._write(mem, pending)

    other = reopen_memory()
    assert not other.feedback("a", key, "undo")["cards"]
    assert not reopen_memory().feedback("a")["cards"]


def test_interrupted_preference_update_does_not_overwrite_a_later_edit(reopen_memory, monkeypatch):
    from backend.core.agent import memory_feedback

    mem = reopen_memory()
    observe(mem, "Guarda esta preferencia: siempre usa PDF")
    [proposal] = observe(mem, "Siempre usa Excel", session="b")

    def fail(*args):
        raise OSError("Disco lleno")

    with monkeypatch.context() as patch:
        patch.setattr(memory_feedback, "atomic_write_text", fail)
        mem.feedback("b", proposal["id"], "save")
        with pytest.raises(OSError, match="Disco lleno"):
            mem.feedback("b", proposal["id"], "undo")
    [updated] = mem.items()
    assert updated["version"] == 2 and updated["content"] == proposal["content"]
    mem.update(updated["id"], {"action": "edit", "content": "Prefiero CSV"})
    other = reopen_memory()
    with pytest.raises(ValueError, match="cambió"):
        other.feedback("b", proposal["id"], "save")
    assert other.items()[0]["content"] == "Prefiero CSV"


def test_primary_memory_write_failure_leaves_proposal_retryable(reopen_memory, monkeypatch):
    mem = reopen_memory()
    [proposal] = observe(mem, "Siempre usa PDF")

    def fail(*args):
        raise OSError("Memoria ocupada")

    with monkeypatch.context() as patch:
        patch.setattr(memory, "atomic_write_text", fail)
        with pytest.raises(OSError, match="Memoria ocupada"):
            mem.feedback("a", proposal["id"], "save")
    assert not mem.items()
    other = reopen_memory()
    assert other.feedback("a")["cards"] == [proposal]
    assert other.feedback("a", proposal["id"], "save")["cards"][0]["status"] == "saved"


def test_correct_confirmed_preference_and_undo(reopen_memory):
    mem = reopen_memory()
    original = mem.remember("a", {"kind": "preference", "title": "Fechas", "content": "Fecha en formato largo"})
    mem.update(original["id"], {"action": "confirm"})
    [proposal] = observe(mem, "Guarda esta preferencia: antepón siempre el día de la semana a la fecha")
    assert mem.items()[0]["version"] == 1
    mem.feedback("a", proposal["id"], "save")
    [updated] = mem.items()
    assert updated["version"] == 2 and updated["title"] == "Fechas"
    mem.feedback("a", proposal["id"], "undo")
    [restored] = mem.items()
    assert restored["version"] == 3 and restored["content"] == original["content"]


def test_repeated_across_sessions_rejection_and_stale_card(reopen_memory):
    mem = reopen_memory()
    text = "No, usa azul en vez de rojo"
    assert not observe(mem, text, scope="work")
    assert not observe(mem, text, message=2, scope="work")
    [proposal] = observe(mem, text, session="b", scope="work")
    with pytest.raises(ValueError):
        mem.feedback("a", proposal["id"], "save")
    mem.feedback("b", proposal["id"], "reject")
    assert not observe(reopen_memory(), text, session="c", scope="work")
    assert not mem.items()


def test_review_only_repeated_correction_for_same_skill(reopen_memory):
    mem = reopen_memory()
    def correct(n, text, skill="cierre"):
        return observe(mem, text, message=n, scope="work", skill=skill)

    assert not correct(1, "No uses rojo")
    assert not correct(2, "No uses verde")
    assert not correct(3, "No uses rojo", "otra")
    [review] = correct(4, "No uses rojo.")
    assert review["status"] == "review" and "cierre" in review["title"]
    assert not mem.items()


def test_review_of_applied_procedure_is_advisory(store):
    _receipt(store, "s1", "c1", "document_generate", "succeeded")
    _receipt(store, "s1", "c2", "artifact_print", "submitted")
    learned = _learn(store)
    mem = memory.memory_for(store)
    mem.context("a", "informe mensual", VERSIONS)
    mem.lookup("mensual", "a", None, None, "procedure")
    for n in (1, 2):
        mem.context("a", "No omitas los totales", VERSIONS,
                    feedback={"scope": "work", "text": "No omitas los totales", "message_id": n})
    [card] = mem.feedback("a")["cards"]
    assert card["status"] == "review" and learned["title"] in card["title"]
    assert mem.items()[0]["version"] == 1
    assert not mem.feedback("a", card["id"], "once")["cards"]


def test_format_uses_only_the_delivery_from_the_previous_turn():
    file = {"id": "file", "created_at": 2, "files": [{"path": "informe.xlsx"}]}
    request = {"since": 1, "at": 3, "target": "PDF"}
    assert delivery_change([file], request) == {"delivery": "file"}
    assert not delivery_change([file], {**request, "since": 3})
    assert not delivery_change([file], {**request, "target": "XLSX"})


def test_explicit_save_then_stale_proposal(reopen_memory):
    mem = reopen_memory()
    [saved] = observe(mem, "Guarda en memoria que siempre quiero PDF")
    assert saved["status"] == "saved"
    [item] = mem.items()
    [proposal] = observe(mem, "Siempre usa Excel", session="b")
    mem.update(item["id"], {"action": "edit", "content": "Prefiero CSV"})
    with pytest.raises(ValueError, match="cambió"):
        mem.feedback("b", proposal["id"], "save")
    with pytest.raises(ValueError, match="cambió"):
        mem.feedback("a", saved["id"], "undo")
    assert mem.items()[0]["content"] == "Prefiero CSV"


def test_direct_request_to_save_the_previous_proposal(reopen_memory):
    mem = reopen_memory()
    [proposal] = observe(mem, "Siempre incluye la fecha")
    [saved] = observe(mem, "Guarda esta regla en memoria", message=2)
    assert saved["status"] == "saved" and saved["content"] == proposal["content"]
    assert mem.items()[0]["confidence"] == "confirmed"


def test_replaying_a_save_does_not_accept_a_newer_proposal(reopen_memory):
    mem = reopen_memory()
    observe(mem, "Siempre incluye la fecha")
    observe(mem, "Guarda esta regla en memoria", message=2)
    observe(mem, "Usa siempre español", message=3)
    observe(mem, "Guarda esta regla en memoria", message=2)
    assert len(mem.items()) == 1


def test_user_rejecting_a_specific_change_does_not_disable_the_current_preference(reopen_memory):
    mem = reopen_memory()
    observe(mem, "Guarda esta preferencia: siempre usa PDF")
    [proposal] = observe(mem, "Siempre usa CSV", session="b")
    mem.feedback("b", proposal["id"], "reject")
    assert "siempre usa PDF" in mem.context("c", "Informe", {})["context"]
    assert not observe(mem, "Siempre usa CSV", session="c")


def test_incognito_disabled_and_secrets_never_create_proposals(reopen_memory):
    mem = reopen_memory()
    text = "Siempre usa PDF"
    signal = {"message_id": 1, "scope": "durable", "text": text}
    mem.context("a", text, {}, incognito=True, feedback=signal)
    mem.context("a", text, {}, incognito=False)
    assert not mem.feedback("a")["cards"]
    mem.context("b", text, {}, profile_id="p", memory_scope="none", feedback=signal)
    mem.context("b", text, {}, profile_id="p", memory_scope="own")
    assert not mem.feedback("b", profile_id="p")["cards"]
    assert not observe(mem, "Siempre usa la clave: solo-de-prueba")
    assert not mem.items()


def test_never_suggest_again_also_retires_other_open_cards(reopen_memory):
    mem = reopen_memory()
    text = "Siempre responde en español"
    [card] = observe(mem, text)
    observe(mem, text, session="b")
    mem.feedback("a", card["id"], "reject")
    assert not mem.feedback("b")["cards"]


def test_once_does_not_store_and_a_later_request_can_confirm(reopen_memory):
    mem = reopen_memory()
    [card] = observe(mem, "En adelante, responde en español")
    assert not mem.feedback("a", card["id"], "once")["cards"]
    assert not mem.items()
    [next_card] = observe(mem, "En adelante, responde en español", session="b")
    assert next_card["status"] == "proposal"


def test_format_needs_three_distinct_deliveries_and_confirmation(reopen_memory):
    mem = reopen_memory()
    def change(n, artifact):
        return observe(mem, "Mejor en PDF", message=n, scope="format", delivery=artifact, target="PDF")

    assert not change(1, "x")
    assert not change(2, "x")
    assert not change(3, "y")
    [card] = change(4, "z")
    [item] = mem.items()
    assert item["confidence"] == "inferred"
    assert item["expires_at"] - item["created_at"] == memory.INFERRED_DAYS * 86400000
    assert "PDF" not in mem.context("b", "PDF", {})["context"]
    assert not mem.search("PDF", session_id="b")
    mem.feedback("a", card["id"], "save")
    assert "PDF" in mem.context("b", "Informe", {})["context"]
