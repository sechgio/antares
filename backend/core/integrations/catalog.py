from __future__ import annotations

import json
from pathlib import Path

from backend.core.integrations.types import JsonObject


def load_catalog_providers(path: Path) -> dict[str, JsonObject]:
    try:
        data: JsonObject = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError("No se pudo cargar el catálogo de proveedores") from exc
    return _providers(data)


def _providers(data: object) -> dict[str, JsonObject]:
    providers = data.get("providers") if isinstance(data, dict) else None
    if not isinstance(providers, dict) or not all(isinstance(item, dict) for item in providers.values()):
        raise ValueError("Formato de catálogo de proveedores desconocido")
    return dict(providers)
