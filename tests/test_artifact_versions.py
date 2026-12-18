from __future__ import annotations

import hashlib
import json

import pytest

from backend.core.agent import artifact_versions


def _artifact(artifact_id: str, name: str, digest: str, path: str | None = None) -> dict:
    return {
        "id": artifact_id,
        "kind": "pdf",
        "files": [{"path": path or name, "name": name, "sha256": digest, "mime": "application/pdf"}],
    }


def _write(drafts, name: str, content: bytes) -> tuple:
    target = drafts / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    return hashlib.sha256(content).hexdigest(), str(target)


@pytest.fixture()
def layout(tmp_path):
    base = tmp_path / "store"
    base.mkdir()
    drafts = tmp_path / "drafts"
    drafts.mkdir()
    return base, drafts


@pytest.mark.parametrize("invalid", ["{", "[]", '{"s1":{"a1":{"revisions":[{"revision":"x"}]}}}'])
def test_corrupt_revision_index_is_preserved(layout, invalid):
    base, drafts = layout
    index = base / "artifact-versions.json"
    index.write_text(invalid, encoding="utf-8")
    digest, pdf_path = _write(drafts, "reporte.pdf", b"v1")
    with pytest.raises(ValueError, match="historial"):
        artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", digest, pdf_path), drafts)
    assert index.read_text(encoding="utf-8") == invalid


def test_failed_index_commit_keeps_last_restorable_bytes(layout, monkeypatch):
    base, drafts = layout
    monkeypatch.setattr(artifact_versions, "MAX_REVISIONS", 1)
    digest, path = _write(drafts, "file.pdf", b"v1")
    artifact_versions.record(base, "s1", _artifact("a1", "file.pdf", digest, path), drafts)
    updated, path = _write(drafts, "file.pdf", b"v2")

    def fail(*args):
        raise OSError("quota")

    monkeypatch.setattr(artifact_versions, "_write_index", fail)
    with pytest.raises(OSError, match="quota"):
        artifact_versions.record(base, "s1", _artifact("a1", "file.pdf", updated, path), drafts)
    assert artifact_versions.read_file(base, "s1", "a1", digest, 16) == (b"v1", "file.pdf")


def test_record_captures_bytes_and_provenance(layout):
    base, drafts = layout
    digest, pdf_path = _write(drafts, "reporte.pdf", b"version-1")
    created = artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", digest, pdf_path), drafts, {"method": "document_generate"})
    assert created == {"revision": 1, "parent_revision": None, "at": created["at"]}
    listed = artifact_versions.versions(base, "s1", "a1")
    assert len(listed["revisions"]) == 1
    revision = listed["revisions"][0]
    assert revision["provenance"] == {"method": "document_generate"}
    assert revision["files"][0]["sha256"] == digest
    assert revision["files"][0]["available"] is True
    assert listed["tombstoned"] is False
    assert listed["tombstoned_at"] is None


def test_restore_brings_back_exact_bytes(layout):
    base, drafts = layout
    first, pdf_path = _write(drafts, "reporte.pdf", b"version-1")
    artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", first, pdf_path), drafts)
    second, _p = _write(drafts, "reporte.pdf", b"version-2")
    artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", second, pdf_path), drafts)
    assert (drafts / "reporte.pdf").read_bytes() == b"version-2"
    outcome = artifact_versions.restore(base, "s1", "a1", 1, drafts)
    assert outcome["restored"] == 1
    assert (drafts / "reporte.pdf").read_bytes() == b"version-1"
    assert hashlib.sha256((drafts / "reporte.pdf").read_bytes()).hexdigest() == first


def test_restore_refuses_unknown_or_incomplete_revision(layout):
    base, drafts = layout
    digest, pdf_path = _write(drafts, "reporte.pdf", b"version-1")
    artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", digest, pdf_path), drafts)
    with pytest.raises(ValueError, match="no existe"):
        artifact_versions.restore(base, "s1", "a1", 9, drafts)
    with pytest.raises(ValueError, match="historial"):
        artifact_versions.restore(base, "s1", "desconocido", 1, drafts)
    blob = base / ".artifact-versions" / "a1" / "1" / "0"
    blob.write_bytes(b"corrupcion")
    with pytest.raises(ValueError, match="corrupta"):
        artifact_versions.restore(base, "s1", "a1", 1, drafts)


def test_revision_without_bytes_is_not_restorable(layout):
    base, drafts = layout
    artifact = _artifact("a1", "reporte.pdf", "0" * 64)
    created = artifact_versions.record(base, "s1", artifact, drafts)
    assert created is None or artifact_versions.versions(base, "s1", "a1")["revisions"][0]["files"][0]["available"] is False
    with pytest.raises(ValueError):
        artifact_versions.restore(base, "s1", "a1", 1, drafts)


def test_pruning_drops_bytes_of_oldest_revisions(layout):
    base, drafts = layout
    artifact_versions.MAX_REVISIONS, original = 3, artifact_versions.MAX_REVISIONS
    try:
        for step in range(5):
            digest, pdf_path = _write(drafts, "reporte.pdf", f"v{step}".encode())
            artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", digest, pdf_path), drafts)
        listed = artifact_versions.versions(base, "s1", "a1")["revisions"]
        assert [item["revision"] for item in listed] == [3, 4, 5]
        assert not (base / ".artifact-versions" / "a1" / "2").exists()
        assert (base / ".artifact-versions" / "a1" / "5").is_dir()
    finally:
        artifact_versions.MAX_REVISIONS = original


def test_sessions_are_isolated(layout):
    base, drafts = layout
    digest, pdf_path = _write(drafts, "reporte.pdf", b"v1")
    artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", digest, pdf_path), drafts)
    assert artifact_versions.versions(base, "s2", "a1") == {"revisions": [], "tombstoned": False}
    with pytest.raises(ValueError, match="historial"):
        artifact_versions.restore(base, "s2", "a1", 1, drafts)


def test_versions_preserve_tombstone_metadata_from_existing_index(layout):
    base, drafts = layout
    index_path = base / "artifact-versions.json"
    index_path.write_text(json.dumps({"s1": {"a1": {"revisions": [], "tombstoned": True, "tombstoned_at": 123}}}), encoding="utf-8")
    digest, pdf_path = _write(drafts, "reporte.pdf", b"v1")
    artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", digest, pdf_path), drafts)
    listed = artifact_versions.versions(base, "s1", "a1")
    assert len(listed["revisions"]) == 1
    assert listed["tombstoned"] is True
    assert listed["tombstoned_at"] == 123


def test_record_skips_files_outside_the_drafts_root(layout, tmp_path):
    base, drafts = layout
    outside = tmp_path / "fuera.txt"
    outside.write_bytes(b"contenido ajeno")
    digest = hashlib.sha256(b"contenido ajeno").hexdigest()
    artifact = _artifact("a1", "fuera.txt", digest, str(outside))
    created = artifact_versions.record(base, "s1", artifact, drafts)
    assert created is None, "un archivo fuera del espacio de artefactos no se registra"


def test_restore_refuses_a_revision_pointing_outside(layout, tmp_path):
    base, drafts = layout
    digest, pdf_path = _write(drafts, "reporte.pdf", b"v1")
    artifact_versions.record(base, "s1", _artifact("a1", "reporte.pdf", digest, pdf_path), drafts)
    index_path = base / "artifact-versions.json"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    evil = tmp_path / "evil.txt"
    index["s1"]["a1"]["revisions"][0]["files"][0]["path"] = str(evil)
    index_path.write_text(json.dumps(index), encoding="utf-8")
    with pytest.raises(ValueError, match="fuera del espacio"):
        artifact_versions.restore(base, "s1", "a1", 1, drafts)
    assert not evil.exists(), "nunca se escribe fuera del espacio de artefactos"
