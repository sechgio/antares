from __future__ import annotations

import hashlib
import os
import tempfile
import threading
from functools import cached_property
from pathlib import Path
from typing import TYPE_CHECKING

from backend.core.agent import artifact_versions, computer_files, drafts, file_preview
from backend.core.integrations.types import JsonObject

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore

_FORMATS = {".csv", ".tsv", ".xlsx", ".xlsm", ".xls", ".docx", ".pdf", ".txt", ".md", ".zip"}
_lock = threading.Lock()


def _key(session: str, path: Path) -> str:
    value = session + "\0" + os.path.normcase(str(path))
    return hashlib.sha256(value.encode()).hexdigest()


def _digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


class MetadataBatch:
    def __init__(self, store: AgentStore, session: str) -> None:
        self.store = store
        self.session = session
        self._files: dict[Path, tuple[tuple[int, ...], JsonObject]] = {}

    @cached_property
    def registered(self) -> dict[Path, tuple[str, str]]:
        return self.store.artifact_files_for(self.session)

    @cached_property
    def heads(self) -> dict[str, tuple[int, str]]:
        return artifact_versions.draft_heads(self.store.base_dir, self.session)

    def lookup(self, path: Path, stat: os.stat_result) -> JsonObject:
        stamp = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
        cached = self._files.get(path)
        if cached and cached[0] == stamp:
            return cached[1]
        result = metadata(self.store, self.session, path, self.registered, batch=self)
        self._files[path] = stamp, result
        return result


def _remember(store: AgentStore, session: str, path: Path, history_id: str,
              batch: MetadataBatch | None = None) -> JsonObject:
    digest = _digest(path)
    heads = batch.heads if batch else artifact_versions.draft_heads(store.base_dir, session)
    previous = heads.get(history_id)
    if previous and previous[1] == digest:
        revision = previous[0]
    else:
        data = {"id": history_id, "files": [{"name": path.name, "path": str(path), "sha256": digest}]}
        head = artifact_versions.record(store.base_dir, session, data, store.drafts_dir(session))
        if not head or _digest(path) != digest:
            raise ValueError("El archivo cambió mientras se guardaba la versión")
        revision = head["revision"]
        heads[history_id] = (revision, digest)
    return {"history_id": history_id, "revision": revision, "sha256": digest}


def metadata(store: AgentStore, session: str, path: Path, registered: dict[Path, tuple[str, str]], *,
             batch: MetadataBatch | None = None) -> JsonObject:
    key = _key(session, path)
    if path in registered and path.stat().st_size <= artifact_versions.MAX_FILE_BYTES:
        artifact_id, expected = registered[path]
        if _digest(path) == expected:
            return {"file_id": key, "artifact_id": artifact_id, "sha256": expected}
    if (path.suffix.lower() not in _FORMATS or path.stat().st_size > file_preview.MAX_FILE_BYTES
            or drafts.inside(store.drafts_dir(session), str(path)) is None):
        return {"file_id": key}
    with _lock:
        return {"file_id": key, **_remember(store, session, path, "draft-" + key[:58], batch)}


def after_write(store: AgentStore, session: str, name: str, result: JsonObject) -> JsonObject:
    if name not in {"fs_write", "fs_edit"} or result.get("uncertain"):
        return result
    value = result.get("saved_path") or result.get("path")
    if isinstance(value, str) and drafts.inside(store.drafts_dir(session), value):
        try:
            metadata(store, session, Path(value), {})
        except (OSError, ValueError) as exc:
            return {**result, "history_error": f"Se guardó el archivo, pero falló el historial de versiones. {exc}"}
    return result


def handles(params: JsonObject) -> bool:
    return (params.get("action") in ("versions", "revision_detail", "restore")
            and str(params.get("artifact_id", "")).startswith("draft-"))


def _detail(content: bytes, suffix: str) -> str:
    if suffix == ".pdf":
        import pymupdf

        with pymupdf.open(stream=content, filetype="pdf") as pdf:
            return "\n".join(page.get_text()[:4000] for page in pdf.pages(stop=min(len(pdf), 20))) or "Sin texto extraíble"
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / ("archivo" + suffix)
        path.write_bytes(content)
        data = file_preview.render_file(path, {})
    if data["kind"] == "spreadsheet":
        heading = f"{data['sheets'][0]} · {len(data['rows'])} de {data['total_rows']} filas"
        return "\n".join([heading, *("\t".join(row) for row in data["rows"])])
    if data["kind"] == "document":
        return "\n".join(block.get("text") or "\n".join("\t".join(row) for row in block.get("rows", []))
                         for block in data["blocks"])
    return str(data["text"])


def _require_current(path: Path, expected: str) -> None:
    if path.stat().st_size > file_preview.MAX_FILE_BYTES or _digest(path) != expected:
        raise ValueError("El borrador cambió. Vuelve a abrirlo antes de restaurar una versión")


def _restore(store: AgentStore, session: str, path: Path, history_id: str, content: bytes, expected: str) -> JsonObject:
    def check_current(target: Path) -> None:
        _require_current(target, expected)

    staged = [(path, content, path.name)]
    with _lock, artifact_versions._restored_files(path.parent, staged, check_current=check_current):
        return {"restored": 1, **_remember(store, session, path, history_id)}


def action(store: AgentStore, session: str, params: JsonObject) -> JsonObject:
    history_id = str(params["artifact_id"])
    root = store.drafts_dir(session)
    path = artifact_versions.draft_path(store.base_dir, session, history_id, root)
    if path is None or "draft-" + _key(session, path)[:58] != history_id or path.suffix.lower() not in _FORMATS:
        raise ValueError("El borrador no pertenece a esta conversación")
    restoring = params["action"] == "restore"
    computer_files.resolve(str(path), {}, root, write=restoring)
    history = artifact_versions.versions(store.base_dir, session, history_id)
    if params["action"] == "versions":
        return history
    expected = str(params.get("sha256") or "")
    _require_current(path, expected)
    revision = params.get("revision")
    digest = expected
    if restoring or revision is not None:
        if type(revision) is not int or revision <= 0:
            raise ValueError("Elige una revisión válida")
        digest = next((file["sha256"] for item in history["revisions"] if item["revision"] == revision
                       for file in item["files"] if file["available"]), "")
    stored = artifact_versions.read_file(store.base_dir, session, history_id, digest, file_preview.MAX_FILE_BYTES)
    if not stored:
        raise ValueError("La revisión no está disponible")
    content, _ = stored
    if restoring:
        return _restore(store, session, path, history_id, content, expected)
    detail = _detail(content, path.suffix.lower())
    note = "\nVista parcial" if len(detail) > 80000 else ""
    return {"detail": detail[:80000] + note, "sha256": digest}
