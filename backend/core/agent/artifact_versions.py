"""Historial content-addressed de artefactos de agente.

Cada registro de artefacto copia los bytes verificados a un almacén por
revisión, de modo que una versión anterior puede restaurarse con su hash
exacto. El índice conserva provenance (sesión y origen) y admite tombstones
recuperables. Las revisiones se podan por artefacto para acotar el disco.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from backend.core.agent import drafts
from backend.core.exceptions import DatabaseError
from backend.utils.atomic_write import atomic_write_json
from backend.utils.secondary_errors import report_secondary_failure

MAX_REVISIONS = 20
MAX_FILE_BYTES = 100 * 1024 * 1024

_lock = threading.Lock()


class PublishedArtifactHistoryError(DatabaseError):
    """El catálogo ya apunta a los archivos y deben conservarse aunque falle el historial."""


@contextmanager
def pending_files(paths: list[Path]) -> Iterator[None]:
    try:
        yield
    except PublishedArtifactHistoryError:
        raise
    except Exception:
        for path in paths:
            path.unlink(missing_ok=True)
        raise


def _now_ms() -> int:
    return int(time.time() * 1000)


def _index_path(base: Path) -> Path:
    return base / "artifact-versions.json"


def _content_root(base: Path) -> Path:
    return base / ".artifact-versions"


def _safe(value: str) -> str:
    return "".join(ch for ch in str(value) if ch.isalnum() or ch in "-_")[:64]


def _validate_entry(entry: object) -> None:
    if not isinstance(entry, dict) or not isinstance(entry.get("revisions"), list):
        raise ValueError("Entrada inválida en el historial de artefactos")
    previous = 0
    for item in entry["revisions"]:
        number = item.get("revision") if isinstance(item, dict) else None
        if type(number) is not int or number <= previous or not isinstance(item.get("files"), list):
            raise ValueError("Revisión inválida en el historial de artefactos")
        previous = number


def _validate_index(data: object) -> dict:
    if not isinstance(data, dict) or not all(isinstance(session, dict) for session in data.values()):
        raise ValueError("Formato desconocido del historial de artefactos")
    for session in data.values():
        for entry in session.values():
            _validate_entry(entry)
    return data


def _read_index(base: Path) -> dict:
    try:
        return _validate_index(json.loads(_index_path(base).read_text(encoding="utf-8")))
    except FileNotFoundError:
        return {}
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("No se pudo leer el historial de artefactos") from exc


def _write_index(base: Path, index: dict) -> None:
    atomic_write_json(_index_path(base), index)


def _confined(drafts_dir: Path, value: str) -> Path | None:
    """Resuelve la ruta de un archivo de artefacto confinada al espacio de borradores.

    Los registros pueden llevar rutas relativas al espacio o absolutas; ambas se
    validan con realpath para rechazar traversal, symlinks y salidas del espacio.
    """
    if not value:
        return None
    candidate = value if Path(value).is_absolute() else str(drafts_dir / value)
    return drafts.inside(drafts_dir, candidate)


def _prune_revisions(base: Path, artifact_id: str, dropped: list[dict]) -> None:
    for old in dropped:
        folder = _content_root(base) / artifact_id / str(old["revision"])
        if folder.is_dir():
            shutil.rmtree(folder)


def record(base: Path, session_id: str, artifact: dict, drafts_dir: Path, provenance: dict | None = None) -> dict | None:
    """Registra una revisión del artefacto copiando los bytes verificados.

    Devuelve la revisión creada o None si ningún archivo tenía bytes copiables.
    """
    artifact_id = _safe(artifact.get("id") or "")
    if not artifact_id:
        return None
    files = artifact.get("files")
    if not isinstance(files, list) or not files:
        return None
    with _lock:
        index = _read_index(base)
        session_bucket = index.setdefault(session_id, {})
        entry = session_bucket.setdefault(artifact_id, {"tombstoned": False, "tombstoned_at": None, "revisions": []})
        revisions = entry["revisions"]
        head = revisions[-1]["revision"] if revisions else 0
        revision = head + 1
        target_dir = _content_root(base) / artifact_id / str(revision)
        recorded_files = []
        for position, file in enumerate(files):
            if not isinstance(file, dict) or not file.get("sha256"):
                continue
            source = _confined(drafts_dir, str(file.get("path") or ""))
            if source is None:
                continue
            try:
                if not source.is_file() or source.stat().st_size > MAX_FILE_BYTES:
                    continue
                content = source.read_bytes()
            except FileNotFoundError:
                continue
            digest = hashlib.sha256(content).hexdigest()
            item = {
                "index": position,
                "path": file.get("path"),
                "name": file.get("name"),
                "sha256": digest,
                "bytes": len(content),
                "available": digest == file["sha256"],
            }
            if item["available"]:
                target_dir.mkdir(parents=True, exist_ok=True)
                (target_dir / str(position)).write_bytes(content)
            recorded_files.append(item)
        if not recorded_files:
            return None
        created = {
            "revision": revision,
            "parent_revision": head or None,
            "at": _now_ms(),
            "files": recorded_files,
            "provenance": dict(provenance or {}),
        }
        revisions.append(created)
        dropped = revisions[:-MAX_REVISIONS]
        entry["revisions"] = revisions[-MAX_REVISIONS:]
        _write_index(base, index)
        with report_secondary_failure("No se pudieron retirar los archivos de revisiones antiguas."):
            _prune_revisions(base, artifact_id, dropped)
        return {"revision": revision, "parent_revision": created["parent_revision"], "at": created["at"]}


def draft_heads(base: Path, session_id: str) -> dict[str, tuple[int, str]]:
    with _lock:
        heads = {}
        for key, entry in _read_index(base).get(session_id, {}).items():
            if not key.startswith("draft-") or not entry["revisions"]:
                continue
            latest = entry["revisions"][-1]
            files = latest["files"]
            if len(files) == 1 and files[0]["available"]:
                heads[key] = (latest["revision"], files[0]["sha256"])
        return heads


def versions(base: Path, session_id: str, artifact_id: str) -> dict:
    with _lock:
        entry = (_read_index(base).get(session_id) or {}).get(_safe(artifact_id))
        if entry is None:
            return {"revisions": [], "tombstoned": False}
        revisions = [
            {
                "revision": item["revision"],
                "parent_revision": item.get("parent_revision"),
                "at": item.get("at"),
                "provenance": item.get("provenance") or {},
                "files": [
                    {"index": f.get("index"), "name": f.get("name"), "sha256": f.get("sha256"), "bytes": f.get("bytes"), "available": f.get("available")}
                    for f in item.get("files", [])
                ],
            }
            for item in entry.get("revisions", [])
        ]
        return {"revisions": revisions, "tombstoned": bool(entry.get("tombstoned")), "tombstoned_at": entry.get("tombstoned_at")}


def draft_path(base: Path, session_id: str, artifact_id: str, drafts_dir: Path) -> Path | None:
    with _lock:
        entry = _read_index(base).get(session_id, {}).get(artifact_id)
        if not entry or entry.get("tombstoned") or not entry["revisions"]:
            return None
        files = entry["revisions"][-1]["files"]
        if len(files) != 1:
            return None
        return _confined(drafts_dir, str(files[0].get("path") or ""))


def read_file(base: Path, session_id: str, artifact_id: str, digest: str, limit: int, *, index: int = 0) -> tuple[bytes, str] | None:
    with _lock:
        safe_id = _safe(artifact_id)
        entry = (_read_index(base).get(session_id) or {}).get(safe_id) or {}
        for revision in reversed(entry.get("revisions", [])):
            for file in revision.get("files", []):
                if file.get("index") != index or not file.get("available") or file.get("sha256") != digest:
                    continue
                root = _content_root(base)
                blob = drafts.inside(root, str(root / safe_id / str(revision["revision"]) / str(index)))
                if blob is None:
                    continue
                try:
                    with blob.open("rb") as stream:
                        content = stream.read(limit + 1)
                except OSError as exc:
                    raise ValueError("No se pudo leer el archivo del historial de artefactos") from exc
                if len(content) <= limit and hashlib.sha256(content).hexdigest() == digest:
                    return content, str(file.get("name") or "")
        return None


@contextmanager
def _restored_files(drafts_dir: Path, staged: list[tuple[Path, bytes, str]], *,
                    check_current: Callable[[Path], None] | None = None) -> Iterator[None]:
    drafts_dir.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix=".restore-", dir=drafts_dir))
    prepared: list[tuple[Path, Path, Path | None]] = []
    published: list[tuple[Path, Path | None, bytes]] = []
    failures: list[OSError] = []
    try:
        for i, (target, content, _) in enumerate(staged):
            target.parent.mkdir(parents=True, exist_ok=True)
            replacement = work / f"{i}.new"
            with replacement.open("xb") as stream:
                stream.write(content)
            backup = work / f"{i}.old" if target.exists() else None
            if backup is not None:
                shutil.copy2(target, backup)
                if check_current:
                    check_current(backup)
            prepared.append((target, replacement, backup))
        for i, (target, replacement, backup) in enumerate(prepared):
            if check_current:
                check_current(target)
            replacement.replace(target)
            published.append((target, backup, staged[i][1]))
        yield
    except BaseException:
        for target, backup, content in reversed(published):
            try:
                if check_current and (target.stat().st_size != len(content) or target.read_bytes() != content):
                    raise OSError("El borrador cambió durante la restauración")
                if backup is None:
                    target.unlink(missing_ok=True)
                else:
                    backup.replace(target)
            except OSError as exc:
                failures.append(exc)
        if failures:
            errors = ExceptionGroup("Errores al recuperar los borradores", failures)
            raise DatabaseError(f"No se pudo revertir la restauración. Se conservaron las copias en {work.name}") from errors
        raise
    finally:
        if not failures:
            with report_secondary_failure("No se pudo retirar la carpeta temporal de restauración."):
                shutil.rmtree(work)


def restore(base: Path, session_id: str, artifact_id: str, revision: int, drafts_dir: Path, *,
            commit_hashes: Callable[[dict[int, str]], None] | None = None) -> dict:
    """Copia los bytes de una revisión de vuelta a los borradores.

    Verifica cada hash antes de escribir y exige que todos los archivos de la
    revisión estén disponibles, para no dejar el artefacto a medias.
    """
    safe_id = _safe(artifact_id)
    with _lock:
        entry = (_read_index(base).get(session_id) or {}).get(safe_id)
        if entry is None:
            raise ValueError("El artefacto no tiene historial de versiones")
        match = next((item for item in entry.get("revisions", []) if item["revision"] == revision), None)
        if match is None:
            raise ValueError("La revisión pedida no existe")
        files = match.get("files", [])
        missing = [f for f in files if not f.get("available")]
        if missing or not files:
            raise ValueError("La revisión no conserva sus bytes; no se puede restaurar")
        version_dir = _content_root(base) / safe_id / str(revision)
        staged: list[tuple[Path, bytes, str]] = []
        hashes: dict[int, str] = {}
        for file in files:
            blob = version_dir / str(file["index"])
            if not blob.is_file():
                raise ValueError("La revisión perdió bytes en disco; no se puede restaurar")
            content = blob.read_bytes()
            if hashlib.sha256(content).hexdigest() != file["sha256"]:
                raise ValueError("La revisión está corrupta; no se puede restaurar")
            target = _confined(drafts_dir, str(file.get("path") or ""))
            if target is None:
                raise ValueError("La revisión apunta fuera del espacio de artefactos; no se puede restaurar")
            staged.append((target, content, str(file.get("path") or "")))
            hashes[int(file["index"])] = str(file["sha256"])
        with _restored_files(drafts_dir, staged):
            if commit_hashes is not None:
                commit_hashes(hashes)
        return {"restored": len(staged), "paths": [rel for _t, _c, rel in staged]}
