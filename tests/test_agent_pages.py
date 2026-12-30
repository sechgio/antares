from __future__ import annotations

import json
from pathlib import Path

import pytest

from backend.core.agent import agent, agent_tools, artifacts, pages


@pytest.fixture()
def store(tmp_path):
    return agent.AgentStore(tmp_path / "agent")


def create(store, **extra):
    return agent_tools.run("page_create", {"title": "Trabajos de octubre", "html": '<h1 id="total"></h1>',
        "script": "document.querySelector('#total').textContent = AntaresPage.rows.length;", **extra}, store, "s1")


def payload(store, artifact):
    return artifacts.action(store, "s1", {"action": "file", "artifact_id": artifact["id"],
        "sha256": artifact["files"][0]["sha256"]})["page"]


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_page_tool_registers_and_reopens_complete_dataset(store, extension):
    source = store.workspace_dir("s1") / f"trabajos.{extension}"
    source.parent.mkdir(parents=True, exist_ok=True)
    if extension == "csv":
        source.write_text("OT,Metrado\n" + "".join(f"{i},50\n" for i in range(235)), encoding="utf-8")
    else:
        import openpyxl

        book = openpyxl.Workbook()
        sheet = book.active
        assert sheet is not None
        sheet.append(["OT", "Metrado"])
        for number in range(235):
            sheet.append([number, 50])
        book.save(source)
    result = create(store, spreadsheet_path=source.name, data={"units": "ml"})
    assert result["row_count"] == 235 and result["columns"] == ["OT", "Metrado"]
    artifact = result["artifact"]
    assert artifact["kind"] == "page" and artifact["files"][0]["mime"] == pages.MIME
    assert json.loads(Path(artifact["files"][0]["path"]).read_text(encoding="utf-8"))["version"] == 1
    reopened = agent.AgentStore(store.base_dir)
    content = payload(reopened, artifact)
    assert len(content["rows"]) == 235 and content["rows"][-1]["OT"] == "234"
    assert content["data"] == {"units": "ml"}
    assert "rows" not in result and "script" not in artifact
    assert "page_create" in agent_tools.READ_TOOLS


def test_update_keeps_identity_and_data_and_rejects_stale_revision(store):
    first = create(store, data={"values": [1, 2, 3]})["artifact"]
    args = {"artifact_id": first["id"], "expected_revision": first["template_revision"]}
    updated = create(store, title="Revisado", **args)["artifact"]
    assert updated["id"] == first["id"] and updated["created_at"] == first["created_at"]
    assert updated["template_revision"] != first["template_revision"]
    assert payload(store, updated)["data"] == {"values": [1, 2, 3]}
    files = list(store.drafts_dir("s1").iterdir())
    with pytest.raises(ValueError, match="cambió"):
        create(store, **args)
    assert list(store.drafts_dir("s1").iterdir()) == files
    assert len(agent.AgentStore(store.base_dir).artifacts_for("s1")) == 1
    with pytest.raises(ValueError, match="cambió"):
        payload(store, first)


def test_concurrent_page_edits_keep_catalog_and_history_in_order(store, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor, wait
    from threading import Event

    from backend.core.agent import artifact_versions

    first = create(store, title="A")["artifact"]
    recording, resume, editing = Event(), Event(), Event()
    record = artifact_versions.record

    def pause_history(base, session, artifact, *args, **kwargs):
        if artifact["title"] == "B":
            recording.set()
            assert resume.wait(10)
        return record(base, session, artifact, *args, **kwargs)

    def edit(previous, title):
        if title == "C":
            editing.set()
        return create(store, title=title, artifact_id=first["id"],
                      expected_revision=previous["template_revision"])["artifact"]

    monkeypatch.setattr(artifact_versions, "record", pause_history)
    with ThreadPoolExecutor(3) as pool:
        second = pool.submit(edit, first, "B")
        try:
            assert recording.wait(5)
            current = store.artifacts_for("s1")[0]
            assert current["title"] == "B"
            third = pool.submit(edit, current, "C")
            assert editing.wait(5)
            other = pool.submit(create, store, title="Independiente")
            assert other.result(timeout=5)["artifact"]["id"] != first["id"]
            wait([third], timeout=0.3)
        finally:
            resume.set()
        expected = [page["template_revision"] for page in (first, second.result(), third.result())]

    reopened = agent.AgentStore(store.base_dir)
    latest = next(item for item in reopened.artifacts_for("s1") if item["id"] == first["id"])
    history = artifact_versions.versions(store.base_dir, "s1", first["id"])["revisions"]
    assert [entry["files"][0]["sha256"] for entry in history] == expected
    assert latest["template_revision"] == expected[-1]


def test_page_ownership_hash_and_pdf_operations(store):
    artifact = create(store)["artifact"]
    params = {"artifact_id": artifact["id"], "action": "file"}
    with pytest.raises(ValueError, match="conversación"):
        artifacts.action(store, "s2", params)
    with pytest.raises(ValueError, match="conversación"):
        pages.create({"title": "Ajena", "html": "x", "script": "", "artifact_id": artifact["id"]}, store, "s2")
    for action in ("preview", "review"):
        with pytest.raises(ValueError, match="página interactiva"):
            artifacts.action(store, "s1", {**params, "action": action})
    Path(artifact["files"][0]["path"]).write_text("{}", encoding="utf-8")
    with pytest.raises(ValueError, match="cambió"):
        artifacts.action(store, "s1", params)


def test_sources_require_authorization_and_never_truncate(store, tmp_path):
    outside = tmp_path / "privado.csv"
    outside.write_text("x\n1\n", encoding="utf-8")
    with pytest.raises(ValueError, match=r"autoriz|usuario"):
        create(store, spreadsheet_path=str(outside))
    source = store.workspace_dir("s1") / "grande.csv"
    source.write_text("x\n" + "1\n" * 5001, encoding="utf-8")
    assert create(store, spreadsheet_path="grande.csv")["row_count"] == 5001
    with pytest.raises(ValueError, match="5 MiB"):
        create(store, data={"large": "x" * pages.MAX_BYTES})


@pytest.mark.parametrize("revision", [False, True], ids=["create", "update"])
def test_failed_page_write_preserves_artifacts_and_files(store, monkeypatch, revision):
    original = create(store)["artifact"] if revision else None
    args = {}
    if original:
        args = {"title": "Nuevo", "artifact_id": original["id"], "expected_revision": original["template_revision"]}
    drafts = store.drafts_dir("s1")
    before = {path: path.read_bytes() for path in drafts.iterdir()} if original else {}
    assert len(before) == int(revision)

    def fail(*args):
        raise OSError("Disco lleno")

    with monkeypatch.context() as patch:
        patch.setattr(agent, "atomic_write_json", fail)
        with pytest.raises(OSError, match="Disco lleno"):
            create(store, **args)

    expected = [original] if original else []
    assert store.artifacts_for("s1") == expected
    assert agent.AgentStore(store.base_dir).artifacts_for("s1") == expected
    assert {path: path.read_bytes() for path in drafts.iterdir()} == before


@pytest.mark.parametrize("update", [False, True])
def test_history_failure_keeps_published_page_after_restart(store, monkeypatch, update):
    from backend.core.exceptions import DatabaseError

    args = {}
    if update:
        first = create(store)["artifact"]
        args = {"artifact_id": first["id"], "expected_revision": first["template_revision"]}

    def fail(*args):
        raise OSError("Disco lleno")

    with monkeypatch.context() as patch:
        patch.setattr(agent.artifact_versions, "_write_index", fail)
        with pytest.raises(DatabaseError, match="historial") as error:
            create(store, title="Publicada", **args)
        assert isinstance(error.value.__cause__, OSError)

    reopened = agent.AgentStore(store.base_dir)
    [current] = reopened.artifacts_for("s1")
    assert payload(reopened, current)["title"] == "Publicada"
    if update:
        assert current["id"] == first["id"]
    retry = create(reopened, title="Siguiente", artifact_id=current["id"],
                   expected_revision=current["template_revision"])["artifact"]
    assert payload(reopened, retry)["title"] == "Siguiente"


def test_name_collision_does_not_remove_an_existing_draft(store, monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(pages.uuid, "uuid4", lambda: SimpleNamespace(hex="a" * 32))
    first = create(store)["artifact"]
    original = Path(first["files"][0]["path"]).read_bytes()
    with pytest.raises(FileExistsError):
        create(store, title="Otra")
    assert Path(first["files"][0]["path"]).read_bytes() == original


def living(store, **args):
    return agent_tools.run("living_ui_render", {"title": "Metrado", "html": "<output></output>",
        "script": "AntaresPage.setState({ml:120})", **args}, store, "s1")


def test_living_page_limits_and_flags(store):
    assert "living_ui_render" in agent_tools.READ_TOOLS
    for field in ("demo", "allow_send"):
        with pytest.raises(ValueError, match=field):
            living(store, **{field: "false"})
    with pytest.raises(ValueError, match="256 KiB"):
        living(store, html="ñ" * 100000, data={"x": "z" * 63000})
    sheet = store.workspace_dir("s1") / "ot.csv"
    sheet.parent.mkdir(parents=True, exist_ok=True)
    sheet.write_text("OT,ML\n" + ("actividad,120\n" * 45000), encoding="utf-8")
    with pytest.raises(ValueError, match="1 MiB"):
        living(store, spreadsheet_path=sheet.name)
    assert not store.artifacts_for("s1")
    result = living(store, demo=True)
    assert result["panel"]["props"]["living_ui"] == {"demo": True, "allow_send": False}
    assert payload(store, result["artifact"])["living_ui"] == result["panel"]["props"]["living_ui"]
    assert "living_ui" not in create(store)["panel"]["props"]


def test_living_snapshot_validates_membership_and_reopens_independently(store):
    original = living(store, allow_send=True)
    panel = store.add_panel("s1", "p", "c", original["panel"])
    args = {"action": "save_living_ui", "artifact_id": original["artifact"]["id"], "panel_id": "p",
            "sha256": panel["props"]["sha256"], "state_json": '{"ml":150}'}
    for override in ({"state_json": "[]"}, {"state_json": '{"x":"' + "ñ" * 8192 + '"}'},
                     {"panel_id": "otro"}, {"sha256": "0" * 64}):
        with pytest.raises(ValueError):
            artifacts.action(store, "s1", {**args, **override})
    with pytest.raises(ValueError, match="conversación"):
        artifacts.action(store, "s2", args)
    copy = artifacts.action(store, "s1", args)["artifact"]
    reopened = agent.AgentStore(store.base_dir)
    assert copy["id"] != original["artifact"]["id"]
    assert len(reopened.artifacts_for("s1")) == 2
    assert payload(reopened, copy)["initial_state"] == {"ml": 150}
    assert "initial_state" not in payload(reopened, original["artifact"])
    assert len(reopened.panels_for("s1")) == 1
