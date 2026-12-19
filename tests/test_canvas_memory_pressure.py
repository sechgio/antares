from __future__ import annotations

import logging
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

import pytest

from backend.core import canvas as canvas_core
from backend.core.canvas.models import create_empty_document
from backend.core.canvas.store import CanvasStore
from backend.core.exceptions import MemoryPressureError, NotFoundError
from backend.handlers import canvas as canvas_handlers


def _install_store(monkeypatch: pytest.MonkeyPatch, store: CanvasStore) -> None:
    monkeypatch.setattr(canvas_core, "get_canvas_store", lambda: store)


def _force_memory_pressure(monkeypatch: pytest.MonkeyPatch, pressured: bool) -> None:
    monkeypatch.setattr(canvas_handlers, "is_memory_pressure", lambda: pressured)
    monkeypatch.setattr(canvas_handlers, "_available_bytes", lambda: 512 * 1024 * 1024)


def test_successful_retry_cleans_document_spill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document = create_empty_document(name="Spilled")

    _force_memory_pressure(monkeypatch, True)
    with pytest.raises(MemoryPressureError) as caught:
        canvas_handlers.canvas_save({"document": document})

    spill_path = Path(caught.value.details["spill_path"])
    assert spill_path.is_file()
    assert spill_path.name == f"document__{document['id']}.json"

    _force_memory_pressure(monkeypatch, False)
    result = canvas_handlers.canvas_save({"document": document})

    assert result["document"]["id"] == document["id"]
    assert not spill_path.exists()


def test_conditional_remote_save_does_not_create_recovery_spill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    local = store.create(name="Local")
    _force_memory_pressure(monkeypatch, True)
    with pytest.raises(MemoryPressureError) as caught:
        canvas_handlers.canvas_save({
            "document": {**local, "name": "Remote"}, "touch": False,
            "expected_updated_at": local["updatedAt"],
        })
    assert caught.value.details["spill_path"] is None
    assert store.get(local["id"])["name"] == "Local"


def test_successful_retry_cleans_history_spill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document = store.create(name="History")
    past = [create_empty_document(name="Past")]

    _force_memory_pressure(monkeypatch, True)
    with pytest.raises(MemoryPressureError) as caught:
        canvas_handlers.canvas_save_history({"id": document["id"], "past": past, "future": []})

    spill_path = Path(caught.value.details["spill_path"])
    assert spill_path.is_file()

    _force_memory_pressure(monkeypatch, False)
    result = canvas_handlers.canvas_save_history({"id": document["id"], "past": past, "future": []})

    assert result == {"success": True}
    assert not spill_path.exists()


def test_pressured_delta_preserves_full_recovery_history(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    doc_id = store.create(name="Recovery")["id"]
    first = {"type": "diff", "ops": ["first"]}
    second = {"type": "diff", "ops": ["second"]}
    store.save_history(doc_id, [first], [])
    _force_memory_pressure(monkeypatch, True)
    with pytest.raises(MemoryPressureError):
        canvas_handlers.canvas_save_history({"id": doc_id, "past": [first], "future": [second]})
    with pytest.raises(MemoryPressureError) as caught:
        canvas_handlers.canvas_save_history({
            "id": doc_id, "past_prefix": 1, "past": [second], "future_prefix": 0, "future": [],
            "base_digest": store.get_history_digest(doc_id),
        })
    assert caught.value.details["spill_path"] is None
    recovered = CanvasStore(tmp_path, migrate_legacy=False)
    assert recovered.get_history(doc_id) == {"past": [first], "future": [second]}


@pytest.mark.parametrize("history", [False, True])
def test_spill_written_in_same_clock_tick_survives_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, history: bool,
) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    doc = store.create(name="Original")
    doc_id = doc["id"]
    store.save_history(doc_id, [], [])
    target = store._history_path_for(doc_id) if history else store._path_for(doc_id)
    tick = target.stat().st_mtime_ns
    write = Path.write_bytes

    def same_tick(path: Path, data: bytes) -> int:
        size = write(path, data)
        if path.parent == store.spill_dir:
            os.utime(path, ns=(tick, tick))
        return size

    monkeypatch.setattr(Path, "write_bytes", same_tick)
    _force_memory_pressure(monkeypatch, True)
    entry = {"type": "diff", "ops": ["latest"]}
    with pytest.raises(MemoryPressureError):
        if history:
            canvas_handlers.canvas_save_history({"id": doc_id, "past": [entry], "future": []})
        else:
            canvas_handlers.canvas_save({"document": {**doc, "name": "Última edición"}})
    recovered = CanvasStore(tmp_path, migrate_legacy=False)
    if history:
        assert recovered.get_history(doc_id)["past"] == [entry]
    else:
        assert recovered.get(doc_id)["name"] == "Última edición"


def test_delete_cleans_document_and_history_spills(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document = store.create(name="Delete me")
    document_id = str(document["id"])
    document_spill = Path(canvas_handlers._spill_payload(document_id, document) or "")
    history_spill = Path(canvas_handlers._spill_payload(document_id, {"past": [], "future": []}, "_history.json") or "")
    assert document_spill.is_file()
    assert history_spill.is_file()

    result = canvas_handlers.canvas_delete({"id": document_id})

    assert result == {"success": True, "deleted_id": document_id}
    assert not document_spill.exists()
    assert not history_spill.exists()


@pytest.mark.parametrize("pause_at", ["encoding", "temporary_file"])
def test_delete_waits_for_an_in_progress_spill(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, pause_at: str,
) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document = store.create(name="Delete while spilling")
    doc_id = document["id"]
    written = Event()
    release = Event()
    deletion_started = Event()
    write_bytes = Path.write_bytes
    encode = canvas_handlers.encode_canvas_json

    def pause() -> None:
        written.set()
        assert release.wait(5)

    def pause_encoding(payload: object) -> bytes:
        pause()
        return encode(payload)

    def pause_spill(self: Path, data: bytes) -> int:
        size = write_bytes(self, data)
        if self.parent == store.spill_dir and self.suffix == ".tmp":
            pause()
        return size

    def delete() -> dict[str, object]:
        deletion_started.set()
        return canvas_handlers.canvas_delete({"id": doc_id})

    if pause_at == "encoding":
        monkeypatch.setattr(canvas_handlers, "encode_canvas_json", pause_encoding)
    else:
        monkeypatch.setattr(Path, "write_bytes", pause_spill)
    with ThreadPoolExecutor(max_workers=2) as workers:
        writing = workers.submit(canvas_handlers._spill_payload, doc_id, document)
        try:
            assert written.wait(5)
            with store._doc_locks_guard:
                assert doc_id in store._recovery_locks
            assert workers.submit(store.get, doc_id).result(timeout=5) == document
            deleting = workers.submit(delete)
            assert deletion_started.wait(5)
        finally:
            release.set()
        assert writing.result(timeout=5) is not None
        assert deleting.result(timeout=5)["success"] is True

    assert CanvasStore(tmp_path).get(doc_id) is None


def test_delete_cleans_spills_when_document_is_not_persisted(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document = create_empty_document(name="Pending delete")
    document_id = str(document["id"])
    document_spill = Path(canvas_handlers._spill_payload(document_id, document) or "")
    history_spill = Path(
        canvas_handlers._spill_payload(document_id, {"past": [], "future": []}, "_history.json") or "",
    )

    with pytest.raises(NotFoundError):
        canvas_handlers.canvas_delete({"id": document_id})

    assert not document_spill.exists()
    assert not history_spill.exists()


def test_failed_spill_removes_partial_temp_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)

    original_write_bytes = Path.write_bytes

    def fail_write(self: Path, data: bytes) -> int:
        if self.suffix == ".tmp":
            raise OSError("disk full")
        return original_write_bytes(self, data)

    monkeypatch.setattr(Path, "write_bytes", fail_write)

    assert canvas_handlers._spill_payload("doc-temp", {"name": "pending"}) is None
    spill_dir = tmp_path / "spill"
    assert list(spill_dir.glob("*.tmp")) == []


def test_new_store_recovers_pending_document_spill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document = create_empty_document(name="Recover me")

    spill_path = Path(canvas_handlers._spill_payload(str(document["id"]), document) or "")
    assert spill_path.is_file()

    recovered = CanvasStore(tmp_path, migrate_legacy=False)

    assert recovered.get(str(document["id"])) == document
    assert not spill_path.exists()


def test_new_store_recovers_pending_history_spill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document = store.create(name="Recover history")
    payload = {"past": [create_empty_document(name="Past")], "future": []}

    spill_path = Path(
        canvas_handlers._spill_payload(str(document["id"]), payload, "_history.json") or "",
    )
    assert spill_path.is_file()

    recovered = CanvasStore(tmp_path, migrate_legacy=False)

    history = recovered.get_history(str(document["id"]))
    assert history["past"][0]["name"] == "Past"
    assert not spill_path.exists()


@pytest.mark.parametrize("spill_kind", ["document", "history"])
def test_new_store_recovers_complete_spill_temp_before_cleanup(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    spill_kind: str,
) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    if spill_kind == "document":
        document = create_empty_document(name="Recover interrupted spill")
        document_id = str(document["id"])
        spill_path = Path(canvas_handlers._spill_payload(document_id, document) or "")
    else:
        document = store.create(name="Recover interrupted history spill")
        document_id = str(document["id"])
        payload = {"past": [create_empty_document(name="Past")], "future": []}
        spill_path = Path(canvas_handlers._spill_payload(document_id, payload, "_history.json") or "")
    assert spill_path.is_file()

    tmp_spill = spill_path.with_name(f"{spill_path.name}.0123456789abcdef0123456789abcdef.tmp")
    spill_path.replace(tmp_spill)
    recovered = CanvasStore(tmp_path, migrate_legacy=False)

    if spill_kind == "document":
        assert recovered.get(document_id) == document
    else:
        assert recovered.get_history(document_id)["past"][0]["name"] == "Past"
    assert not tmp_spill.exists()


def test_document_and_history_spills_do_not_collide_for_suffix_ids(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    document_id = "report_history"
    history_id = "report"
    document = create_empty_document(name="Document survives")
    document["id"] = document_id
    history = {"past": [create_empty_document(name="History survives")], "future": []}

    document_spill = Path(canvas_handlers._spill_payload(document_id, document) or "")
    history_spill = Path(canvas_handlers._spill_payload(history_id, history, "_history.json") or "")

    assert document_spill != history_spill
    assert document_spill.is_file()
    assert history_spill.is_file()

    recovered = CanvasStore(tmp_path, migrate_legacy=False)

    assert recovered.get(document_id)["name"] == "Document survives"
    assert recovered.get_history(history_id)["past"][0]["name"] == "History survives"


def test_concurrent_spills_use_distinct_temp_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    _install_store(monkeypatch, store)
    replaced: list[str] = []
    original_replace = Path.replace

    def capture_replace(self: Path, target: Path) -> Path:
        replaced.append(self.name)
        return original_replace(self, target)

    monkeypatch.setattr(Path, "replace", capture_replace)
    document = create_empty_document(name="Concurrent")

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: canvas_handlers._spill_payload("same-id", document), range(2)))

    assert all(results)
    assert len(set(replaced)) == 2
    assert not list((tmp_path / "spill").glob("*.tmp"))


def test_pending_assets_marker_is_not_treated_as_document_spill(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    CanvasStore(tmp_path)
    spill_dir = tmp_path / "spill"
    spill_dir.mkdir(parents=True, exist_ok=True)
    marker = spill_dir / "pending-assets.json"
    marker.write_text('[{"id": "abc123", "at": 1}]', encoding="utf-8")

    with caplog.at_level(logging.WARNING, logger="backend.core.canvas.store"):
        recovered = CanvasStore(tmp_path, migrate_legacy=False)

    assert marker.is_file()
    assert all(entry["id"] != "pending-assets" for entry in recovered.list_documents())
    assert not any("pending-assets" in record.getMessage() for record in caplog.records)
