from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from backend.core.config_store import JsonConfigStore
from backend.core.exceptions import DatabaseError
from backend.utils.paths import cached_config_path, resource_path

logger = logging.getLogger(__name__)


_THEME_KEYS = frozenset([
    "name", "bg", "bg_secondary", "fg", "fg_muted", "fg_secondary", "fg_tertiary",
    "accent", "accent_light", "accent_hover", "accent_dark", "border",
    "blue_hover", "error", "warning", "success", "orange",
])

_FALLBACK_DEFAULT_THEME: dict[str, str] = {
    "name": "Neutro",
    "bg": "#121212",
    "bg_secondary": "#161616",
    "fg": "#F5F5F5",
    "fg_muted": "#8E8E8E",
    "fg_secondary": "#A9A9A9",
    "fg_tertiary": "#6B6B6B",
    "accent": "#116DD2",
    "accent_light": "#1784FB",
    "accent_hover": "#0C58AA",
    "accent_dark": "#085AB2",
    "border": "#2C2C2C",
    "blue_hover": "#06B6D4",
    "error": "#E72E3B",
    "warning": "#F59312",
    "success": "#14C16F",
    "orange": "#1784FB",
}


def _load_default_theme() -> dict[str, str]:
    try:
        shared_theme_path = resource_path("shared/default-theme.json")
        if shared_theme_path.is_file():
            with open(shared_theme_path, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and _THEME_KEYS.issubset(data.keys()):
                return {k: str(v) for k, v in data.items()}
    except Exception as exc:
        logger.warning("Error leyendo shared/default-theme.json: %s", exc)
    return dict(_FALLBACK_DEFAULT_THEME)


DEFAULT_THEME: dict[str, str] = _load_default_theme()


def _load_presets() -> dict[str, dict[str, str]]:
    presets_path = Path(__file__).parent / "presets.json"
    try:
        with open(presets_path, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            logger.warning("presets.json is not a dict, using default only")
            return {DEFAULT_THEME["name"]: dict(DEFAULT_THEME)}
        valid: dict[str, dict[str, str]] = {}
        for name, preset in data.items():
            if isinstance(preset, dict) and _THEME_KEYS.issubset(preset.keys()):
                valid[name] = preset
            else:
                logger.warning("Preset '%s' missing keys, skipping", name)
        return valid or {DEFAULT_THEME["name"]: dict(DEFAULT_THEME)}
    except (json.JSONDecodeError, OSError) as exc:
        logger.warning("Error loading presets.json: %s", exc)
        return {DEFAULT_THEME["name"]: dict(DEFAULT_THEME)}


PRESETS: dict[str, dict[str, str]] = _load_presets()


_CONFIG_PATH: Path | None = None


def _config_file() -> Path:
    global _CONFIG_PATH
    if _CONFIG_PATH is None:
        _CONFIG_PATH = cached_config_path("theme", "theme_config.json")
    return _CONFIG_PATH


def _parse_theme_payload(data: Any) -> dict[str, str] | None:
    if not isinstance(data, dict) or not _is_flat_theme(data):
        return None
    return {**DEFAULT_THEME, **data}


def _is_flat_theme(data: Mapping[str, object]) -> bool:
    return "bg" in data and not {"v", "version"}.intersection(data) and all(isinstance(v, str) for v in data.values())


class _ThemeStore(JsonConfigStore[dict[str, str]]):
    def load(self) -> dict[str, str]:
        try:
            return super().load()
        except DatabaseError as exc:
            if not isinstance(exc.__cause__, json.JSONDecodeError):
                raise
            logger.warning("JSON del tema dañado. Se usa el tema predeterminado sin sobrescribir el archivo.")
            return dict(DEFAULT_THEME)


_store = _ThemeStore(
    lambda: _config_file(),
    default=lambda: dict(DEFAULT_THEME),
    parse=_parse_theme_payload,
    serialize=lambda theme: theme,
    label="configuración de tema",
    cached=False,
    strict=True,
)


def load_theme() -> dict[str, str]:
    return _store.load()


def save_theme(theme: dict[str, Any]) -> dict[str, str]:
    validated = {k: str(v) for k, v in theme.items()}
    if not _is_flat_theme(validated):
        raise ValueError("Formato incompatible de configuración de tema")
    _store.save(validated)
    return validated


def reset_theme() -> dict[str, str]:
    save_theme(DEFAULT_THEME)
    return dict(DEFAULT_THEME)


def load_preset(name: str) -> dict[str, str]:
    preset = PRESETS.get(name)
    if preset:
        return dict(preset)
    return dict(DEFAULT_THEME)
