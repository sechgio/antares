from __future__ import annotations

from typing import Any

from backend.core.config_theme import PRESETS, load_preset, load_theme, reset_theme, save_theme


def theme_get(params: dict[str, Any]) -> dict[str, str]:
    return load_theme()
def theme_save(params: dict[str, Any]) -> dict[str, str]:
    return save_theme(params)
def theme_presets(params: dict[str, Any]) -> dict[str, list[str]]:
    return {"presets": list(PRESETS.keys())}
def theme_preset(params: dict[str, Any]) -> dict[str, str]:
    return load_preset(params.get("name", ""))
def theme_reset(params: dict[str, Any]) -> dict[str, str]:
    return reset_theme()

HANDLERS = {
    "theme_get": theme_get,
    "theme_save": theme_save,
    "theme_presets": theme_presets,
    "theme_preset": theme_preset,
    "theme_reset": theme_reset,
}
