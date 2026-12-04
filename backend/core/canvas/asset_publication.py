from __future__ import annotations

import contextlib
import json
import re
import sqlite3
from collections.abc import Iterator

from backend.core.exceptions import ResourceLockedError
from backend.utils.paths import user_data_path

_ASSET_REF = re.compile(rb'"value":"canvas-asset:([a-f0-9]{32,128})"', re.IGNORECASE)


def _uses_missing_asset(encoded: bytes, missing: set[str]) -> bool:
    remaining: list[object] = [json.loads(encoded)]
    while remaining:
        node = remaining.pop()
        if isinstance(node, list):
            remaining.extend(node)
        elif isinstance(node, dict):
            value = node.get("value")
            if (
                isinstance(value, str)
                and node.get("type") in ("image", "logo", None)
                and value.lower().startswith("canvas-asset:")
                and value.lower().removeprefix("canvas-asset:") in missing
            ):
                return True
            remaining.extend(node.values())
    return False


@contextlib.contextmanager
def protect_canvas_asset_publication(encoded: bytes) -> Iterator[None]:
    asset_ids = {asset.lower().decode("ascii") for asset in _ASSET_REF.findall(encoded)}
    if not asset_ids:
        yield
        return

    root = user_data_path("canvas")
    root.mkdir(parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(root / ".asset-gc.sqlite", timeout=5)) as db:
        try:
            db.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as exc:
            if exc.sqlite_errorcode in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise ResourceLockedError("La limpieza de imágenes de Canvas está en curso") from exc
            raise
        # Electron records collection before unlinking. Keep legacy missing refs readable.
        missing = {
            asset_id for asset_id in asset_ids
            if (root / ".collected-assets" / asset_id).is_file() and not (root / "assets" / asset_id).is_file()
        }
        if missing and _uses_missing_asset(encoded, missing):
            raise ValueError("Una imagen de Canvas ya no está disponible. Vuelve a importarla antes de guardar.")
        yield
