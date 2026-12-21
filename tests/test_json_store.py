import json

import pytest

from backend.core.exceptions import DatabaseError
from backend.core.json_store import JsonDocumentStore


def _normalize(item: dict) -> dict:
    payload = dict(item)
    payload.setdefault("id", "doc-1")
    payload.setdefault("title", "")
    payload["title"] = str(payload["title"])
    return payload


def test_get_insert_update_replace_roundtrip(tmp_path) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)

    created = db.insert({"id": "doc-1", "title": 12})
    assert created["title"] == "12"
    created["title"] = "mutated"
    assert db.get("doc-1")["title"] == "12"

    updated = db.update("doc-1", {"title": "next"})
    assert updated["id"] == "doc-1"
    assert db.get("doc-1")["title"] == "next"

    replaced, _deleted = db.replace_all_counted([{"id": "doc-2", "title": "other"}])
    assert [item["id"] for item in replaced] == ["doc-2"]
    assert db.get("doc-1") is None
    assert db.get("doc-2")["title"] == "other"


def test_update_missing_uses_template(tmp_path) -> None:
    class Reports(JsonDocumentStore):
        not_found_template = "Informe no encontrado: {id}"

    db = Reports(tmp_path / "docs.json", _normalize)
    with pytest.raises(KeyError, match="Informe no encontrado: missing"):
        db.update("missing", {"title": "x"})


def test_load_normalizes_stale_payload(tmp_path) -> None:
    path = tmp_path / "docs.json"
    path.write_text(json.dumps({"doc-1": {"id": "doc-1"}}), encoding="utf-8")
    db = JsonDocumentStore(path, _normalize)
    got = db.get("doc-1")
    assert got is not None
    assert got["title"] == ""
    assert got is not db._items["doc-1"]


def test_get_all_returns_deep_copies(tmp_path) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    db.insert({"id": "doc-1", "title": "ok", "nested": {"flag": True}})

    items = db.get_all()
    items[0]["nested"]["flag"] = False
    items[0]["title"] = "mutated"

    stored = db.get("doc-1")
    assert stored is not None
    assert stored["nested"]["flag"] is True
    assert stored["title"] == "ok"


def test_reads_do_not_serialize_documents_to_copy_them(tmp_path, monkeypatch) -> None:
    from backend.core import json_store

    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    db.insert({"id": "doc-1", "title": "ok", "nested": {"flag": True}})

    def fail_dumps(*_args: object, **_kwargs: object) -> str:
        raise AssertionError("reads must not serialize documents just to detach them")

    monkeypatch.setattr(json_store.json, "dumps", fail_dumps)

    assert db.get("doc-1") == {"id": "doc-1", "title": "ok", "nested": {"flag": True}}
    assert db.get_all() == [{"id": "doc-1", "title": "ok", "nested": {"flag": True}}]


def test_get_many_copies_only_requested_documents(tmp_path) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    db.insert({"id": "doc-1", "title": "one"})
    db.insert({"id": "doc-2", "title": "two"})

    selected = db.get_many(["doc-2", "missing"])

    assert selected == [{"id": "doc-2", "title": "two"}]


def test_project_all_returns_detached_projections(tmp_path) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    db.insert({"id": "doc-1", "title": "one", "nested": {"flag": True}})

    projected = db.project_all(lambda item: {"id": item["id"], "flag": item["nested"]["flag"]})

    assert projected == [{"id": "doc-1", "flag": True}]


def test_repeated_updates_reuse_unchanged_serialized_documents(tmp_path, monkeypatch) -> None:
    from backend.core import json_store

    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    db.insert({"id": "doc-1", "title": "one", "nested": {"value": "a" * 1000}})
    db.insert({"id": "doc-2", "title": "two", "nested": {"value": "b" * 1000}})
    db.update("doc-1", {"title": "warm", "nested": {"value": "c" * 1000}})
    real_dumps = json_store.json.dumps
    serialized_full_store = 0
    serialized_documents: list[str] = []

    def tracking_dumps(value, *args, **kwargs):
        nonlocal serialized_full_store
        if isinstance(value, dict) and {"doc-1", "doc-2"}.issubset(value):
            serialized_full_store += 1
        if isinstance(value, dict) and value.get("id"):
            serialized_documents.append(str(value["id"]))
        return real_dumps(value, *args, **kwargs)

    monkeypatch.setattr(json_store.json, "dumps", tracking_dumps)

    db.update("doc-1", {"title": "changed", "nested": {"value": "d" * 1000}})

    assert serialized_full_store == 0
    assert serialized_documents == ["doc-1"]


def test_caller_mutation_after_insert_does_not_corrupt_store(tmp_path) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    payload = {"id": "doc-1", "title": "ok", "nested": {"flag": True}}
    db.insert(payload)

    payload["nested"]["flag"] = False
    payload["title"] = "mutated"

    stored = db.get("doc-1")
    assert stored is not None
    assert stored["nested"]["flag"] is True
    assert stored["title"] == "ok"


def test_identical_json_updates_do_not_rewrite_the_catalog(tmp_path, monkeypatch) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    doc = {"id": "doc-1", "title": "one", "nested": {"value": 1}}
    db.insert(doc)

    def unexpected_write(*_args, **_kwargs):
        raise AssertionError("unchanged JSON must not be rewritten")

    monkeypatch.setattr("backend.core.json_store.atomic_write_text", unexpected_write)
    assert db.update("doc-1", doc) == doc
    assert db.insert(doc) == doc
    imported, deleted = db.replace_all_counted([doc])
    assert imported == [doc] and deleted == 1
    assert JsonDocumentStore(db.db_path, _normalize).get_all() == [doc]


def test_json_type_and_record_order_changes_are_persisted(tmp_path) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    db.insert({"id": "doc-1", "nested": {"value": 1}})
    second = db.insert({"id": "doc-2"})
    first = db.update("doc-1", {"nested": {"value": True}})
    assert JsonDocumentStore(db.db_path, _normalize).get("doc-1")["nested"]["value"] is True
    db.replace_all_counted([second, first])
    assert [doc["id"] for doc in JsonDocumentStore(db.db_path, _normalize).get_all()] == ["doc-2", "doc-1"]


def test_clear_rewrites_empty_legacy_list(tmp_path) -> None:
    path = tmp_path / "docs.json"
    path.write_text("[]", encoding="utf-8")
    db = JsonDocumentStore(path, _normalize)
    assert db.clear_all() == 0
    assert path.read_text(encoding="utf-8") == "{}"


def test_failed_save_does_not_commit_in_memory(tmp_path, monkeypatch) -> None:
    db = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    db.insert({"id": "doc-1", "title": "ok"})

    def boom(*args: object, **kwargs: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr("backend.core.json_store.atomic_write_text", boom)

    with pytest.raises(OSError):
        db.insert({"id": "doc-2", "title": "x"})
    with pytest.raises(OSError):
        db.update("doc-1", {"title": "nope"})
    with pytest.raises(OSError):
        db.delete("doc-1")
    with pytest.raises(OSError):
        db.replace_all_counted([{"id": "doc-3", "title": "y"}])
    with pytest.raises(OSError):
        db.clear_all()

    assert db.get("doc-1")["title"] == "ok"
    assert db.get("doc-2") is None
    assert db.get("doc-3") is None

    monkeypatch.undo()
    assert db.delete("doc-1") is True
    assert db.get("doc-1") is None


@pytest.mark.parametrize("initial, message", [('[{"id":"a"},null]', "incompatible"), ('{"a":null}', "incompatible"),
                                         ('[{"id":"a"},{"id":"a"}]', "incompatible"), ("42", "incompatible"), ('"texto plano"', "incompatible"), ("{", "corrupto")])
def test_unreadable_catalog_is_backed_up_and_fails_closed(tmp_path, initial, message) -> None:
    path = tmp_path / "docs.json"
    path.write_text(initial, encoding="utf-8")
    with pytest.raises(DatabaseError, match=message):
        JsonDocumentStore(path, _normalize)
    assert path.read_text(encoding="utf-8") == initial
    (backup,) = tmp_path.glob("docs.json.corrupt.*.bak")
    assert backup.read_text(encoding="utf-8") == initial


def test_replace_duplicate_ids_preserves_previous_catalog(tmp_path):
    store = JsonDocumentStore(tmp_path / "docs.json", _normalize)
    store.insert({"id": "original"})
    with pytest.raises(DatabaseError):
        store.replace_all_counted([{"id": "a"}, {"id": "a"}])
    assert store.get("original") is not None


def test_future_document_is_rejected_before_normalization(tmp_path):
    from backend.core.technical_reports.database import TechnicalReportsDB

    path = tmp_path / "reports.json"
    payload = '{"A":{"id":"A","version":999,"future_data":true}}'
    path.write_text(payload, encoding="utf-8")
    with pytest.raises(DatabaseError):
        TechnicalReportsDB(path)
    assert path.read_text() == payload


def test_preserve_unrecognized_fields_on_update(tmp_path):
    path = tmp_path / "docs.json"
    path.write_text('{"a":{"id":"a","title":"old","extra":{"custom":true}}}', encoding="utf-8")

    def normalize(item):
        return {"id": item["id"], "title": item["title"]}

    store = JsonDocumentStore(path, normalize)
    store.update("a", {"title": "new"})
    assert JsonDocumentStore(path, normalize).get("a") == {"id": "a", "title": "new", "extra": {"custom": True}}


@pytest.mark.parametrize("raw", [
    '{"a":{"id":"a","schemaVersion":999}}',
    '{"a":{"id":"a","version":9}}',
    '{"a":{"id":"b"}}',
    '{"a":{"title":"sin identificador"}}',
    '[{"id":null}]',
    '{"a":{"id":"a","title":"original"},"a":{"id":"a"}}',
    '{"a":{"id":"a","title":"uno","title":"dos"}}',
])
def test_incompatible_catalog_never_normalized_or_rewritten(raw, tmp_path):
    path = tmp_path / "docs.json"
    path.write_text(raw, encoding="utf-8")
    with pytest.raises(DatabaseError):
        JsonDocumentStore(path, _normalize)
    assert path.read_text(encoding="utf-8") == raw
