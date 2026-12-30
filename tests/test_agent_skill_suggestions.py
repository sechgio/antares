import pytest

from backend.core.agent import skill_suggestions as drafts
from backend.core.agent import skills

TEXT = """---
name: cierre-mensual
description: Conciliar el padrón mensual.
---
## Cuándo usarla
En el cierre de mes.
## Entradas que necesita
Padrón y movimientos.
## Pasos
Comparar los importes.
## Reglas y restricciones
Conservar el original.
## Cómo verificar el resultado
Comparar el número de filas.
## Errores conocidos y correcciones
Si faltan filas, pedir el detalle.
## Origen
Procedimiento de conciliación, tres sesiones.
"""


def test_valid_draft():
    assert drafts.validate(TEXT)["name"] == "cierre-mensual"


def test_restore_first_approval_keeps_evidence_and_creates_a_new_version(tmp_path):
    from backend.core.agent import skill_edits

    library = tmp_path / "skills"
    trace = {**evidence(), "runs": ["chat:s1:2", "chat:s1:4"]}
    first = drafts.propose(library, trace, TEXT)
    skill = drafts.decide(library, first["key"], first["hash"], "approve")["skill"]
    skill_id = skill["id"]
    signals = {**trace, "corrections": ["c1", "c2"]}
    with pytest.raises(ValueError, match="Errores conocidos"):
        drafts.propose(library, signals, TEXT.replace("los importes", "las filas"))
    second = drafts.propose(library, signals, TEXT.replace("pedir el detalle", "indicar la fecha"))
    drafts.decide(library, second["key"], second["hash"], "approve")

    def versions():
        return skills.review_detail(skill_id, {}, library)["versions"]

    old, new = versions()
    assert old["origin"] == "repetition" and old["approved_at"] > 0
    assert new["origin"] == "corrections" and new["evidence_ids"][-2:] == ["c1", "c2"]
    restore = {"name": skill["name"], "description": old["description"], "content": old["body"],
               "expected_revision_id": new["hash"]}
    skill_edits.save(library, restore)
    assert (library / skill["name"] / "SKILL.md").read_bytes() == TEXT.encode()
    rows = versions()
    assert [row["number"] for row in rows] == [1, 2, 3]
    assert rows[2]["hash"] == old["hash"] and rows[2]["restored_from"] == 1
    assert rows[2]["evidence_ids"] == old["evidence_ids"] == drafts.links(library, "p")[0]["evidence_ids"]
    assert rows[2]["origin"] == "user" and "indicar la fecha" in rows[1]["body"]
    page = skills.run("skills_read", {"skill_id": skill_id}, {}, tmp_path, library)
    assert page["approval_number"] == 3 and page["revision_id"] == old["hash"]
    assert "versions" not in skills.review_detail(skill_id, {}, library, portable=True)
    with pytest.raises(skill_edits.RevisionConflict):
        skill_edits.save(library, restore)


def test_revision_of_a_manual_skill_is_bound_to_the_approved_version(tmp_path):
    import hashlib

    library = tmp_path / "skills"
    skill = skills.create(library, "cierre-mensual", "Revisa", "Comprueba los importes.")
    page = skills.run("skills_read", {"skill_id": skill["id"]}, {}, tmp_path, library)
    key = hashlib.sha256(f"p:{skill['id']}:1:{page['revision_id']}".encode()).hexdigest()
    trace = {**evidence(), "corrections": ["c1", "c2"], "runs": ["usage:s1:4"]}
    with pytest.raises(ValueError, match="cambió"):
        drafts.propose(library, trace, TEXT)
    draft = drafts.propose(library, {**trace, "key": key}, TEXT)
    assert draft["verified"] == 0 and "Comprueba los importes." in draft["diff"]
    assert skills.review_detail(skill["id"], {}, library)["body"] == "Comprueba los importes.\n"
    drafts.decide(library, key, draft["hash"], "approve")
    versions = skills.review_detail(skill["id"], {}, library)["versions"]
    assert [v["origin"] for v in versions] == ["user", "corrections"]
    assert versions[1]["evidence_ids"][-2:] == ["c1", "c2"]


def test_draft_and_edits_reject_credentials_before_publication(tmp_path):
    library = tmp_path / "skills"
    row = drafts.propose(library, evidence(), TEXT)
    for value in ("github_pat_" + "x" * 44, "AKIA" + "Z" * 16, "xapp-1-" + "s" * 15,
                  '{"password":"valor de prueba"}', "<REDACTED>", "1//" + "a" * 32):
        with pytest.raises(ValueError):
            drafts.decide(library, row["key"], row["hash"], "edit", TEXT + value)
        assert not skills.library_catalog(library)["skills"]
    with pytest.raises(ValueError):
        drafts.validate(TEXT.replace("Conciliar el padrón mensual.", '"\\x41KIA' + "Z" * 16 + '"'))
    assert drafts.pending(library)[0]["content"] == TEXT


@pytest.mark.parametrize("bad", [
    TEXT.replace("## Pasos", "## Otros"), TEXT + "TODO", TEXT + "[pendiente]",
    TEXT + "Leer .env.local", TEXT + "token=secreto", TEXT + "persona@example.org",
    TEXT + "DNI 12345678", pytest.param(TEXT + "á" * 33000, id="too-large"), TEXT.replace("cierre-mensual", "AA--b"),
    TEXT.replace("description:", "allowed-tools: [shell_run]\ndescription:"),
    TEXT.replace("description:", "description: " + "a" * 1024),
])
def test_reject_invalid_or_private_drafts(bad):
    with pytest.raises(ValueError):
        drafts.validate(bad)


@pytest.fixture(autouse=True)
def isolated_skills(tmp_path, monkeypatch):
    for key in ("SKILLS_HOME", "SKILLS_EXTERNAL_HOMES", "ORBS_SHARED_HOME", "AGENTS_HOME"):
        monkeypatch.setenv(key, str(tmp_path / key))


def evidence():
    return {"key": "a" * 64, "version": 1, "profile": "p", "procedure": "abc",
            "sessions": ["s1", "s2", "s3"], "runs": ["r1", "r2", "r3"], "frequency": 3,
            "last": 1000, "baseline": 500}


def test_chat_suggestion_repeats_do_not_bypass_review_or_reopen_dismissed(tmp_path):
    library = tmp_path / "skills"
    trace = {**evidence(), "runs": ["chat:s1:2", "chat:s1:4"], "sessions": ["s1"], "frequency": 2}
    row = drafts.propose(library, trace, TEXT)
    assert drafts.propose(library, trace, TEXT) == {"skipped": True}
    assert not library.exists()
    drafts.decide(library, row["key"], row["hash"], "dismiss")
    assert drafts.propose(library, trace, TEXT) == {"skipped": True}
    assert not drafts.pending(library)
    assert not library.exists()


def test_review_without_publishing_and_update(tmp_path):
    library = tmp_path / "skills"
    draft = drafts.propose(library, evidence(), TEXT)
    assert not skills.run("skills_list", {"query": "cierre-mensual"}, {}, tmp_path, library)["skills"]
    assert drafts.pending(library)[0]["content"] == TEXT
    with pytest.raises(ValueError, match="cambió"):
        drafts.decide(library, draft["key"], "b" * 64, "approve")
    result = drafts.decide(library, draft["key"], draft["hash"], "approve")
    assert result["approved"]
    skill = result["skill"]
    assert skills.resolve(skill["id"], {}, tmp_path, library)["name"] == "cierre-mensual"
    assert drafts.links(library, "p")[0]["procedure"] == "abc"
    assert not drafts.links(library, "other")
    assert drafts.links(library, "p", include_content=True)[0]["content"] == TEXT
    new = TEXT.replace("Comparar los importes", "Sumar los importes")
    update = drafts.propose(library, {**evidence(), "version": 2}, new)
    assert "+Sumar los importes" in update["diff"]
    path = library / skill["name"] / "SKILL.md"
    assert path.read_text(encoding="utf-8") == TEXT
    path.write_text(TEXT + "Otro cambio", encoding="utf-8")
    with pytest.raises(ValueError, match="cambió"):
        drafts.decide(library, draft["key"], update["hash"], "approve")
    assert not drafts.links(library, "p")
    path.write_bytes(TEXT.encode())
    edited = new.replace("Sumar", "Revisar")
    drafts.decide(library, draft["key"], update["hash"], "edit", edited)
    assert path.read_text(encoding="utf-8") == edited
    assert not drafts.pending(library)


@pytest.mark.parametrize("update", [False, True])
@pytest.mark.parametrize("failure", ["review", "suggestion"])
def test_publish_can_retry_after_storage_error(tmp_path, monkeypatch, update, failure):
    library = tmp_path / "skills"
    row = drafts.propose(library, evidence(), TEXT)
    if update:
        drafts.decide(library, row["key"], row["hash"], "approve")
        row = drafts.propose(library, {**evidence(), "version": 2}, TEXT.replace("Comparar", "Sumar"))
    target = library / row["name"] / "SKILL.md"

    def fail(*args, **kwargs):
        raise OSError("Sin espacio")

    with monkeypatch.context() as m:
        m.setattr(skills if failure == "review" else drafts, "atomic_write_json", fail)
        with pytest.raises(OSError, match="Sin espacio"):
            drafts.decide(library, row["key"], row["hash"], "approve")
    if update:
        assert target.read_bytes() == TEXT.encode()
        assert drafts.links(library, "p")[0]["version"] == 1
    else:
        assert not target.exists()
    assert drafts.pending(library) == [row]
    assert drafts.decide(library, row["key"], row["hash"], "approve")["approved"]


def test_dismissal_and_manual_creation(tmp_path):
    library = tmp_path / "skills"
    draft = drafts.propose(library, evidence(), TEXT)
    drafts.decide(library, draft["key"], draft["hash"], "dismiss")
    assert not drafts.pending(library)
    assert drafts.known(library, "p")[0]["status"] == "dismissed"
    assert skills.create(library, "cierre-mensual", "Manual")["name"] == "cierre-mensual"
    assert skills.library_catalog(library)["skills"][0]["review_status"] == "approved"


def test_verified_process_becomes_skill_in_fourth_session(tmp_path, monkeypatch, request):
    from backend.core.agent import agent, memory
    from backend.core.ipc_catalog import validate_params_schema
    from backend.handlers.agent_internal import HANDLERS
    from tests.test_agent_memory import _learn, _receipt

    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    monkeypatch.setattr(memory, "_stores", {})
    request.addfinalizer(memory.close_memory_stores)

    def context(sid, can_read=True):
        return HANDLERS["agent_internal_memory_context"]({
            "session_id": sid, "profile_id": "p", "text": "informe mensual de cortes",
            "tools": [{"name": "document_generate"}, {"name": "artifact_print"}]
                     + ([{"name": "skills_read", "available": can_read}] if can_read is not None else []),
        })

    context("s1")
    _receipt(store, "s1", "a", "document_generate", "succeeded")
    _receipt(store, "s1", "b", "artifact_print", "succeeded")
    proc = _learn(store)
    for sid in ("s1", "s2", "s3"):
        before = context(sid)
        assert proc["id"] in before["items"]
        memory.run("memory_search", {"kind": "procedure", "query": "mensual"}, store, sid, profile_id="p")
    dream = HANDLERS["agent_internal_memory_dream_input"]({"profile_id": "p", "days": 7})
    assert dream["procedures"][0]["applied"] == ["s1", "s2", "s3"]
    payload = {"evidence": {**evidence(), "procedure": proc["id"], "version": proc["version"]}, "content": TEXT}
    assert validate_params_schema("agent_internal_skill_suggest", payload) is None
    HANDLERS["agent_internal_skill_suggest"](payload)
    row = HANDLERS["agent_skills_list"]({"include_reviewable": True})["suggestions"][0]
    decision = {"key": row["key"], "hash": row["hash"], "action": "approve"}
    assert validate_params_schema("agent_skill_decide", decision) is None
    approved = HANDLERS["agent_skill_decide"](decision)
    memory.close_memory_stores()
    result = context("s4")
    assert result["withdrawn"] == before["withdrawn"]
    assert proc["id"] not in result["items"]
    assert result["skill_links"][0]["id"] == approved["skill"]["id"]
    reviewed = HANDLERS["agent_skill_review"]({"skill_id": approved["skill"]["id"]})["review"]
    for skill in (approved["skill"], result["skill_links"][0], reviewed["skill"]):
        assert skill["layer"] == skill["source_layer"] == "procedural"
        assert skill["evidence_ids"] == [proc["id"], *evidence()["runs"]]
    restricted = context("s5", can_read=False)
    assert proc["id"] in restricted["items"]
    assert not restricted.get("skill_links")
    assert proc["id"] in context("s6", can_read=None)["items"]
    reading = skills.run("skills_read", {"skill_id": approved["skill"]["id"]}, {}, tmp_path,
                         store.base_dir / "skills", agent_id="p")
    assert "Comparar los importes" in reading["content"]
    assert HANDLERS["agent_memory_explain"]({"id": proc["id"]})["item"]["kind"] == "procedure"


def test_origin_allows_dates_but_not_private_values_or_forged_metadata(tmp_path):
    library = tmp_path / "skills"
    assert drafts.validate(TEXT + "Sesión S1, 2026-12-28.")["name"] == "cierre-mensual"
    for patch in ({"runs": ["token=privado"]}, {"profile": "../otro"}, {"raw": "historial privado"}):
        with pytest.raises(ValueError):
            drafts.propose(library, {**evidence(), **patch}, TEXT)
    with pytest.raises(ValueError):
        drafts.propose(library, evidence(), TEXT + "Teléfono +51 987 654 321")


def test_future_format_never_replaced(tmp_path):
    import json

    library = tmp_path / "skills"
    file = tmp_path / "skill-reviews" / "suggestions.json"
    file.parent.mkdir()
    file.write_text(json.dumps({"version": 2, "items": {"new": 1}}))
    with pytest.raises(ValueError, match="incompatible"):
        drafts.propose(library, evidence(), TEXT)
    assert json.loads(file.read_text())["items"] == {"new": 1}


def test_recommended_result_preserves_legacy_and_learning_link(tmp_path):
    library = tmp_path / "skills"
    row = drafts.propose(library, evidence(), TEXT + "## Resultado\nSecciones: Total | Fuentes\n")
    skill = drafts.decide(library, row["key"], row["hash"], "approve")["skill"]
    page = skills.run("skills_read", {"skill_id": skill["id"]}, {}, tmp_path, library)
    body = page["content"].split("---\n", 2)[2].replace("Total |", "Saldo |")
    skills.run("skill_create", {"name": skill["name"], "description": skill["description"],
                               "expected_revision_id": page["revision_id"], "content": body}, {}, tmp_path, library)
    assert "Saldo |" in drafts.links(library, "p", include_content=True)[0]["content"]
    assert drafts.validate(TEXT)["name"] == skill["name"]
