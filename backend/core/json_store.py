from __future__ import annotations

import json
import logging
import shutil
import threading
from collections.abc import Callable
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from typing import Any

from backend.core.exceptions import DatabaseError
from backend.utils.atomic_write import atomic_write_text

logger = logging.getLogger(__name__)

_legacy_migration_lock = threading.Lock()


_Document = dict[str, Any]


def _unique_keys(pairs: list[tuple[str, Any]]) -> _Document:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Clave duplicada en el catálogo")
    return result


def _read_catalog(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_keys)


def _check_stored_id(item: _Document, key: str | None, path: Path) -> None:
    identifier = item.get("id")
    if (
        not isinstance(identifier, (str, int)) or isinstance(identifier, bool)
        or not str(identifier).strip() or (key is not None and key != str(identifier))
    ):
        raise DatabaseError(f"Identificador de documento incompatible en {path}")
    if {"version", "schema_version", "schemaVersion"} & item.keys():
        raise DatabaseError(f"Versión de documento incompatible en {path}")


def _is_record(item: object) -> bool:
    return isinstance(item, dict)


def _items_from_raw(
    raw: Any,
    normalizer: Callable[[_Document], _Document],
    path: Path,
) -> dict[str, _Document]:
    def normalize_stored(item: _Document, key: str | None = None) -> _Document:
        _check_stored_id(item, key, path)
        normalized = normalizer(item)
        return {**item, **normalized}

    if isinstance(raw, list):
        items = map(normalize_stored, filter(_is_record, raw))
        indexed = {str(item["id"]): item for item in items if item.get("id") is not None}
    elif isinstance(raw, dict):
        indexed = {str(k): normalize_stored(item, str(k)) for k, item in raw.items() if isinstance(item, dict)}
    else:
        raise DatabaseError(f"Formato JSON incompatible en {path}")
    if len(indexed) == len(raw):
        return indexed
    raise DatabaseError(f"Formato JSON incompatible en {path}")


def _index_import(imported: list[_Document]) -> dict[str, _Document]:
    next_items = {str(item["id"]): item for item in imported}
    if len(next_items) != len(imported):
        raise DatabaseError("Identificadores duplicados en la importación")
    return next_items


def _read_items(path: Path, normalizer: Callable[[dict[str, Any]], dict[str, Any]]) -> dict[str, dict[str, Any]]:
    raw = _read_catalog(path)
    return _items_from_raw(raw, normalizer, path)


def _copy_item(item: dict[str, Any]) -> dict[str, Any]:
    return deepcopy(item)


def _migration_marker_path(target_path: Path) -> Path:
    return target_path.with_name(f".{target_path.name}.legacy-v1.done")


def migrate_legacy_json_store(
    target_path: str | Path,
    legacy_path: str | Path | None,
    normalizer: Callable[[dict[str, Any]], dict[str, Any]],
) -> None:
    if legacy_path is None:
        return

    target = Path(target_path)
    legacy = Path(legacy_path)
    if target.resolve() == legacy.resolve() or not legacy.exists():
        return

    marker = _migration_marker_path(target)
    with _legacy_migration_lock:
        if marker.exists():
            return

        try:
            legacy_items = _read_items(legacy, normalizer)
        except json.JSONDecodeError:
            logger.warning("JSON legacy corrupto en %s; se omite la migración", legacy)
            return
        except (KeyError, TypeError, ValueError, DatabaseError):
            logger.warning("Formato JSON legacy incompatible en %s; se omite la migración", legacy)
            return

        target_exists = target.exists()
        target_items: dict[str, dict[str, Any]] = {}
        if target_exists:
            try:
                target_items = _read_items(target, normalizer)
            except (KeyError, TypeError, ValueError, DatabaseError):
                logger.warning("No se pudo migrar el catálogo porque el destino es ilegible")
                return

        merged = dict(legacy_items)
        merged.update(target_items)
        if merged != target_items:
            atomic_write_text(
                target,
                json.dumps(merged, ensure_ascii=False, separators=(",", ":")),
            )

        atomic_write_text(marker, "version=1\n")


def backup_corrupt_file(path: Path) -> Path:
    timestamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    backup_path = path.with_name(f"{path.name}.corrupt.{timestamp}.bak")
    shutil.copy2(path, backup_path)
    return backup_path


class JsonDocumentStore:
    not_found_template = "Documento no encontrado: {id}"

    def __init__(
        self,
        db_path: str | Path,
        normalizer: Callable[[dict[str, Any]], dict[str, Any]],
        legacy_path: str | Path | None = None,
    ) -> None:
        self.db_path = Path(db_path)
        self._normalizer = normalizer
        self._lock = threading.RLock()
        self._items: dict[str, dict[str, Any]] = {}
        self._encoded_items: dict[str, str] = {}
        migrate_legacy_json_store(self.db_path, legacy_path, normalizer)
        self._load()

    def _load(self) -> None:
        with self._lock:
            try:
                raw = _read_catalog(self.db_path)
            except FileNotFoundError:
                self._items = {}
                self._encoded_items = {}
                return
            except ValueError as exc:
                raise self._backup_load_error("JSON corrupto") from exc

            try:
                self._items = _items_from_raw(raw, self._normalizer, self.db_path)
            except (DatabaseError, KeyError, TypeError, ValueError) as exc:
                raise self._backup_load_error("Formato JSON incompatible") from exc
            self._encoded_items = {}

    def _backup_load_error(self, problem: str) -> DatabaseError:
        try:
            backup_path = backup_corrupt_file(self.db_path)
        except OSError as exc:
            raise DatabaseError(f"{problem} en {self.db_path}; no se pudo crear el backup") from exc
        logger.error("%s en %s; backup creado en %s", problem, self.db_path, backup_path)
        return DatabaseError(f"{problem} en {self.db_path}; backup creado en {backup_path}")

    def _save(self, items: dict[str, dict[str, Any]]) -> None:
        encoded_items: dict[str, str] = {}
        for item_id, item in items.items():
            encoded = (
                self._encoded_items[item_id]
                if self._items.get(item_id) is item and item_id in self._encoded_items
                else json.dumps(item, ensure_ascii=False, separators=(",", ":"))
            )
            encoded_items[item_id] = encoded
        if (
            self._encoded_items
            and encoded_items == self._encoded_items
            and tuple(items) == tuple(self._items)
            and self.db_path.exists()
        ):
            return
        content = "{" + ",".join(
            f"{json.dumps(item_id, ensure_ascii=False)}:{encoded}"
            for item_id, encoded in encoded_items.items()
        ) + "}"
        atomic_write_text(self.db_path, content)
        self._encoded_items = encoded_items

    def count(self) -> int:
        with self._lock:
            return len(self._items)

    def get_all(self) -> list[_Document]:
        with self._lock:
            return [_copy_item(item) for item in self._items.values()]

    def get_many(self, item_ids: list[str]) -> list[dict[str, Any]]:  # allowlist: dict[str, Any]
        allowed = {str(item_id) for item_id in item_ids}
        with self._lock:
            return [_copy_item(item) for item_id, item in self._items.items() if item_id in allowed]

    def project_all(
        self,
        projector: Callable[[dict[str, Any]], dict[str, Any]],  # allowlist: dict[str, Any]
        predicate: Callable[[dict[str, Any]], bool] | None = None,  # allowlist: dict[str, Any]
    ) -> list[dict[str, Any]]:  # allowlist: dict[str, Any]
        with self._lock:
            return [
                deepcopy(projector(item))
                for item in self._items.values()
                if predicate is None or predicate(item)
            ]

    def get(self, item_id: str) -> dict[str, Any] | None:
        with self._lock:
            item = self._items.get(str(item_id))
            if item is None:
                return None
            return _copy_item(item)

    def _commit(self, normalized: dict[str, Any]) -> dict[str, Any]:
        item_id = str(normalized["id"])
        next_items = {**self._items, item_id: normalized}
        self._save(next_items)
        self._items = next_items
        return _copy_item(normalized)

    def insert(self, item: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            return self._commit(self._normalizer(deepcopy(item)))

    def update(self, item_id: str, item: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            key = str(item_id)
            if key not in self._items:
                raise KeyError(self.not_found_template.format(id=key))
            payload = deepcopy(item)
            payload["id"] = key
            normalized = self._normalizer(payload)
            return self._commit({**self._items[key], **normalized})

    def replace_all_counted(self, items: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            deleted_count = len(self._items)
            imported = [self._normalizer(deepcopy(item)) for item in items]
            next_items = _index_import(imported)
            self._save(next_items)
            self._items = next_items
            return [_copy_item(item) for item in imported], deleted_count

    def delete(self, item_id: str) -> bool:
        with self._lock:
            key = str(item_id)
            if key not in self._items:
                return False
            next_items = {k: v for k, v in self._items.items() if k != key}
            self._save(next_items)
            self._items = next_items
            return True

    def clear_all(self) -> int:
        with self._lock:
            count = len(self._items)
            self._save({})
            self._items = {}
            return count
