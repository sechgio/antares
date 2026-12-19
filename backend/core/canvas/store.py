from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import os
import re
import shutil
import stat
import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from backend.core.canvas.asset_publication import protect_canvas_asset_publication
from backend.core.canvas.models import (
    create_empty_document,
    duplicate_document,
    normalize_document,
    utc_now_iso,
)
from backend.core.exceptions import ResourceLockedError, UnsupportedFormatVersionError
from backend.utils.lazy import LazySingleton
from backend.utils.paths import resource_path, user_data_path
from backend.utils.secondary_errors import report_secondary_failure
from backend.utils.validators import _WINDOWS_RESERVED_NAMES, sanitizar_nombre

logger = logging.getLogger(__name__)

_MAX_HISTORY_ENTRY_BYTES = 8 * 1024 * 1024
MAX_CANVAS_DOCUMENT_BYTES = 16 * 1024 * 1024
MAX_CANVAS_HISTORY_BYTES = 64 * 1024 * 1024
_HISTORY_SPILL_SUFFIX = "_history.json"
DOCUMENT_SPILL_PREFIX = "document__"
HISTORY_SPILL_PREFIX = "history__"
_DELETE_STAGING_DIR = ".deletions"

_SPILL_RECOVER = "recover"
_SPILL_DISCARD = "discard"
_SPILL_UNKNOWN = "unknown"

_INVALID_STEM_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_SPILL_TMP_RE = re.compile(r"^(?P<spill>(?:document__|history__).+\.json)\.[0-9a-f]{32}\.tmp$")
_METADATA_PREFIX_RE = re.compile(
    r'\s*\{\s*"version"\s*:\s*[0-9]+\s*,\s*'
    r'"id"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*'
    r'"name"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*'
    r'"updatedAt"\s*:\s*"(?:[^"\\]|\\.)*"(?=\s*[,}])',
)
_FileSignature = tuple[int, int, int, int]


class CanvasDocumentTooLargeError(ValueError):
    pass


def encode_canvas_json(payload: object) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def canvas_json_size_bytes(payload: object) -> int:
    return len(encode_canvas_json(payload))


def _history_entry_size_ok(item: dict[str, Any]) -> bool:  # allowlist: dict[str, Any]
    return canvas_json_size_bytes(item) <= _MAX_HISTORY_ENTRY_BYTES


def _assemble_history(
    past: list[bytes],
    future: list[bytes],
    past_prefix: memoryview | None = None,
    future_prefix: memoryview | None = None,
) -> tuple[bytes, int, int]:
    parts: list[bytes | memoryview] = [b'{"past":[']

    def append_entries(prefix: memoryview | None, entries: list[bytes]) -> int:
        size = 0
        if prefix:
            parts.append(prefix)
            size = len(prefix)
        for entry in entries:
            if size:
                parts.append(b",")
                size += 1
            parts.append(entry)
            size += len(entry)
        return size

    past_size = append_entries(past_prefix, past)
    parts.append(b'],"future":[')
    future_size = append_entries(future_prefix, future)
    parts.append(b"]}")
    size = past_size + future_size + len(b'{"past":[],"future":[]}')
    if size > MAX_CANVAS_HISTORY_BYTES:
        raise ValueError(f"El historial Canvas excede el límite agregado de almacenamiento ({MAX_CANVAS_HISTORY_BYTES} bytes)")
    return b"".join(parts), past_size, future_size


def _write_atomic(path: Path, encoded: bytes) -> None:
    tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        with protect_canvas_asset_publication(encoded):
            with open(tmp, "wb") as f:
                f.write(encoded)
                f.flush()
                os.fsync(f.fileno())
            tmp.replace(path)
    except Exception:
        with report_secondary_failure("No se pudo limpiar la escritura temporal de Canvas."):
            tmp.unlink(missing_ok=True)
        raise


def _file_signature(path: Path) -> _FileSignature | None:
    try:
        info = path.stat()
    except FileNotFoundError:
        return None
    return (info.st_mtime_ns, info.st_ctime_ns, info.st_size, info.st_ino)


def _sidecar_identity(info: os.stat_result) -> _FileSignature:
    return (info.st_dev, info.st_ino, info.st_mtime_ns, info.st_size)


def _require_delete_directory(path: Path) -> None:
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise NotADirectoryError(path)


def _spill_owner(name: str) -> str | None:
    temp = _SPILL_TMP_RE.fullmatch(name)
    filename = temp.group("spill") if temp else name
    normalized = os.path.normcase(filename)
    if normalized == "pending-assets.json" or not normalized.endswith(".json"):
        return None
    stem = filename[:-5]
    for prefix in (DOCUMENT_SPILL_PREFIX, HISTORY_SPILL_PREFIX):
        if stem.startswith(prefix):
            return stem.removeprefix(prefix)
    return stem.removesuffix("_history")

_store_singleton = LazySingleton(lambda docs_dir=None: CanvasStore(docs_dir))


def _default_docs_dir() -> Path:
    return user_data_path("canvas/documents")


def _legacy_docs_dir() -> Path:
    return resource_path("data/canvas/documents")


def get_canvas_store(docs_dir: str | Path | None = None) -> CanvasStore:
    return _store_singleton.get(docs_dir)


def migrate_legacy_canvas_documents(*, source: Path, dest: Path) -> int:
    if not source.is_dir():
        return 0
    try:
        if source.resolve() == dest.resolve():
            return 0
    except OSError:
        if source == dest:
            return 0

    dest.mkdir(parents=True, exist_ok=True)
    copied = 0
    for path in source.glob("*.json"):
        target = dest / path.name
        if target.exists():
            continue
        try:
            shutil.copy2(path, target)
            copied += 1
        except OSError:
            logging.getLogger(__name__).warning("No se pudo copiar un documento de Canvas. Se conserva el original.")
            continue
    return copied


def _meta_from_dict(raw: dict[str, Any]) -> tuple[str, str, str]:  # allowlist: dict[str, Any]
    return (
        str(raw.get("name") or "Sin título"),
        str(raw.get("updatedAt") or ""),
        str(raw.get("id") or ""),
    )


def _extract_doc_meta(path: Path, size: int) -> tuple[str, str, str] | None:
    try:
        if size >= 65536:
            with path.open("r", encoding="utf-8") as f:
                prefix = _METADATA_PREFIX_RE.match(f.read(8192))
            if prefix is not None:
                return _meta_from_dict(json.loads(prefix[0] + "}"))
        raw = json.loads(path.read_text(encoding="utf-8"))
        return _meta_from_dict(raw) if isinstance(raw, dict) else None
    except (json.JSONDecodeError, UnicodeDecodeError, TypeError, ValueError) as exc:
        logger.warning("Skipping unreadable canvas document %s: %s", path, exc)
        return None


@dataclass
class _DocumentLockEntry:
    lock: threading.RLock = field(default_factory=threading.RLock)
    users: int = 0


class CanvasStore:
    def __init__(
        self,
        docs_dir: str | Path | None = None,
        *,
        migrate_legacy: bool | None = None,
    ) -> None:
        using_default = docs_dir is None
        self.docs_dir = Path(docs_dir) if docs_dir is not None else _default_docs_dir()
        self.history_dir = (self.docs_dir.parent / "history") if using_default else (self.docs_dir / "history")
        self.spill_dir = (self.docs_dir.parent / "spill") if using_default else (self.docs_dir / "spill")
        self._doc_locks: dict[str, _DocumentLockEntry] = {}
        self._recovery_locks: dict[str, _DocumentLockEntry] = {}
        self._doc_locks_guard = threading.Lock()
        self._index_lock = threading.RLock()
        self.docs_dir.mkdir(parents=True, exist_ok=True)
        self.history_dir.mkdir(parents=True, exist_ok=True)
        should_migrate = migrate_legacy if migrate_legacy is not None else using_default
        if should_migrate:
            migrate_legacy_canvas_documents(source=_legacy_docs_dir(), dest=self.docs_dir)
        self._index_stems: set[str] | None = None
        self._index_signatures: dict[str, _FileSignature] | None = None
        self._metadata_cache: dict[str, tuple[str, str, str]] = {}
        self._inner_id_index: dict[str, Path] = {}
        self._listing_cache: list[dict[str, str]] = []
        self._history_digests: dict[str, str] = {}
        self._history_signatures: dict[str, _FileSignature] = {}
        self._history_layouts: dict[str, tuple[str, int, int, int, int, tuple[int, ...], tuple[int, ...]]] = {}
        self._blocked_history: dict[Path, _FileSignature | None] = {}
        self._recover_startup_spills()
        self._cleanup_orphan_tmp_files()

    def _safe_stem(self, doc_id: str) -> str:
        safe = Path(doc_id).name
        stem = safe.split(".")[0].upper()
        if (
            safe != doc_id
            or ".." in doc_id
            or _INVALID_STEM_CHARS.search(doc_id)
            or not doc_id
            or doc_id != doc_id.rstrip(" .")
            or stem in _WINDOWS_RESERVED_NAMES
        ):
            raise ValueError(f"Invalid document id: {doc_id}")
        return safe

    def _doc_lock(self, doc_id: str) -> contextlib.AbstractContextManager[None]:
        return self._lock_id(self._doc_locks, self._safe_stem(doc_id))

    def _recovery_lock(self, doc_id: str) -> contextlib.AbstractContextManager[None]:
        return self._lock_id(self._recovery_locks, os.path.normcase(self._spill_id(doc_id)))

    @contextlib.contextmanager
    def _lock_id(self, locks: dict[str, _DocumentLockEntry], stem: str) -> Iterator[None]:
        with self._doc_locks_guard:
            entry = locks.get(stem)
            if entry is None:
                entry = _DocumentLockEntry()
                locks[stem] = entry
            entry.users += 1
        acquired = False
        try:
            entry.lock.acquire()
            acquired = True
            yield
        finally:
            if acquired:
                entry.lock.release()
            with self._doc_locks_guard:
                entry.users -= 1
                if entry.users == 0 and locks.get(stem) is entry:
                    locks.pop(stem)

    def _path_for(self, doc_id: str) -> Path:
        return self.docs_dir / f"{self._safe_stem(doc_id)}.json"

    def _history_path_for(self, doc_id: str) -> Path:
        return self.history_dir / f"{self._safe_stem(doc_id)}_history.json"

    @staticmethod
    def _spill_id(doc_id: str) -> str:
        return sanitizar_nombre(Path(doc_id).name) or "unknown"

    @staticmethod
    def _spill_comparison(spill_path: Path, target: Path) -> str:
        try:
            if not target.exists():
                return _SPILL_RECOVER
            if spill_path.stat().st_mtime_ns > target.stat().st_mtime_ns:
                return _SPILL_RECOVER
            return _SPILL_DISCARD
        except OSError as exc:
            logger.warning("Could not compare canvas spill %s with %s: %s", spill_path, target, exc)
            return _SPILL_UNKNOWN

    def _load_recoverable_spill(self, spill_path: Path, target: Path, kind: str) -> dict[str, Any] | None:  # allowlist: dict[str, Any]
        outcome = self._spill_comparison(spill_path, target)
        if outcome == _SPILL_UNKNOWN:
            return None
        if outcome == _SPILL_DISCARD:
            spill_path.unlink(missing_ok=True)
            return None
        raw = json.loads(spill_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            raise ValueError(f"{kind} spill must be an object")
        return raw

    def _document_spill_target(self, doc_id: str) -> Path:
        target = self._path_for(doc_id)
        try:
            target.lstat()
        except FileNotFoundError:
            return self._find_path_by_inner_id(doc_id) or target
        return target

    def _recover_document_spill(self, spill_path: Path) -> None:
        doc_id = spill_path.stem.removeprefix(DOCUMENT_SPILL_PREFIX)
        try:
            raw = self._load_recoverable_spill(spill_path, self._document_spill_target(doc_id), "document")
            if raw is None:
                return
            document = normalize_document(raw)
            document["id"] = doc_id
            self.save(document, touch=False)
            spill_path.unlink(missing_ok=True)
            logger.info("Recovered canvas document spill: %s", spill_path)
        except (OSError, TypeError, ValueError) as exc:
            logger.warning("Could not recover canvas document spill %s: %s", spill_path, exc)

    def _recover_history_spill(self, spill_path: Path) -> None:
        doc_id = spill_path.name.removeprefix(HISTORY_SPILL_PREFIX).removesuffix(".json")
        if doc_id == spill_path.stem:
            doc_id = spill_path.name.removesuffix(_HISTORY_SPILL_SUFFIX)
        try:
            raw = self._load_recoverable_spill(spill_path, self._history_path_for(doc_id), "history")
            if raw is None:
                return
            past = self._history_entries(raw.get("past"))
            future = self._history_entries(raw.get("future"))
            self.save_history(doc_id, past, future)
            spill_path.unlink(missing_ok=True)
            logger.info("Recovered canvas history spill: %s", spill_path)
        except (OSError, TypeError, ValueError) as exc:
            logger.warning("Could not recover canvas history spill %s: %s", spill_path, exc)

    @staticmethod
    def _history_entries(value: object) -> list[dict[str, Any]]:  # allowlist: dict[str, Any]
        if not isinstance(value, list):
            return []
        return [item for item in value if isinstance(item, dict)]

    def _recover_startup_spills(self) -> None:
        root = self.spill_dir / _DELETE_STAGING_DIR
        blocked: set[Path] = set()
        try:
            _require_delete_directory(root)
            for transaction in root.iterdir():
                blocked.update(self._try_finish_delete(transaction))
        except FileNotFoundError:
            pass
        except OSError as exc:
            logger.warning("Canvas spill recovery deferred: %s", exc)
            return
        self._recover_pending_spills(blocked)

    def _try_finish_delete(self, transaction: Path, files: dict[str, _FileSignature] | None = None) -> set[Path]:
        try:
            blocked = self._finish_delete(transaction, files)
        except (OSError, ValueError) as exc:
            logger.warning("Could not settle Canvas deletion for %s: %s", transaction.name, exc)
            blocked = set(self._spills_for_delete(transaction.name))
            history = self.history_dir / f"{transaction.name}{_HISTORY_SPILL_SUFFIX}"
            self._blocked_history.setdefault(history, None)
            blocked.add(history)
        return blocked

    def _finish_delete(self, transaction: Path, files: dict[str, _FileSignature] | None = None) -> set[Path]:
        try:
            _require_delete_directory(transaction)
        except FileNotFoundError:
            return set()
        doc_id = self._safe_stem(transaction.name)
        marker = transaction / "document"
        journal = transaction / "sidecars.json"
        try:
            marker.lstat()
        except FileNotFoundError:
            pass
        else:
            recorded = files if files is not None else self._read_delete_journal(journal)
            blocked = self._discard_deleted_sidecars(doc_id, recorded)
            if blocked:
                return blocked
        try:
            marker.unlink(missing_ok=True)
            journal.unlink(missing_ok=True)
            for temp in transaction.glob("sidecars.json.*.tmp"):
                temp.unlink(missing_ok=True)
            transaction.rmdir()
        except OSError as exc:
            logger.warning("Could not remove Canvas deletion journal for %s: %s", doc_id, exc)
        return set()

    def _sidecar_from_journal(self, doc_id: str, name: str) -> Path:
        if name == "history":
            return self._history_path_for(doc_id)
        if Path(name).name != name or not self._spill_matches_delete(name, self._spill_owners(doc_id)):
            raise ValueError("Invalid Canvas recovery filename in deletion journal")
        return self.spill_dir / name

    @staticmethod
    def _read_delete_journal(journal: Path) -> dict[str, _FileSignature]:
        if not stat.S_ISREG(journal.lstat().st_mode):
            raise ValueError("Invalid Canvas deletion journal file")
        data: object = json.loads(journal.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Invalid Canvas deletion journal")
        files: dict[str, _FileSignature] = {}
        for name, signature in data.items():
            if not isinstance(signature, list) or len(signature) != 4 or any(type(value) is not int for value in signature):
                raise ValueError("Invalid Canvas deletion journal entry")
            files[name] = (signature[0], signature[1], signature[2], signature[3])
        return files

    def _discard_deleted_sidecars(self, doc_id: str, files: dict[str, _FileSignature]) -> set[Path]:
        blocked: set[Path] = set()
        for name, signature in files.items():
            path = self._sidecar_from_journal(doc_id, name)
            try:
                if _sidecar_identity(path.lstat()) == signature:
                    path.unlink(missing_ok=True)
            except FileNotFoundError:
                pass
            except OSError:
                blocked.add(path)
                if name == "history":
                    self._blocked_history[path] = signature
                continue
            self._blocked_history.pop(path, None)
        return blocked

    def _spill_owners(self, doc_id: str) -> set[str]:
        return {os.path.normcase(doc_id), os.path.normcase(self._spill_id(doc_id))}

    @staticmethod
    def _spill_matches_delete(name: str, owners: set[str]) -> bool:
        owner = _spill_owner(name)
        return owner is not None and os.path.normcase(owner) in owners

    def _spills_for_delete(self, doc_id: str) -> list[Path]:
        owners = self._spill_owners(doc_id)
        try:
            with os.scandir(self.spill_dir) as entries:
                return [Path(entry.path) for entry in entries if self._spill_matches_delete(entry.name, owners)]
        except FileNotFoundError:
            return []

    def _delete_sidecar_signatures(self, doc_id: str) -> dict[str, _FileSignature]:
        files = {path.name: path for path in self._spills_for_delete(doc_id)}
        files["history"] = self._history_path_for(doc_id)
        result = {}
        for name, path in files.items():
            try:
                info = path.lstat()
            except FileNotFoundError:
                continue
            if not stat.S_ISDIR(info.st_mode):
                result[name] = _sidecar_identity(info)
        return result

    @contextlib.contextmanager
    def _stage_delete(self, doc_id: str) -> Iterator[Path | None]:
        root = self.spill_dir / _DELETE_STAGING_DIR
        transaction = root / doc_id
        try:
            _require_delete_directory(root)
        except FileNotFoundError:
            pass
        else:
            if transaction.exists() and self._finish_delete(transaction):
                raise ResourceLockedError("No se pudo limpiar la recuperación de Canvas")
        files = self._delete_sidecar_signatures(doc_id)
        if not files:
            yield None
            return
        transaction.mkdir(parents=True)
        try:
            _write_atomic(transaction / "sidecars.json", encode_canvas_json(files))
            yield transaction / "document"
        except OSError:
            self._try_finish_delete(transaction, files)
            raise
        else:
            self._try_finish_delete(transaction, files)

    @staticmethod
    def _spill_promotion_target(tmp_path: Path, blocked: set[Path]) -> Path | None:
        match = _SPILL_TMP_RE.fullmatch(tmp_path.name)
        if match is None:
            return None
        target = tmp_path.with_name(match.group("spill"))
        return target if target not in blocked else None

    def _recover_pending_spills(self, blocked: set[Path]) -> None:
        spill_dir = self.spill_dir
        if not spill_dir.is_dir():
            return
        for tmp_path in sorted(
            set(spill_dir.glob("*.json.*.tmp")) - blocked,
            key=lambda path: (_file_signature(path) or (0, 0, 0, 0))[0],
        ):
            final_path = self._spill_promotion_target(tmp_path, blocked)
            if final_path is None:
                continue
            try:
                raw = json.loads(tmp_path.read_text(encoding="utf-8"))
                if not isinstance(raw, dict):
                    raise ValueError("canvas spill must be an object")
                if final_path.name.startswith(DOCUMENT_SPILL_PREFIX):
                    normalize_document(raw)
            except OSError as exc:
                logger.warning("Could not read interrupted canvas spill %s: %s", tmp_path, exc)
                continue
            except (json.JSONDecodeError, UnicodeDecodeError, TypeError, ValueError) as exc:
                logger.warning("Could not recover interrupted canvas spill %s: %s", tmp_path, exc)
                with report_secondary_failure("No se pudo retirar un archivo temporal de Canvas."):
                    tmp_path.unlink(missing_ok=True)
                continue

            try:
                if final_path.exists() and final_path.stat().st_mtime_ns > tmp_path.stat().st_mtime_ns:
                    tmp_path.unlink(missing_ok=True)
                else:
                    tmp_path.replace(final_path)
            except OSError as exc:
                logger.warning("Could not promote interrupted canvas spill %s: %s", tmp_path, exc)

        for spill_path in sorted(set(spill_dir.glob("*.json")) - blocked):
            if spill_path.name == "pending-assets.json":
                continue
            if spill_path.name.startswith(HISTORY_SPILL_PREFIX) or (
                not spill_path.name.startswith(DOCUMENT_SPILL_PREFIX)
                and spill_path.name.endswith(_HISTORY_SPILL_SUFFIX)
            ):
                self._recover_history_spill(spill_path)
            else:
                self._recover_document_spill(spill_path)

    def _cleanup_orphan_tmp_files(self) -> None:
        spill_dir = self.spill_dir
        directories = (self.docs_dir, self.history_dir, spill_dir)
        for directory in directories:
            for tmp_path in directory.glob("*.tmp"):
                if directory == spill_dir and _SPILL_TMP_RE.fullmatch(tmp_path.name):
                    continue
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError as exc:
                    logger.warning("Could not remove stale canvas tmp %s: %s", tmp_path, exc)

    def _rebuild_index_if_stale(self) -> None:
        paths: list[Path] = []
        current_signatures: dict[str, _FileSignature] = {}
        for path in self.docs_dir.glob("*.json"):
            signature = _file_signature(path)
            if signature is None:
                continue
            paths.append(path)
            current_signatures[path.stem] = signature
        if self._index_signatures == current_signatures:
            return
        previous_signatures = self._index_signatures or {}
        current_metadata: dict[str, tuple[str, str, str]] = {}
        self._inner_id_index = {}
        self._listing_cache = []
        for path in sorted(paths):
            doc_id = path.stem
            meta = self._metadata_cache.get(doc_id)
            signature = current_signatures[doc_id]
            if meta is None or previous_signatures.get(doc_id) != signature:
                _, _, size, _ = signature
                try:
                    meta = _extract_doc_meta(path, size)
                except OSError as exc:
                    logger.warning("Skipping unreadable canvas document %s: %s", path, exc)
                    current_signatures.pop(doc_id)
                    continue
            if meta is None:
                continue
            current_metadata[doc_id] = meta
            doc_name, updated_at, inner_id = meta
            if inner_id:
                self._inner_id_index[inner_id] = path
            self._listing_cache.append({"id": doc_id, "name": doc_name, "updatedAt": updated_at})
        self._index_stems = set(current_signatures)
        self._index_signatures = current_signatures
        self._metadata_cache = current_metadata

    def _find_path_by_inner_id(self, doc_id: str) -> Path | None:
        with self._index_lock:
            self._rebuild_index_if_stale()
            return self._inner_id_index.get(doc_id)

    def list_documents(self) -> list[dict[str, str]]:
        with self._index_lock:
            self._rebuild_index_if_stale()
            return list(self._listing_cache)

    def get(self, doc_id: str) -> dict[str, Any] | None:  # allowlist: dict[str, Any]
        path = self._path_for(str(doc_id))
        if not path.exists():
            fallback = self._find_path_by_inner_id(str(doc_id))
            if fallback is None:
                return None
            path = fallback
        with self._doc_lock(path.stem):
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
                logger.warning("Could not read canvas document %s: %s", path, exc)
                return None
            if not isinstance(raw, dict):
                logger.warning("Canvas document %s is not a JSON object; treating as unreadable", path)
                return None
            try:
                doc = normalize_document(raw)
            except UnsupportedFormatVersionError:
                raise
            except (TypeError, ValueError) as exc:
                logger.warning("Could not normalize canvas document %s: %s", path, exc)
                return None
            if doc["id"] != path.stem:
                doc["id"] = path.stem
            return doc

    def confirms_document_absent(self, doc_id: str) -> bool:
        path = self._path_for(doc_id)
        with self._index_lock:
            try:
                path.lstat()
            except FileNotFoundError:
                signatures = self._index_signatures
                if signatures is None or any(meta[2] == doc_id for meta in self._metadata_cache.values()):
                    return False
                try:
                    return all(
                        candidate.stem in signatures and _file_signature(candidate) == signatures[candidate.stem]
                        for candidate in self.docs_dir.iterdir()
                        if candidate.match("*.json")
                    )
                except OSError:
                    return False
            except OSError:
                return False
            return False

    def _normalize_history_item(self, item: dict[str, Any]) -> dict[str, Any]:  # allowlist: dict[str, Any]
        if isinstance(item, dict) and item.get("type") == "diff":
            return item
        return normalize_document(item)

    def _select_encoded_history_entries(
        self,
        items: list[dict[str, Any]],  # allowlist: dict[str, Any]
        max_history: int,
        doc_id: str,
    ) -> list[bytes]:
        selected: list[bytes] = []
        for d in items[-max_history:]:
            if not isinstance(d, dict):
                continue
            encoded = encode_canvas_json(self._normalize_history_item(d))
            if len(encoded) > _MAX_HISTORY_ENTRY_BYTES:
                logger.warning("Dropping oversized canvas history entry for %s", doc_id)
                continue
            selected.append(encoded)
        return selected

    def _current_history_file(self, path: Path) -> Path:
        if path in self._blocked_history:
            discarded = self._blocked_history[path]
            if discarded is None or _sidecar_identity(path.lstat()) == discarded:
                raise FileNotFoundError(path)
            self._blocked_history.pop(path)
        return path

    def get_history(self, doc_id: str) -> dict[str, list[dict[str, Any]]]:  # allowlist: dict[str, Any]
        with self._doc_lock(str(doc_id)):
            path = self._history_path_for(str(doc_id))
            if not path.exists():
                return {"past": [], "future": []}
            try:
                raw = json.loads(self._current_history_file(path).read_text(encoding="utf-8"))
                if not isinstance(raw, dict):
                    return {"past": [], "future": []}
                past = [
                    self._normalize_history_item(item)
                    for item in self._history_entries(raw.get("past"))
                    if _history_entry_size_ok(item)
                ]
                future = [
                    self._normalize_history_item(item)
                    for item in self._history_entries(raw.get("future"))
                    if _history_entry_size_ok(item)
                ]
                return {"past": past, "future": future}
            except (OSError, json.JSONDecodeError, TypeError, ValueError) as exc:
                logger.warning("Could not read canvas history for %s: %s", doc_id, exc)
                return {"past": [], "future": []}

    def save_history(
        self,
        doc_id: str,
        past: list[dict[str, Any]],  # allowlist: dict[str, Any]
        future: list[dict[str, Any]],  # allowlist: dict[str, Any]
        max_history: int = 30,
    ) -> bool:
        with self._doc_lock(str(doc_id)):
            path = self._history_path_for(str(doc_id))
            self.history_dir.mkdir(parents=True, exist_ok=True)
            try:
                encoded_past = self._select_encoded_history_entries(past, max_history, str(doc_id))
                encoded_future = self._select_encoded_history_entries(future, max_history, str(doc_id))
            except (TypeError, ValueError, UnicodeError) as exc:
                raise ValueError("El historial Canvas contiene datos no serializables") from exc
            encoded, past_size, future_size = _assemble_history(encoded_past, encoded_future)
            digest = hashlib.sha256(encoded).hexdigest()
            if self.get_history_digest(str(doc_id)) == digest:
                return True
            _write_atomic(path, encoded)
            self._blocked_history.pop(path, None)
            self._history_digests[str(doc_id)] = digest
            self._history_layouts[str(doc_id)] = (
                digest,
                len(encoded_past),
                past_size,
                len(encoded_future),
                future_size,
                tuple(len(e) for e in encoded_past),
                tuple(len(e) for e in encoded_future),
            )
            signature = _file_signature(path)
            if signature is None:
                self._history_signatures.pop(str(doc_id), None)
            else:
                self._history_signatures[str(doc_id)] = signature
            return True

    def get_history_digest(self, doc_id: str) -> str | None:
        with self._doc_lock(str(doc_id)):
            path = self._history_path_for(str(doc_id))
            try:
                signature = _file_signature(self._current_history_file(path))
                if signature is None:
                    raise FileNotFoundError(path)
                cached = self._history_digests.get(str(doc_id))
                if cached is not None and self._history_signatures.get(str(doc_id)) == signature:
                    return cached
                encoded = path.read_bytes()
            except OSError:
                self._history_digests.pop(str(doc_id), None)
                self._history_signatures.pop(str(doc_id), None)
                self._history_layouts.pop(str(doc_id), None)
                return None
            digest = hashlib.sha256(encoded).hexdigest()
            self._history_digests[str(doc_id)] = digest
            self._history_signatures[str(doc_id)] = signature
            return digest

    def _encode_history_delta_incremental(
        self,
        raw: bytes,
        *,
        past_prefix: int,
        past_suffix: list[dict[str, Any]],  # allowlist: dict[str, Any]
        future_prefix: int,
        future_suffix: list[dict[str, Any]],  # allowlist: dict[str, Any]
        max_history: int,
        doc_id: str,
        base_digest: str,
    ) -> tuple[bytes, tuple[int, int, int, int, tuple[int, ...], tuple[int, ...]]] | None:
        """Encode a delta reusing the certified-unchanged prefix bytes verbatim.

        Applies when the layout recorded at our last write matches ``base_digest`` and
        both prefixes cover their entire arrays (the dominant append case), including
        appends at the retention cap that drop the oldest entries; any other shape
        returns None so the caller re-encodes in full.
        """
        layout = self._history_layouts.get(doc_id)
        if layout is None or layout[0] != base_digest:
            return None
        _, past_count, past_blen, future_count, future_blen, past_lens, future_lens = layout
        if past_prefix != past_count or future_prefix != future_count:
            return None
        past_drop = max(0, past_count + len(past_suffix) - max_history)
        future_drop = max(0, future_count + len(future_suffix) - max_history)
        if past_drop > len(past_lens) or future_drop > len(future_lens):
            return None
        try:
            encoded_past_suffix = self._select_encoded_history_entries(past_suffix, max_history, doc_id)
            encoded_future_suffix = self._select_encoded_history_entries(future_suffix, max_history, doc_id)
        except (TypeError, ValueError, UnicodeError) as exc:
            raise ValueError("El historial Canvas contiene datos no serializables") from exc
        head = len(b'{"past":[')
        past_offset = sum(past_lens[:past_drop]) + past_drop
        future_offset = sum(future_lens[:future_drop]) + future_drop
        view = memoryview(raw)
        past_region = view[head + past_offset:head + past_blen]
        future_head = head + past_blen + len(b'],"future":[')
        future_region = view[future_head + future_offset:future_head + future_blen]
        if len(raw) != future_head + future_blen + len(b"]}"):
            return None
        encoded, past_size, future_size = _assemble_history(
            encoded_past_suffix, encoded_future_suffix, past_region, future_region,
        )
        kept_past_lens = past_lens[past_drop:]
        kept_future_lens = future_lens[future_drop:]
        new_layout = (
            len(kept_past_lens) + len(encoded_past_suffix),
            past_size,
            len(kept_future_lens) + len(encoded_future_suffix),
            future_size,
            (*kept_past_lens, *(len(e) for e in encoded_past_suffix)),
            (*kept_future_lens, *(len(e) for e in encoded_future_suffix)),
        )
        return encoded, new_layout

    def save_history_delta(
        self,
        doc_id: str,
        *,
        past_prefix: int,
        past_suffix: list[dict[str, Any]],  # allowlist: dict[str, Any]
        future_prefix: int,
        future_suffix: list[dict[str, Any]],  # allowlist: dict[str, Any]
        base_digest: str,
        max_history: int = 30,
    ) -> bool:
        with self._doc_lock(str(doc_id)):
            path = self._history_path_for(str(doc_id))
            try:
                raw = self._current_history_file(path).read_bytes()
            except OSError as exc:
                raise ValueError("La base del historial Canvas cambió") from exc
            if not base_digest or hashlib.sha256(raw).hexdigest() != base_digest:
                raise ValueError("La base del historial Canvas cambió")
            incremental = self._encode_history_delta_incremental(
                raw,
                past_prefix=past_prefix,
                past_suffix=past_suffix,
                future_prefix=future_prefix,
                future_suffix=future_suffix,
                max_history=max_history,
                doc_id=str(doc_id),
                base_digest=base_digest,
            )
            if incremental is None:
                del raw
                current = self.get_history(str(doc_id))
                current_past = current["past"]
                current_future = current["future"]
                if not 0 <= past_prefix <= len(current_past) or not 0 <= future_prefix <= len(current_future):
                    raise ValueError("El prefijo del historial Canvas no coincide")
                return self.save_history(
                    str(doc_id),
                    [*current_past[:past_prefix], *past_suffix],
                    [*current_future[:future_prefix], *future_suffix],
                    max_history=max_history,
                )
            encoded, new_layout = incremental
            if encoded == raw:
                return True
            digest = hashlib.sha256(encoded).hexdigest()
            self.history_dir.mkdir(parents=True, exist_ok=True)
            _write_atomic(path, encoded)
            self._history_digests[str(doc_id)] = digest
            self._history_layouts[str(doc_id)] = (digest, *new_layout)
            signature = _file_signature(path)
            if signature is None:
                self._history_signatures.pop(str(doc_id), None)
            else:
                self._history_signatures[str(doc_id)] = signature
            return True

    def save(
        self,
        document: dict[str, Any],  # allowlist: dict[str, Any]
        *,
        touch: bool = True,
        expected_updated_at: str | None = None,
    ) -> dict[str, Any]:  # allowlist: dict[str, Any]
        doc = normalize_document(document)
        if touch:
            doc["updatedAt"] = utc_now_iso()
        with self._doc_lock(doc["id"]):
            if expected_updated_at is not None:
                current = self.get(doc["id"])
                if (current["updatedAt"] if current else "") != expected_updated_at:
                    raise ResourceLockedError("El documento Canvas cambió durante la sincronización")
            path = self._path_for(doc["id"])
            self.docs_dir.mkdir(parents=True, exist_ok=True)
            try:
                encoded = encode_canvas_json(doc)
            except (TypeError, ValueError, UnicodeError) as exc:
                raise ValueError("El documento Canvas contiene datos no serializables") from exc
            if len(encoded) > MAX_CANVAS_DOCUMENT_BYTES:
                raise CanvasDocumentTooLargeError(
                    f"El documento Canvas excede el límite de almacenamiento ({MAX_CANVAS_DOCUMENT_BYTES} bytes)",
                )
            with self._index_lock:
                self._write_document(path, encoded)
                self._refresh_index_entry(doc, path)
            return doc

    def _write_document(self, path: Path, encoded: bytes) -> None:
        orphan = None
        try:
            path.lstat()
        except FileNotFoundError:
            orphan = self._find_path_by_inner_id(path.stem)
        _write_atomic(path, encoded)
        if orphan is not None and orphan != path:
            orphan_stem = orphan.stem
            canonical_stem = path.stem
            if any(
                stem != orphan_stem and meta[2] == canonical_stem
                for stem, meta in self._metadata_cache.items()
            ):
                return
            orphan.unlink(missing_ok=True)
            self._drop_index_entry(orphan_stem)

    def create(self, *, name: str = "Sin título") -> dict[str, Any]:  # allowlist: dict[str, Any]
        return self.save(create_empty_document(name=name))

    def delete(self, doc_id: str) -> bool:
        path = self._path_for(str(doc_id))
        safe_id = path.stem
        with self._recovery_lock(safe_id), self._doc_lock(safe_id), self._stage_delete(safe_id) as marker:
            deleted = self._commit_delete(path, marker)
            self._history_digests.pop(safe_id, None)
            self._history_signatures.pop(safe_id, None)
            self._history_layouts.pop(safe_id, None)
            return deleted

    def _commit_delete(self, path: Path, marker: Path | None) -> bool:
        with self._index_lock:
            try:
                if marker is None:
                    path.unlink()
                else:
                    if stat.S_ISDIR(path.lstat().st_mode):
                        raise IsADirectoryError(path)
                    path.replace(marker)
            except FileNotFoundError:
                if marker is not None:
                    marker.touch(exist_ok=False)
                return False
            self._drop_index_entry(path.stem)
            return True

    def _refresh_index_entry(self, doc: dict[str, Any], path: Path) -> None:  # allowlist: dict[str, Any]
        with self._index_lock:
            if self._index_stems is None:
                return
            stem = path.stem
            inner_id = str(doc.get("id") or "")
            self._metadata_cache[stem] = _meta_from_dict(doc)
            self._inner_id_index = {k: v for k, v in self._inner_id_index.items() if v != path}
            self._index_stems.add(stem)
            if self._index_signatures is not None:
                signature = _file_signature(path)
                if signature is None:
                    self._index_signatures.pop(stem, None)
                else:
                    self._index_signatures[stem] = signature
            if inner_id:
                self._inner_id_index[inner_id] = path
            entry = {"id": stem, "name": str(doc.get("name") or "Sin título"), "updatedAt": str(doc.get("updatedAt") or "")}
            self._listing_cache = [item for item in self._listing_cache if item["id"] != stem]
            self._listing_cache.append(entry)

    def _drop_index_entry(self, stem: str) -> None:
        with self._index_lock:
            if self._index_stems is None:
                return
            self._index_stems.discard(stem)
            self._metadata_cache.pop(stem, None)
            if self._index_signatures is not None:
                self._index_signatures.pop(stem, None)
            self._inner_id_index = {k: v for k, v in self._inner_id_index.items() if v.stem != stem}
            self._listing_cache = [item for item in self._listing_cache if item["id"] != stem]

    def duplicate(self, doc_id: str, *, name: str | None = None) -> dict[str, Any]:  # allowlist: dict[str, Any]
        source = self.get(doc_id)
        if source is None:
            msg = f"Document not found: {doc_id}"
            raise ValueError(msg)
        existing = {item["name"] for item in self.list_documents()}
        return self.save(duplicate_document(source, name=name, existing_names=existing))
