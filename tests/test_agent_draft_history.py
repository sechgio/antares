from pathlib import Path

import pytest
from openpyxl import Workbook

from backend.core.agent import agent, agent_tools, artifacts, resource_grants
from backend.handlers import agent_internal


def test_draft_regeneration_survives_restart_and_checks_stale_version(tmp_path, monkeypatch):
    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    path = store.drafts_dir("s") / "cifras.xlsx"
    path.parent.mkdir(parents=True, exist_ok=True)
    info = agent_internal.HANDLERS["agent_internal_file_info"]

    def publish(value):
        book = Workbook()
        book.active.append(["Perú", value])
        book.save(path)
        absolute, relative = info({"session_id": "s", "resources": [str(path), path.name]})["files"]
        assert absolute["file_id"] == relative["file_id"]
        assert absolute["revision"] == relative["revision"]
        return absolute

    first = publish(12)
    original = path.read_bytes()
    second = publish(37)
    assert (first["revision"], second["revision"]) == (1, 2)
    request = {"action": "revision_detail", "artifact_id": second["history_id"], "sha256": second["sha256"]}
    store = agent.AgentStore(tmp_path)
    with pytest.raises(ValueError):
        artifacts.action(store, "another", request)
    assert "37" in artifacts.action(store, "s", request)["detail"]
    assert "12" in artifacts.action(store, "s", dict(request, revision=1))["detail"]
    restore = dict(request, action="restore", revision=1)
    with pytest.raises(ValueError):
        artifacts.action(store, "s", dict(restore, sha256=first["sha256"]))
    assert path.read_bytes() != original
    assert artifacts.action(store, "s", restore)["sha256"] == first["sha256"]
    assert path.read_bytes() == original
    assert len(artifacts.action(store, "s", dict(request, action="versions"))["revisions"]) == 3


def _draft_pair(tmp_path):
    from backend.core.agent import draft_revisions

    store = agent.AgentStore(tmp_path)
    path = store.drafts_dir("s") / "datos.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"A")
    first = draft_revisions.metadata(store, "s", path, {})
    path.write_bytes(b"B")
    second = draft_revisions.metadata(store, "s", path, {})
    request = {"action": "restore", "artifact_id": second["history_id"], "revision": 1, "sha256": second["sha256"]}
    return store, path, first, request


def test_draft_restore_does_not_undo_a_committed_revision_on_cleanup_failure(tmp_path, monkeypatch, caplog):
    from backend.core.agent import artifact_versions

    store, path, first, request = _draft_pair(tmp_path)

    def fail(*args):
        raise OSError("Carpeta ocupada")

    monkeypatch.setattr(artifact_versions, "MAX_REVISIONS", 2)
    monkeypatch.setattr(artifact_versions, "_prune_revisions", fail)
    restored = artifacts.action(store, "s", request)
    assert "revisiones" in caplog.text
    assert restored["revision"] == 3
    assert path.read_bytes() == b"A"
    history = artifacts.action(agent.AgentStore(tmp_path), "s", dict(request, action="versions"))
    assert history["revisions"][-1]["files"][0]["sha256"] == first["sha256"]


def test_draft_restore_keeps_concurrent_edit_and_backup_on_history_error(tmp_path, monkeypatch):
    from backend.core.agent import artifact_versions
    from backend.core.exceptions import DatabaseError

    store, path, _, request = _draft_pair(tmp_path)

    def edit_then_fail(*args):
        path.write_bytes(b"C")
        raise OSError("Falló el historial")

    monkeypatch.setattr(artifact_versions, "_write_index", edit_then_fail)
    with pytest.raises(DatabaseError, match="copias") as failure:
        artifacts.action(store, "s", request)
    assert path.read_bytes() == b"C"
    [backup] = path.parent.glob(".restore-*/0.old")
    assert backup.parent.name in str(failure.value)
    assert backup.read_bytes() == b"B"


def test_draft_restore_history_failure_keeps_current_bytes_for_retry(tmp_path, monkeypatch):
    from backend.core.agent import artifact_versions

    store, path, first, request = _draft_pair(tmp_path)

    def fail(*args, **kwargs):
        raise OSError("No se pudo escribir el historial")

    with monkeypatch.context() as patch:
        patch.setattr(artifact_versions, "_write_index", fail)
        with pytest.raises(OSError, match="historial"):
            artifacts.action(store, "s", request)

    reopened = agent.AgentStore(tmp_path)
    assert path.read_bytes() == b"B"
    assert list(path.parent.iterdir()) == [path]
    history = artifacts.action(reopened, "s", dict(request, action="versions"))
    assert [r["revision"] for r in history["revisions"]] == [1, 2]
    assert artifacts.action(reopened, "s", request)["revision"] == 3
    assert path.read_bytes() == b"A"
    artifacts.action(reopened, "s", dict(request, revision=2, sha256=first["sha256"]))
    assert path.read_bytes() == b"B"


def test_read_only_grant_is_not_a_versioned_draft(tmp_path: Path, monkeypatch):
    store = agent.AgentStore(tmp_path / "agent")
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    external = tmp_path / "datos.csv"
    external.write_text("A,B\n1,2")
    store.add_grants("s", [resource_grants.grant_record(str(external), None)])
    info = agent_internal.HANDLERS["agent_internal_file_info"]
    file = info({"session_id": "s", "resources": [str(external)]})["files"][0]
    assert file["exists"] and "history_id" not in file


def test_write_then_edit_before_first_render(tmp_path: Path, monkeypatch):
    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    agent_tools.run("fs_write", {"path": "datos.csv", "content": "A,B\n1,2"}, store, "s")
    agent_tools.run("fs_edit", {"path": "datos.csv", "old": "1,2", "new": "2,3"}, store, "s")
    info = agent_internal.HANDLERS["agent_internal_file_info"]
    file = info({"session_id": "s", "resources": ["datos.csv"]})["files"][0]
    assert file["revision"] == 2
