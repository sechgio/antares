from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any, Generic, TypeVar

from backend.core.exceptions import DatabaseError
from backend.utils.atomic_write import atomic_write_json

logger = logging.getLogger(__name__)

T = TypeVar("T")


class JsonConfigStore(Generic[T]):
    def __init__(
        self,
        path_fn: Callable[[], Path],
        *,
        default: Callable[[], T],
        parse: Callable[[Any], T | None],
        serialize: Callable[[T], Any],
        label: str,
        cached: bool = True,
        strict: bool = False,
    ) -> None:
        self._path_fn = path_fn
        self._default = default
        self._parse = parse
        self._serialize = serialize
        self._label = label
        self._cached = cached
        self._strict = strict
        self._lock = threading.RLock()
        self._cache: tuple[Path, T] | None = None

    def _read(self, path: Path) -> T:
        try:
            with open(path, encoding="utf-8") as f:
                return self._parse_checked(json.load(f))
        except FileNotFoundError:
            return self._default()
        except (ValueError, OSError) as exc:
            return self._read_failure(exc)

    def _parse_checked(self, data: Any) -> T:
        parsed = self._parse(data)
        if parsed is None:
            raise ValueError(f"Formato incompatible de {self._label}")
        return parsed

    def _read_failure(self, exc: ValueError | OSError) -> T:
        if self._strict:
            raise DatabaseError(f"No se pudo leer {self._label}: formato incompatible o inaccesible") from exc
        logger.warning("Error leyendo %s, usando defaults: %s", self._label, exc)
        return self._default()

    def _cache_value(self, path: Path, value: T) -> None:
        if self._cached:
            self._cache = (path, deepcopy(value))

    def load(self) -> T:
        with self._lock:
            path = self._path_fn()
            if self._cached and self._cache is not None and self._cache[0] == path:
                return deepcopy(self._cache[1])
            value = self._read(path)
            self._cache_value(path, value)
            return deepcopy(value)

    def save(self, value: T) -> T:
        with self._lock:
            path = self._path_fn()
            if self._strict:
                self._read(path)
            atomic_write_json(path, self._serialize(value))
            self._cache_value(path, value)
            return value

    def invalidate(self) -> None:
        with self._lock:
            self._cache = None
