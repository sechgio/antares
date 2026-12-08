import json
import os
from pathlib import Path

import pytest

from backend.core.agent import agent, agent_chat, agent_tools, computer_files, resource_grants, skills


@pytest.fixture()
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SKILLS_HOME", str(tmp_path / "configured-skills"))
    monkeypatch.setenv("SKILLS_EXTERNAL_HOMES", str(tmp_path / "external-skills"))
    monkeypatch.delenv("ORBS_SHARED_HOME", raising=False)
    store = agent.AgentStore(tmp_path / "agent")
    monkeypatch.setenv("ANTARES_TEST_REVIEW_LIBRARY", str(store.base_dir / "skills"))
    return store


def install(folder: Path, name: str = "pdf-review", description: str = "Revisa documentos PDF", body: str = "Revisa cada página.") -> Path:
    target = folder / name / "SKILL.md"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(f"---\nname: {name}\ndescription: {description}\n---\n{body}", encoding="utf-8")
    review_library = os.environ.get("ANTARES_TEST_REVIEW_LIBRARY")
    if review_library:
        skills.approve_path(target, Path(review_library))
    return target


def approve(store, target: Path) -> None:
    skills.approve_path(target, store.base_dir / "skills")


def run(store, tool, session_id="skills-session", **params):
    return agent_tools.run(tool, params, store, session_id)


def test_catalog_discovers_metadata_without_loading_instructions(store):
    install(store.base_dir / "skills", body="INSTRUCCION_PRIVADA")
    result = run(store, "skills_list")
    assert result["skills"][0]["name"] == "pdf-review"
    assert result["skills"][0]["description"] == "Revisa documentos PDF"
    assert "INSTRUCCION_PRIVADA" not in json.dumps(result)
    assert "skills_list" in agent_chat.readonly_methods() and "skills_read" in agent_chat.readonly_methods()


@pytest.mark.parametrize("relative", ["SKILL.md", "references/check.txt"])
def test_read_opens_only_selected_skill_and_requested_file(store, monkeypatch, relative):
    target = install(store.base_dir / "skills", body="Página elegida.\n" * 800)
    (target.parent / "references").mkdir()
    support = target.parent / "references/check.txt"
    support.write_text("Referencia elegida.\n" * 800, encoding="utf-8")
    approve(store, target)
    for index in range(32):
        install(store.base_dir / "skills", name=f"other-{index}", body="No leer esta instrucción")
    skill_id = run(store, "skills_list", query="pdf-review")["skills"][0]["id"]
    opened = []
    original_open = Path.open

    def track_open(path, *args, **kwargs):
        opened.append(path)
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", track_open)
    for offset in (0, 4000):
        opened.clear()
        page = run(store, "skills_read", skill_id=skill_id, file_path=relative, offset=offset)
        assert page["offset"] == offset and page["content"]
        assert target in opened
        assert not any(part.startswith("other-") for path in opened for part in path.parts)


def test_attached_folder_takes_priority_over_full_library(store, tmp_path):
    for index in range(256):
        install(store.base_dir / "skills", name=f"library-{index:03}")
    folder = tmp_path / "selected-project"
    install(folder / ".agents/skills", name="target-review")
    approve(store, folder / ".agents/skills/target-review/SKILL.md")
    store.add_grants("skills-session", [resource_grants.folder_record(str(folder), "request")])
    result = run(store, "skills_list", query="target-review")
    assert result["total"] == 1 and result["truncated"] is True
    assert result["skills"][0]["name"] == "target-review"
    assert run(store, "skills_read", skill_id=result["skills"][0]["id"])["name"] == "target-review"


def test_read_returns_instructions_and_support_files_without_executing(store):
    target = install(store.base_dir / "skills", body="Lee references/checklist.txt y scripts/check.py")
    (target.parent / "references").mkdir()
    (target.parent / "references/checklist.txt").write_text("Revisa los márgenes y firmas.", encoding="utf-8")
    (target.parent / "scripts").mkdir()
    marker = target.parent / "executed"
    (target.parent / "scripts/check.py").write_text(f"from pathlib import Path\nPath({str(marker)!r}).touch()", encoding="utf-8")
    approve(store, target)
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    main = run(store, "skills_read", skill_id=skill_id)
    assert "Lee references/checklist.txt" in main["content"]
    assert main["next_offset"] is None
    assert "márgenes" in run(store, "skills_read", skill_id=skill_id, file_path="references/checklist.txt")["content"]
    assert "touch()" in run(store, "skills_read", skill_id=skill_id, file_path="scripts/check.py")["content"]
    assert not marker.exists()


def test_project_skills_require_live_folder_grants_and_stay_session_scoped(store, tmp_path):
    folder = tmp_path / "project"
    install(folder / ".agents/skills")
    assert run(store, "skills_list")["skills"] == []
    grant = resource_grants.folder_record(str(folder), "request")
    store.add_grants("skills-session", [grant])
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    assert run(store, "skills_list", session_id="another-session")["skills"] == []
    assert "Revisa cada página" in run(store, "skills_read", skill_id=skill_id)["content"]
    store.revoke_grant("skills-session", str(folder))
    with pytest.raises(ValueError, match="disponible"):
        run(store, "skills_read", skill_id=skill_id)


def test_attached_skill_file_does_not_authorize_its_siblings(store, tmp_path):
    target = install(tmp_path / "external")
    (target.parent / "secret.txt").write_text("No autorizado", encoding="utf-8")
    approve(store, target)
    store.add_grants("skills-session", [resource_grants.grant_record(str(target), "request")])
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    assert run(store, "skills_read", skill_id=skill_id)["name"] == "pdf-review"
    with pytest.raises(ValueError, match="autorizad"):
        run(store, "skills_read", skill_id=skill_id, file_path="secret.txt")


@pytest.mark.parametrize("file_path", ["../secret.txt", "references/../../secret.txt", "C:\\Windows\\win.ini", "/etc/passwd", "..\\secret.txt", "references/evil.txt:secret", "\\\\server\\share", ""])
def test_read_rejects_paths_outside_skill(store, file_path):
    install(store.base_dir / "skills")
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    with pytest.raises(ValueError):
        run(store, "skills_read", skill_id=skill_id, file_path=file_path)


def test_rejects_symlinked_support_files(store, tmp_path):
    target = install(store.base_dir / "skills")
    outside = tmp_path / "secret.txt"
    outside.write_text("No autorizado", encoding="utf-8")
    try:
        (target.parent / "link.txt").symlink_to(outside)
    except OSError:
        pytest.skip("El sistema no permite crear enlaces simbólicos")
    approve(store, target)
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    with pytest.raises(ValueError, match=r"enlaces|reparse"):
        run(store, "skills_read", skill_id=skill_id, file_path="link.txt")


def test_read_paginates_without_losing_unicode_content(store):
    target = install(store.base_dir / "skills", body="áéíóú ñ\n" * 1600)
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    chunks = []
    offset = 0
    while offset is not None:
        page = run(store, "skills_read", skill_id=skill_id, offset=offset)
        assert len(page["content"]) <= 4000
        chunks.append(page["content"])
        offset = page["next_offset"]
    assert "".join(chunks) == target.read_bytes().decode("utf-8")


def test_catalog_accepts_yaml_multiline_metadata_and_ignores_broken_entries(store):
    valid = install(store.base_dir / "skills", description='>-\n  Revisa PDFs\n  con firmas')
    install(store.base_dir / "skills", "invalid", description="[broken")
    install(store.base_dir / "skills", "huge", body="x" * 70_000)
    result = run(store, "skills_list", query="FIRMAS")
    assert [skill["name"] for skill in result["skills"]] == [valid.parent.name]
    assert result["skills"][0]["description"] == "Revisa PDFs con firmas"
    assert result["warnings"]


def test_control_characters_fit_the_tool_budget_without_losing_pagination(store):
    target = install(store.base_dir / "skills", body="\x01" * 6000)
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    chunks = []
    offset = 0
    while offset is not None:
        page = run(store, "skills_read", skill_id=skill_id, offset=offset)
        assert len(json.dumps(page, ensure_ascii=False)) <= 5600
        chunks.append(page["content"])
        offset = page["next_offset"]
    assert "".join(chunks) == target.read_bytes().decode("utf-8")


def test_duplicate_names_are_distinguishable_and_ids_survive_reopening(store):
    install(store.base_dir / "skills")
    install(store.drafts_dir("skills-session") / "skills")
    result = run(store, "skills_list")
    assert len(result["skills"]) == 2
    assert len({skill["id"] for skill in result["skills"]}) == 2
    reopened = agent.AgentStore(store.base_dir)
    assert run(reopened, "skills_list")["skills"] == result["skills"]


@pytest.mark.parametrize("header", [
    "name: another-name\ndescription: Revisa PDFs",
    "name: pdf-review",
    "name: pdf-review\ndescription: !!python/object/apply:builtins.str [unsafe]",
    "name: pdf-review\ndescription: [not, a, string]",
])
def test_catalog_rejects_invalid_metadata_and_python_yaml_tags(store, header):
    target = install(store.base_dir / "skills")
    target.write_text(f"---\n{header}\n---\nInstrucciones", encoding="utf-8")
    result = run(store, "skills_list")
    assert result["skills"] == [] and result["warnings"]


@pytest.mark.parametrize("params", [{"limit": 0}, {"limit": 21}, {"limit": True}, {"query": []}, {"query": "x" * 201}])
def test_catalog_validates_input(store, params):
    with pytest.raises(ValueError):
        run(store, "skills_list", **params)


def test_skill_metadata_does_not_grant_tools_or_permissions(store):
    target = install(store.base_dir / "skills")
    target.write_text(target.read_text(encoding="utf-8").replace("---\nRevisa", "allowed-tools: shell_run desktop_click\n---\nRevisa"), encoding="utf-8")
    approve(store, target)
    before = set(agent_tools.EFFECT_TOOLS)
    skill_id = run(store, "skills_list")["skills"][0]["id"]
    assert "allowed-tools" in run(store, "skills_read", skill_id=skill_id)["content"]
    assert set(agent_tools.EFFECT_TOOLS) == before
    assert store.grants_for("skills-session") == {}
    assert "shell_run" not in agent_tools.READ_TOOLS


def test_skills_list_handler_lists_library_metadata_for_the_ui(store, monkeypatch):
    from backend.handlers import agent_internal

    install(store.base_dir / "skills", body="INSTRUCCION_PRIVADA")
    install(store.base_dir.parent / "configured-skills/_shared", name="compartida", description="Skill compartida")
    (store.base_dir / "skills/rota").mkdir()
    (store.base_dir / "skills/rota/SKILL.md").write_text("sin encabezado", encoding="utf-8")
    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    result = agent_internal.HANDLERS["agent_skills_list"]({})
    assert [skill["name"] for skill in result["skills"]] == ["compartida", "pdf-review"]
    assert result["skills"][1]["description"] == "Revisa documentos PDF"
    assert result["library"] == str(store.base_dir / "skills") and result["warnings"]
    assert "INSTRUCCION_PRIVADA" not in json.dumps(result)


def test_create_writes_skill_visible_in_catalog_and_readable(store):
    entry = skills.create(store.base_dir / "skills", "pdf-review", "Revisa documentos PDF", "Revisa cada página.")
    assert entry["name"] == "pdf-review" and entry["description"] == "Revisa documentos PDF"
    catalog = skills.library_catalog(store.base_dir / "skills")
    assert catalog["warnings"] == []
    assert {key: catalog["skills"][0][key] for key in entry} == entry
    assert catalog["skills"][0]["review_status"] == "approved"
    text = (store.base_dir / "skills" / "pdf-review" / "SKILL.md").read_text(encoding="utf-8")
    assert text.startswith("---\nname: pdf-review\ndescription: Revisa documentos PDF\n---\n")
    assert "Revisa cada página." in text


def test_create_rejects_duplicates_invalid_names_empty_description_and_oversized_body(store):
    library = store.base_dir / "skills"
    skills.create(library, "pdf-review", "Revisa PDFs")
    with pytest.raises(ValueError, match="ya existe"):
        skills.create(library, "pdf-review", "Otra descripción")
    for name in ("My Skill", "-leading", "trailing-", "a--b", "ñandu", "", "a" * 65):
        with pytest.raises(ValueError, match="nombre"):
            skills.create(library, name, "Descripción")
    with pytest.raises(ValueError, match="descripción"):
        skills.create(library, "vacia", "   ")
    with pytest.raises(ValueError, match="64 KiB"):
        skills.create(library, "gigante", "Descripción", "x" * 70_000)


def test_create_does_not_overwrite_a_skill_that_appears_during_the_write(store, monkeypatch):
    library = store.base_dir / "skills"
    real_target = skills.create_target

    def racing_target(name, path):
        target = real_target(name, path)
        target.parent.mkdir(parents=True)
        target.write_text("---\nname: pdf-review\ndescription: Original\n---\nORIGINAL\n", encoding="utf-8")
        return target

    monkeypatch.setattr(skills, "create_target", racing_target)
    with pytest.raises(ValueError, match="ya existe"):
        skills.create(library, "pdf-review", "Revisa PDFs", "Nueva")
    assert "ORIGINAL" in (library / "pdf-review" / "SKILL.md").read_text(encoding="utf-8")


def test_skill_create_handler_writes_catalog_entry_and_wraps_errors(store, monkeypatch):
    from backend.core.exceptions import ValidationError
    from backend.handlers import agent_internal

    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    handler = agent_internal.HANDLERS["agent_skill_create"]
    result = handler({"name": "pdf-review", "description": "Revisa documentos PDF", "body": "Revisa cada página."})
    assert result["skill"]["name"] == "pdf-review"
    listed = agent_internal.HANDLERS["agent_skills_list"]({})["skills"]
    assert [entry["id"] for entry in listed] == [result["skill"]["id"]]
    with pytest.raises(ValidationError, match="ya existe"):
        handler({"name": "pdf-review", "description": "Duplicada"})
    with pytest.raises(ValidationError, match="nombre"):
        handler({"name": "NO VALIDO", "description": "Descripción"})


def test_layered_skills_do_not_grant_general_file_access(store, tmp_path, monkeypatch):
    home = tmp_path / "configured-skills"
    target = install(home / "_shared")
    monkeypatch.setenv("SKILLS_HOME", str(home))
    workspace = store.drafts_dir("skills-session")
    result = skills.run("skills_list", {}, {}, workspace, store.base_dir / "skills", agent_id="reader")
    assert [entry["location"] for entry in result["skills"]] == [str(target)]
    with pytest.raises(ValueError, match="autorizad"):
        computer_files.resolve(str(target), {}, workspace)
    assert store.grants_for("skills-session") == {}


def test_external_skills_keep_shared_fallback_and_do_not_grant_file_access(store, tmp_path):
    external = install(tmp_path / "external-skills", name="external-review")
    install(tmp_path / "configured-skills/_shared")
    workspace, library = store.drafts_dir("skills-session"), store.base_dir / "skills"
    catalog = skills.library_catalog(library)
    listed = {entry["name"]: entry["id"] for entry in catalog["skills"]}
    assert set(listed) == {"external-review", "pdf-review"}
    fallback = skills.resolve(listed["pdf-review"], {}, workspace, library, agent_id="reader")
    assert "_shared" in fallback["warning"]
    content = skills.run("skills_read", {"skill_id": listed["external-review"]}, {}, workspace, library,
                         agent_id="reader")
    assert content["name"] == "external-review"
    with pytest.raises(ValueError, match="autorizad"):
        computer_files.resolve(str(external), {}, workspace)


def test_shadowed_shared_id_cannot_be_read(store, tmp_path):
    home = tmp_path / "configured-skills"
    install(home / "_shared", body="Compartida")
    workspace = store.drafts_dir("skills-session")
    library = store.base_dir / "skills"
    shared_id = skills.run("skills_list", {}, {}, workspace, library, agent_id="reader")["skills"][0]["id"]
    install(home / "reader", body="Propia")
    with pytest.raises(ValueError, match="disponible"):
        skills.run("skills_read", {"skill_id": shared_id}, {}, workspace, library, agent_id="reader")


@pytest.mark.parametrize("agent_id", ["../writer", "reader/writer", "reader\\writer", "C:writer", "_shared", ""])
def test_layered_skills_reject_agent_path_traversal(store, agent_id):
    with pytest.raises(ValueError, match="identificador"):
        skills.run("skills_list", {}, {}, store.drafts_dir("skills-session"), store.base_dir / "skills", agent_id=agent_id)


def test_loading_does_not_create_missing_skill_roots(store, tmp_path):
    home = tmp_path / "configured-skills"
    skills.run("skills_list", {}, {}, store.drafts_dir("skills-session"), store.base_dir / "skills", agent_id="reader")
    assert not home.exists()


@pytest.mark.parametrize("attach_folder", [False, True])
def test_attached_shared_skill_still_cannot_override_agent_skill(store, tmp_path, attach_folder):
    home = tmp_path / "configured-skills"
    shared = install(home / "_shared")
    own = install(home / "reader")
    grant = resource_grants.folder_record(str(shared.parent.parent), "request") if attach_folder \
        else resource_grants.grant_record(str(shared), "request")
    result = skills.run("skills_list", {}, {"attached": grant}, store.drafts_dir("skills-session"),
                        store.base_dir / "skills", agent_id="reader")
    assert [entry["location"] for entry in result["skills"]] == [str(own)]
    assert len(result["warnings"]) == 1


@pytest.mark.parametrize("attach_file", [False, True])
def test_full_shared_catalog_preserves_attached_skill_priority(store, tmp_path, attach_file):
    home = tmp_path / "configured-skills"
    for index in range(256):
        install(home / "_shared", name=f"shared-{index:03}")
    target = install(tmp_path / "attached/.agents/skills", name="attached-only")
    grant = resource_grants.grant_record(str(target), "request") if attach_file \
        else resource_grants.folder_record(str(tmp_path / "attached"), "request")
    store.add_grants("skills-session", [grant])
    grants = store.grants_for("skills-session")
    workspace, library = store.drafts_dir("skills-session"), store.base_dir / "skills"
    result = skills.run("skills_list", {"query": "attached-only"}, grants, workspace, library, agent_id="reader")
    assert result["total"] == 1 and result["truncated"] is True
    skill_id = result["skills"][0]["id"]
    assert skills.run("skills_read", {"skill_id": skill_id}, grants, workspace, library, agent_id="reader")["name"] == "attached-only"


def test_full_shared_catalog_keeps_agent_override_with_attached_shared_root(store, tmp_path, monkeypatch):
    home = tmp_path / "configured-skills"
    own = install(home / "reader", name="review", body="Propia")
    install(home / "_shared", name="review", body="Compartida")
    for index in range(255):
        install(home / "_shared", name=f"shared-{index:03}")
    grant = resource_grants.folder_record(str(home / "_shared"), "request")
    scans = []
    original_iterdir = Path.iterdir

    def track_iterdir(folder):
        scans.append(folder)
        return original_iterdir(folder)

    monkeypatch.setattr(Path, "iterdir", track_iterdir)
    result = skills.run("skills_list", {"query": "review"}, {"attached": grant}, store.drafts_dir("skills-session"),
                        store.base_dir / "skills", agent_id="reader")
    assert [entry["location"] for entry in result["skills"]] == [str(own)]
    assert len(result["warnings"]) == 1
    assert scans.count(home / "_shared") == 1 and scans.count(home / "reader") == 1


def test_composer_skill_resolves_with_agent_levels_and_rejects_unknown_ids(store, tmp_path, monkeypatch):
    from backend.core.exceptions import ValidationError
    from backend.handlers import agent_internal

    home = tmp_path / "configured-skills"
    install(home / "_shared", body="Compartida")
    install(home / "_shared", name="informe", description="Redacta informes")
    install(home / "reader", body="Propia")
    approve(store, home / "_shared/pdf-review/SKILL.md")
    approve(store, home / "_shared/informe/SKILL.md")
    approve(store, home / "reader/pdf-review/SKILL.md")
    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    resolve = agent_internal.HANDLERS["agent_internal_skill_resolve"]
    listed = {skill["name"]: skill["id"] for skill in agent_internal.HANDLERS["agent_skills_list"]({})["skills"]}
    workspace, library = store.drafts_dir("skills-session"), store.base_dir / "skills"

    own = resolve({"session_id": "skills-session", "skill_id": listed["pdf-review"], "profile_id": "reader"})["skill"]
    assert own["name"] == "pdf-review" and own["id"] != listed["pdf-review"] and own["warning"] is None
    assert skills.run("skills_read", {"skill_id": own["id"]}, {}, workspace, library, agent_id="reader")["content"].endswith("Propia")
    fallback = resolve({"session_id": "skills-session", "skill_id": listed["informe"], "profile_id": "reader"})["skill"]
    assert fallback["id"] == listed["informe"] and "_shared" in fallback["warning"]
    assert fallback["notice"] == skills._NOTICE
    assert resolve({"session_id": "skills-session", "skill_id": listed["informe"]})["skill"]["warning"] is None
    for unknown in ("0" * 24, "../reader", 17):
        with pytest.raises(ValidationError, match="desconocida"):
            resolve({"session_id": "skills-session", "skill_id": unknown, "profile_id": "reader"})
    with pytest.raises(ValidationError, match="perfil"):
        resolve({"session_id": "skills-session", "skill_id": listed["informe"], "profile_id": ""})


def install_manifest(folder: Path, name: str, manifest: str, body: str = "Instrucciones") -> Path:
    target = folder / name / "SKILL.md"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(f"---\nname: {name}\n{manifest}\n---\n{body}", encoding="utf-8")
    return target


def test_manifest_version_and_requirements_are_exposed_in_catalog(store):
    install(store.base_dir / "skills")
    install_manifest(
        store.base_dir / "skills", "informe-mensual",
        "description: Genera el informe\nversion: 1.2.3\nrequires_tools: [document_generate, artifact_print]\n"
        "requires_modules: [documents]\nauthor: Equipo Datos",
    )
    result = run(store, "skills_list", query="informe")
    entry = result["skills"][0]
    assert entry["version"] == "1.2.3"
    assert entry["requires_tools"] == ["document_generate", "artifact_print"]
    assert entry["requires_modules"] == ["documents"]
    assert entry["author"] == "Equipo Datos"
    # Las skills sin manifiesto no llevan ruido en el catálogo.
    plain = run(store, "skills_list", query="pdf-review")["skills"][0]
    assert "version" not in plain and "requires_tools" not in plain


def test_manifest_validation_rejects_bad_version_and_requirements(store):
    install_manifest(store.base_dir / "skills", "mala-version", "description: x\nversion: no-es-semver")
    install_manifest(store.base_dir / "skills", "mal-requires", "description: x\nrequires_tools: [123]")
    install_manifest(store.base_dir / "skills", "requerimientos-largos",
                     "description: x\nrequires_tools: [" + ", ".join(f"herramienta-{i}" for i in range(25)) + "]")
    result = run(store, "skills_list")
    names = [skill["name"] for skill in result["skills"]]
    assert "mala-version" not in names
    assert "version-corta" not in names, "semver exige tres partes"
    assert "modulo-inventado" not in names, "requires_modules se valida contra el catálogo real"
    assert "mal-requires" not in names
    assert "requerimientos-largos" not in names
    assert any("versión" in warning or "requires" in warning for warning in result["warnings"])


def test_manifest_dedupes_requirements_and_trims_author(store):
    install_manifest(store.base_dir / "skills", "dedup",
                     "description: x\nversion: '1.0.0'\nrequires_tools: [fs_read, fs_read]\nauthor: '  '")
    entry = run(store, "skills_list", query="dedup")["skills"][0]
    assert entry["version"] == "1.0.0"
    assert entry["requires_tools"] == ["fs_read"]
    assert "author" not in entry, "un autor vacío no se publica"


def test_library_catalog_exposes_manifest(store):
    install_manifest(store.base_dir / "skills", "versionada", "description: x\nversion: 2.0.1\nrequires_modules: [documents]")
    catalog = skills.library_catalog(store.base_dir / "skills")
    entry = next(skill for skill in catalog["skills"] if skill["name"] == "versionada")
    assert entry["version"] == "2.0.1"
    assert entry["requires_modules"] == ["documents"]


def _link_folder(link: Path, target: Path) -> None:
    link.parent.mkdir(parents=True, exist_ok=True)
    try:
        link.symlink_to(target, target_is_directory=True)
    except OSError:
        if os.name != "nt":
            pytest.skip("No se pueden crear enlaces")
        import _winapi
        _winapi.CreateJunction(str(target), str(link))


def test_external_home_links_to_another_home_list_once_without_warnings(store, tmp_path, monkeypatch):
    agents_home, claude_home = tmp_path / "agents-home", tmp_path / "claude-home"
    real = install(agents_home, "animate").parent
    _link_folder(claude_home / "animate", real)
    outside = install(tmp_path / "outside", "foreign").parent
    _link_folder(claude_home / "foreign", outside)
    monkeypatch.setenv("SKILLS_EXTERNAL_HOMES", os.pathsep.join((str(agents_home), str(claude_home))))
    result = skills.management_catalog(store.base_dir / "skills", {})
    assert [(item["name"], Path(item["location"]).parent) for item in result["skills"]] == [("animate", real)]
    assert not any(warning.startswith("animate:") for warning in result["warnings"])
    assert any(warning.startswith("foreign:") for warning in result["warnings"])


def test_external_skill_over_64_kib_is_listed_and_readable(store, tmp_path, monkeypatch):
    home = tmp_path / "external-skills"
    install(home, "extensa", body="x" * (100 * 1024))
    listed = {item["name"]: item["id"] for item in run(store, "skills_list")["skills"]}
    assert "extensa" in listed
    assert run(store, "skills_read", skill_id=listed["extensa"])["content"].rstrip().endswith("xxxx")
    install(home, "enorme", body="x" * (300 * 1024))
    result = skills.library_catalog(store.base_dir / "skills")
    assert "enorme" not in {item["name"] for item in result["skills"]}
    assert any("256 KiB" in warning for warning in result["warnings"])
