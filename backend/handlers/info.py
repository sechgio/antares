from __future__ import annotations

from typing import Any

from backend.version import __version__


def version(params: dict[str, Any]) -> dict[str, str]:
    return {"version": __version__}
def formats(params: dict[str, Any]) -> dict[str, list[str]]:
    from backend.core.converter import FORMATOS_SOPORTADOS
    return {"formats": FORMATOS_SOPORTADOS.list_formats()}

HANDLERS = {
    "version": version,
    "formats": formats,
}
