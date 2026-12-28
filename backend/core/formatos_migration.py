from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

from backend.core.integrations.types import JsonObject


def read_catalog(path: Path) -> list[JsonObject]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    if not isinstance(data, list):
        raise ValueError("Formato de catálogo desconocido")
    ids: set[str] = set()
    for raw in data:
        fid = raw.get("id") if isinstance(raw, dict) else None
        if not isinstance(fid, str) or not fid or fid in ids:
            raise ValueError("Identificador de formato inválido o repetido")
        ids.add(fid)
    return data


def copy_missing_legacy_file(source: Path, destination: Path) -> None:
    if destination.exists():
        return
    with TemporaryDirectory(dir=destination.parent, prefix=".legacy-") as folder:
        staged = Path(folder) / "copy.tmp"
        with source.open("rb") as legacy, staged.open("wb") as temp:
            shutil.copyfileobj(legacy, temp)
            temp.flush()
            os.fsync(temp.fileno())
        try:
            # @external(Windows) En Windows, rename falla si el destino existe. En POSIX puede sobrescribirlo.
            if os.name == "nt":
                staged.rename(destination)
            else:
                os.link(staged, destination)
        except FileExistsError:
            if not destination.exists():
                raise
