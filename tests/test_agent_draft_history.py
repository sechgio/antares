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
