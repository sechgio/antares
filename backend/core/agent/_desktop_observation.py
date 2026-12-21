from __future__ import annotations

import time
from pathlib import Path

from backend.core.agent import computer_files
from backend.core.computer_use import driver
from backend.core.integrations.types import JsonObject

SHOT_WIDTH = 1280
_MAX_ELEMENTS = 160
OBSERVATION_BUDGET = 5_000
_KEEP_SCREENS = 12
_UIA_TIMEOUT_S = 12

_INTERACTIVE_TOKENS = ("edit", "button", "menuitem", "listitem", "tabitem", "checkbox", "combobox", "hyperlink", "document")


def _elements(window: JsonObject, scale: float) -> list[JsonObject]:
    """Controles de la ventana activa leídos en proceso con UIA cacheado.

    Antes se lanzaba un powershell.exe por observación (cientos de ms en el mejor
    caso, varios segundos en ventanas complejas); el recorrido cacheado en el
    worker del driver devuelve el mismo resultado en una fracción del tiempo.
    """
    hwnd = int(window["_hwnd"])

    def walk() -> tuple[list[JsonObject], dict[str, str]]:
        elements, _raws, truncated = driver._walk_elements(hwnd, driver._MAX_ELEMENTS_CAP, control_view=True)
        window["_truncated"] = truncated
        canonical = {str(control_type).lower(): str(control_type) for control_type in driver.known_control_types().values()}
        return elements, canonical

    entries, canonical = driver._run_on_worker(walk, _UIA_TIMEOUT_S)
    return _format_elements(entries, canonical, scale)


def _format_elements(entries: list[JsonObject], canonical: dict[str, str], scale: float) -> list[JsonObject]:
    elements: list[JsonObject] = []
    for entry in entries:
        left, top, width, height = (int(v) for v in entry["rect"])
        role = str(entry.get("role") or "")
        value = str(entry["value"])[:200] if entry.get("value") else ""
        name = str(entry.get("name") or "")[:80]
        if not name and not value and not any(token in role for token in _INTERACTIVE_TOKENS):
            continue
        item: JsonObject = {
            "name": name,
            "type": canonical.get(role, role),
            "center_x": int((left + width / 2) / scale),
            "center_y": int((top + height / 2) / scale),
        }
        if value:
            item["value"] = value
        if entry.get("enabled") is False:
            item["enabled"] = False
        elements.append(item)
    return elements


def _screens_dir(root: Path) -> Path:
    folder = root.parent / f"{root.name}.screens"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def capture(root: Path) -> JsonObject:
    from PIL import ImageGrab

    image = ImageGrab.grab(all_screens=False)
    width, height = image.size
    scale = max(1.0, width / SHOT_WIDTH)
    shot = image.convert("RGB").resize((int(width / scale), int(height / scale))) if scale > 1 else image.convert("RGB")
    folder = _screens_dir(root)
    target = folder / f"{time.time_ns()}.jpg"
    shot.save(target, "JPEG", quality=70, optimize=True)
    for old in sorted(folder.glob("*.jpg"))[:-_KEEP_SCREENS]:
        old.unlink(missing_ok=True)
    return {"path": str(target), "mime": "image/jpeg", "width": shot.width, "height": shot.height}


def _add_controls(result: JsonObject, controls: list[JsonObject]) -> None:
    lines: list[str] = []
    budget = OBSERVATION_BUDGET - computer_files.serialized_size(result) - 100
    for c in sorted(controls, key=lambda c: (c.get("enabled") is False, c["type"].lower() not in _INTERACTIVE_TOKENS)):
        line = f"{c['type']} «{c['name']}» ({c['center_x']},{c['center_y']})"
        if c.get("enabled") is False:
            line += " [deshabilitado]"
        if c.get("value"):
            line += f" = {c['value']}"
        budget -= computer_files.serialized_size(line)
        if budget < 0 or len(lines) >= _MAX_ELEMENTS:
            result["truncated"] = True
            break
        lines.append(line)
    result["controls_summary"] = "\n".join(lines)


def read_controls(result: JsonObject, active: JsonObject, target: str | None, scale: float) -> None:
    if target:
        controls = _format_elements([driver.read_focused_target(target)], {}, scale)
        result["controls_partial"] = True
    else:
        controls = _elements(active, scale)
        if active.get("_truncated"):
            result["truncated"] = True
    _add_controls(result, controls)
