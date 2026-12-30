from pathlib import Path

import pytest

from backend.core.agent import agent, skills


@pytest.fixture()
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SKILLS_HOME", str(tmp_path / "configured-skills"))
    monkeypatch.setenv("SKILLS_EXTERNAL_HOMES", str(tmp_path / "external-skills"))
    return agent.AgentStore(tmp_path / "agent")


def install(folder: Path, name: str = "pdf-review", description: str = "Revisa documentos PDF", body: str = "Revisa cada página.") -> Path:
    target = folder / name / "SKILL.md"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("---\nname: " + name + "\ndescription: " + description + "\n---\n" + body, encoding="utf-8")
    return target


def approve(store, target: Path) -> None:
    skills.approve_path(target, store.base_dir / "skills")


def test_catalog_skips_unreviewed_trees_but_detail_reads_them_once(store, monkeypatch):
    library = store.base_dir / "skills"
    target = install(library)
    support = target.parent / "reference.md"
    support.write_text("Referencia inicial", encoding="utf-8")
    snapshot = skills._snapshot_tree
    visits = []

    def track(root, main_text=None):
        visits.append(root)
        return snapshot(root, main_text)

    monkeypatch.setattr(skills, "_snapshot_tree", track)
    entry = skills.library_catalog(library)["skills"][0]
    assert entry["review_status"] == "pending"
    assert visits == []
    detail = skills.review_detail(entry["review_id"], {}, library)
    assert {row["path"] for row in detail["files"]} == {"SKILL.md", "reference.md"}
    assert visits == [target.parent]
    approve(store, target)
    visits.clear()
    assert skills.library_catalog(library)["skills"][0]["review_status"] == "approved"
    assert visits == [target.parent]

    support.write_text("Referencia editada", encoding="utf-8")
    assert skills.library_catalog(library)["skills"][0]["review_status"] == "pending"
    approve(store, target)
    assert skills.library_catalog(library)["skills"][0]["review_status"] == "approved"


def test_management_reads_each_valid_manifest_once_per_request(store, monkeypatch, tmp_path):
    library = store.base_dir / "skills"
    local = install(library)
    external = install(tmp_path / "external-skills", name="external")
    read = skills._read
    reads = []

    def track(path, *args):
        reads.append(path)
        return read(path, *args)

    monkeypatch.setattr(skills, "_read", track)
    for _ in range(2):
        reads.clear()
        catalog = skills.management_catalog(library, {})
        assert {item["name"] for item in catalog["skills"]} == {"pdf-review", "external"}
        assert sorted(reads) == sorted([local, external])


def test_library_catalog_reuses_yaml_and_reads_edited_manifest(store, monkeypatch):
    library = store.base_dir / "skills"
    target = install(library, description="Descripción inicial de la auditoría")
    approve(store, target)
    original_load = skills.yaml.safe_load
    parsed = []

    def track_parse(header):
        parsed.append(header)
        return original_load(header)

    monkeypatch.setattr(skills.yaml, "safe_load", track_parse)
    first = skills.library_catalog(library)
    assert first["skills"][0]["description"] == "Descripción inicial de la auditoría"
    assert skills.library_catalog(library) == first
    assert len(parsed) == 1

    target.write_text(
        "---\nname: pdf-review\ndescription: Descripción editada\n---\nNuevo cuerpo",
        encoding="utf-8",
    )
    edited = skills.library_catalog(library)
    assert edited["skills"][0]["description"] == "Descripción editada"
    assert edited["skills"][0]["id"] == first["skills"][0]["id"]
    assert edited["skills"][0]["review_status"] == "pending"
    with pytest.raises(ValueError, match="pendiente de revisión"):
        skills.run("skills_read", {"skill_id": edited["skills"][0]["id"]}, {}, store.drafts_dir("skills-session"), library)
    assert len(parsed) == 2
    target.unlink()
    assert skills.library_catalog(library)["skills"] == []


def test_skill_review_counts_content_that_looks_like_diff_headers(store):
    library = store.base_dir / "skills"
    target = install(library, body="--antes")
    approve(store, target)
    skill_id = skills.library_catalog(library)["skills"][0]["id"]
    install(library, body="++despues")

    review = skills.review_detail(skill_id, {}, library)
    assert review["pending"] is True
    [change] = review["files"]
    assert "---antes\n+++despues" in change["preview"]
    assert change["added_lines"] == change["removed_lines"] == 1


def test_edited_skill_folder_requires_diff_review_and_exact_hash_approval(store):
    library = store.base_dir / "skills"
    target = install(library, body="Cuerpo inicial")
    approve(store, target)
    skill_id = skills.library_catalog(library)["skills"][0]["id"]
    target.write_text(target.read_text(encoding="utf-8") + "\nInstrucción nueva\n", encoding="utf-8")
    (target.parent / "references").mkdir()
    (target.parent / "references/check.txt").write_text("Referencia nueva", encoding="utf-8")

    listed = skills.run("skills_list", {}, {}, store.drafts_dir("skills-session"), library)["skills"][0]
    assert listed["review_status"] == "pending"
    with pytest.raises(ValueError, match="pendiente de revisión"):
        skills.run("skills_read", {"skill_id": skill_id}, {}, store.drafts_dir("skills-session"), library)

    review = skills.review_detail(skill_id, {}, library)
    assert review["pending"] is True
    rows = {row["path"]: row for row in review["files"]}
    assert rows["SKILL.md"]["status"] == "modified" and "Instrucción nueva" in rows["SKILL.md"]["preview"]
    assert rows["references/check.txt"]["status"] == "added"
    with pytest.raises(ValueError, match="cambió durante la revisión"):
        skills.approve(skill_id, "0" * 64, {}, library)

    result = skills.approve(skill_id, review["hash"], {}, library)
    assert result["approved"] is True and result["skill"]["review_status"] == "approved"
    page = skills.run("skills_read", {"skill_id": skill_id}, {}, store.drafts_dir("skills-session"), library)
    assert "Instrucción nueva" in page["content"]




def test_binary_support_change_and_shadowed_skill_are_reviewable(store, tmp_path, monkeypatch):
    library = store.base_dir / "skills"
    target = install(library)
    binary = target.parent / "reference.bin"
    binary.write_bytes(b"abc")
    approve(store, target)
    binary.write_bytes(b"abd")
    assert skills.library_catalog(library)["skills"][0]["review_status"] == "pending"

    home = tmp_path / "configured-skills"
    monkeypatch.setenv("SKILLS_HOME", str(home))
    shared = install(home / "_shared", name="review")
    own = install(home / "reader", name="review")
    catalog = skills.management_catalog(library, {})
    locations = {entry["location"] for entry in catalog["skills"] if entry["name"] == "review"}
    assert locations == {str(shared), str(own)}
    assert {entry["location"]: entry["provenance"] for entry in catalog["skills"] if entry["name"] == "review"} == {
        str(shared): "shared", str(own): "profile",
    }


def test_skill_review_handlers_list_diff_and_approve(store, monkeypatch):
    from backend.handlers import agent_internal

    library = store.base_dir / "skills"
    target = install(library)
    approve(store, target)
    target.write_text(target.read_text(encoding="utf-8") + "\nExterno\n", encoding="utf-8")
    monkeypatch.setattr(agent_internal, "_store", lambda: store)

    listed = agent_internal.HANDLERS["agent_skills_list"]({"include_reviewable": True})["skills"]
    assert listed[0]["review_status"] == "pending"
    review = agent_internal.HANDLERS["agent_skill_review"]({"skill_id": listed[0]["review_id"]})["review"]
    assert "Externo" in review["files"][0]["preview"]
    result = agent_internal.HANDLERS["agent_skill_approve"]({"skill_id": listed[0]["review_id"], "hash": review["hash"]})
    assert result["approved"] is True and result["skill"]["review_status"] == "approved"


def test_import_preview_and_versioned_edit(store, monkeypatch):
    from backend.core.exceptions import ValidationError
    from backend.handlers import agent_internal

    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    call = agent_internal.HANDLERS
    library = store.base_dir / "skills"
    install(library, body="Abre Cursor y solicita permisos de administrador.")
    skill = call["agent_skills_list"]({"include_reviewable": True})["skills"][0]
    assert skill["provenance"] == "library"
    request = {"skill_id": skill["id"]}
    preview = call["agent_skill_review"](request)["review"]
    assert "Cursor" in preview["body"]
    assert "body" not in call["agent_skill_review"]({**request, "portable": True})["review"]
    assert len(preview["warnings"]) == 2
    call["agent_skill_approve"]({**request, "hash": preview["hash"]})
    edit = {"name": skill["name"], "description": skill["description"], "body": "Lee el archivo.",
            "expected_revision_id": preview["hash"]}
    current = call["agent_skill_create"](edit)["skill"]
    assert current["id"] == skill["id"]
    with pytest.raises(ValidationError, match="cambió") as conflict:
        call["agent_skill_create"]({**edit, "body": "Otra edición"})
    assert conflict.value.details == {"status": 409, "reason": "revision_conflict"}
    assert not call["agent_skill_review"](request)["review"]["warnings"]


def test_legacy_versions_and_corrupt_archive(store):
    import json

    from backend.core.agent import skill_edits, skill_versions

    library = store.base_dir / "skills"
    skill = skills.create(library, "resumen", "Resume", "Revisa.")
    skill_id = skill["id"]
    record = skills._read_review(library, skill_id)
    del record["approvals"]
    skills._write_review(library, skill_id, record)
    params = {"name": "resumen", "description": "Resume", "content": "Lee.", "expected_revision_id": record["hash"]}
    skill_edits.save(library, params)
    current = skills._read_review(library, skill_id)
    old, new = skill_versions.history(library, skill_id, current, True)
    assert new["number"] == 2 and old["body"] == "Revisa.\n"
    path = skill_versions._copy_path(library, skill_id, old["hash"])
    record["files"]["SKILL.md"] = "Alterado"
    path.write_text(json.dumps(record), encoding="utf-8")
    with pytest.raises(ValueError, match="archivadas"):
        skill_versions.history(library, skill_id, current, True)
    record["version"] = 2
    path.write_text(json.dumps(record), encoding="utf-8")
    with pytest.raises(ValueError, match="inválido"):
        skill_versions.history(library, skill_id, current, True)


def test_starters_select_by_intent_and_respect_disable_across_restart(store, monkeypatch):
    from backend.handlers import agent_internal

    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    call = agent_internal.HANDLERS
    library = store.base_dir / "skills"

    def search(query):
        return skills.run("skills_list", {"query": query}, {}, store.base_dir, library)["skills"]

    assert not search("buenas tardes")
    assert not search("a")
    assert not search("   ")
    assert not skills.run("skills_list", {"query": "revisa este texto"}, {}, store.base_dir, library, skill_ids=[])["skills"]
    assert [s["name"] for s in search("revisa este texto")] == ["revisar-textos"]
    assert [s["name"] for s in search("redacta un texto")] == ["redactar-textos"]
    choices = call["agent_skills_list"]({"include_starters": True, "include_reviewable": True})["skills"]
    assert len(choices) == 6 and all("content" not in s for s in choices)
    request = {"skill_id": search("revisa este texto")[0]["id"]}
    preview = call["agent_skill_review"](request)["review"]
    assert "## Resultado" in preview["body"]
    assert "## Resultado" in skills.run("skills_read", request, {}, store.base_dir, library)["content"]
    call["agent_skill_approve"]({**request, "hash": preview["hash"], "enabled": False})
    monkeypatch.setattr(agent_internal, "_store", lambda: agent.AgentStore(store.base_dir))
    assert not search("revisa este texto")
    assert len(call["agent_skills_list"]({"include_starters": True})["skills"]) == 5
    with pytest.raises(ValueError, match="desactivada"):
        skills.run("skills_read", request, {}, store.base_dir, library)
    with pytest.raises(ValueError, match="desactivada"):
        skills.resolve(request["skill_id"], {}, store.base_dir, library)
    call["agent_skill_approve"]({**request, "hash": preview["hash"], "enabled": True})
    assert search("revisa este texto")
