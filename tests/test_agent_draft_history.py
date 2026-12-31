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


def test_file_info_skips_receipts_and_matches_the_last_registered_file(tmp_path, monkeypatch):
    import hashlib
    from unittest.mock import Mock

    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    info = agent_internal.HANDLERS["agent_internal_file_info"]
    path = store.drafts_dir("s") / "data.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"A")
    digest = hashlib.sha256(b"A").hexdigest()
    for session, name in [("s", "first"), ("s", "last"), ("other", "foreign")]:
        store.add_artifact(session, {"id": name, "files": [{"path": str(path), "sha256": digest}]})
    dispatches = Mock(wraps=store._dispatches)
    monkeypatch.setattr(store, "_dispatches", dispatches)
    missing = info({"session_id": "s", "resources": ["missing.txt"]})
    assert missing["files"] == [{"resource": "missing.txt", "exists": False}]
    dispatches.values.assert_not_called()
    request = {"session_id": "s", "resources": [path.name, str(path)]}
    relative, absolute = info(request)["files"]
    assert absolute["artifact_id"] == relative["artifact_id"] == "last"
    assert absolute["sha256"] == relative["sha256"] == digest
    dispatches.values.assert_not_called()
    path.write_bytes(b"B")
    changed = info(request)["files"][0]
    assert "artifact_id" not in changed and changed["revision"] == 1
    assert changed["sha256"] == hashlib.sha256(b"B").hexdigest()


def test_artifact_receipts_keep_first_dispatch_in_session_with_one_scan(tmp_path, monkeypatch):
    from unittest.mock import Mock

    store = agent.AgentStore(tmp_path)
    for name in ("one", "two", "three"):
        store.add_artifact("s", {"id": name, "files": []})
    dispatches = Mock(wraps={
        "a": {"session_id": "other", "artifact_id": "one", "status": "foreign"},
        "b": {"session_id": "s", "artifact_id": "one", "status": "first"},
        "c": {"session_id": "s", "artifact_id": "one", "status": "later"},
        "d": {"session_id": "s", "artifact_id": "two", "status": "second"},
    })
    monkeypatch.setattr(store, "_dispatches", dispatches)
    one, two, three = store.artifacts_for("s")
    assert one["receipt"]["status"] == "first" and two["receipt"]["status"] == "second"
    assert "receipt" not in three
    dispatches.values.assert_called_once()


def test_file_info_reuses_draft_metadata_and_index_only_within_request(tmp_path, monkeypatch):
    from unittest.mock import patch

    from backend.core.agent import artifact_versions, draft_revisions

    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    info = agent_internal.HANDLERS["agent_internal_file_info"]
    root = store.drafts_dir("s")
    root.mkdir(parents=True, exist_ok=True)
    a, b = root / "a.txt", root / "b.txt"
    a.write_bytes(b"A")
    b.write_bytes(b"B")
    names = [a.name, str(a), b.name, str(b)] * 5
    request = {"session_id": "s", "resources": names}
    first = info(request)["files"]
    with patch.object(artifact_versions, "_read_index", wraps=artifact_versions._read_index) as reads, \
            patch.object(draft_revisions, "_digest", wraps=draft_revisions._digest) as digests:
        again = info(request)["files"]
    assert first == again and [entry["resource"] for entry in again] == names
    assert len({entry["file_id"] for entry in again}) == 2
    assert all(entry["revision"] == 1 for entry in again)
    assert digests.call_count == 2
    assert reads.call_count == 1
    a.write_bytes(b"C")
    changed = info(request)["files"]
    assert [entry["revision"] for entry in changed] == [2, 2, 1, 1] * 5


def test_file_info_updates_metadata_if_bytes_change_between_aliases(tmp_path, monkeypatch):
    store = agent.AgentStore(tmp_path / "agent")
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    path = store.drafts_dir("s") / "data.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"A")
    resolve = agent_internal._resource_target

    def change_on_absolute(*args):
        if args[-1] == str(path):
            path.write_bytes(b"BB")
        return resolve(*args)

    monkeypatch.setattr(agent_internal, "_resource_target", change_on_absolute)
    info = agent_internal.HANDLERS["agent_internal_file_info"]
    files = info({"session_id": "s", "resources": [path.name, str(path), path.name]})["files"]
    assert [file["size"] for file in files] == [1, 2, 2]
    assert [file["revision"] for file in files] == [1, 2, 2]
    assert files[0]["sha256"] != files[1]["sha256"] == files[2]["sha256"]


def test_file_info_rechecks_access_for_every_alias(tmp_path, monkeypatch):
    store = agent.AgentStore(tmp_path / "agent")
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    path = tmp_path / "private.txt"
    path.write_bytes(b"A")
    store.add_grants("s", [resource_grants.grant_record(str(path), None)])
    resolve = agent_internal._resource_target

    def resolve_then_revoke(*args):
        target = resolve(*args)
        store.revoke_grant("s", str(path))
        return target

    monkeypatch.setattr(agent_internal, "_resource_target", resolve_then_revoke)
    info = agent_internal.HANDLERS["agent_internal_file_info"]
    first, second = info({"session_id": "s", "resources": [str(path)] * 2})["files"]
    assert first["exists"] and second == {"resource": str(path), "exists": False}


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
