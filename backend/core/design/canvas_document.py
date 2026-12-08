from __future__ import annotations

import re
import uuid
from typing import Any

from backend.core.design.models import utc_now_iso
from backend.core.design.types import JsonObject
from backend.core.exceptions import UnsupportedFormatVersionError

CANVAS_VERSION = 1
MAX_BOARDS = 40
MAX_NOTES = 200
MAX_BOARD_HTML = 2_000_000
MAX_CANVAS_BYTES = 16 * 1024 * 1024
MAX_TITLE_CHARS = 120
MAX_NOTE_CHARS = 2_000
NOTE_FILLS = ("yellow", "gray", "blue", "green", "pink")
BOARD_NAME = re.compile(r"^[A-Za-z0-9_-]{1,60}\.html$")
NOTE_ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
LAYER_ID = NOTE_ID
BOARD_GAP_X = 80
SESSION_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_SCRIPT = re.compile(r"<\s*script\b[^>]*>.*?<\s*/\s*script\s*>|<\s*script\b[^>]*/?>", re.IGNORECASE | re.DOTALL)
_COORD = 1_000_000


def _int(raw: Any, fallback: int, low: int, high: int) -> int:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or raw != raw:
        return fallback
    return max(low, min(high, round(float(raw))))


def _num(raw: Any, fallback: float, low: float, high: float) -> float:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or raw != raw:
        return fallback
    return round(max(low, min(high, float(raw))), 2)


def _title(raw: Any, limit: int = MAX_TITLE_CHARS) -> str:
    return " ".join(str(raw).split())[:limit] if isinstance(raw, str) else ""


def strip_scripts(html: str) -> str:
    return _SCRIPT.sub("", html)


# Mirrors frameDocument in frontend/src/components/design/canvas/canvasFrame.ts.
_FRAME_CSP = (
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline' "
    "https://fonts.googleapis.com; img-src data: blob:; font-src data: https://fonts.gstatic.com; script-src 'none'; "
    "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'\">"
)
_FRAME_BASE = (
    "html,body{margin:0;height:100%}body{display:block;background:#fff;color:#111;"
    "font:16px/1.4 system-ui,sans-serif;text-align:left;overflow:hidden}"
)
_UNSAFE_HEAD = re.compile(r"<\s*(?:meta\b[^>]*http-equiv[^>]*|base\b[^>]*)>", re.IGNORECASE)
HOST_SELECTOR = re.compile(r":host\b")


def frame_document(fragment: str) -> str:
    body = HOST_SELECTOR.sub(":root>body", _UNSAFE_HEAD.sub("", strip_scripts(fragment)))
    return (
        f'<!doctype html><html><head><meta charset="utf-8">{_FRAME_CSP}<style data-fixed>{_FRAME_BASE}</style>'
        f"</head><body>{body}</body></html>"
    )


def _board(raw: Any) -> JsonObject | None:
    if not isinstance(raw, dict):
        return None
    html = raw.get("html")
    board: JsonObject = {
        "x": _int(raw.get("x"), 0, -_COORD, _COORD),
        "y": _int(raw.get("y"), 0, -_COORD, _COORD),
        "w": _int(raw.get("w"), 640, 40, 8_000),
        "h": _int(raw.get("h"), 400, 40, 8_000),
        "html": strip_scripts(html)[:MAX_BOARD_HTML] if isinstance(html, str) else "",
    }
    title = _title(raw.get("title"))
    if title:
        board["title"] = title
    return board


def _note(raw: Any) -> JsonObject | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("text"), str):
        return None
    note: JsonObject = {
        "x": _int(raw.get("x"), 0, -_COORD, _COORD),
        "y": _int(raw.get("y"), 0, -_COORD, _COORD),
        "text": str(raw["text"])[:MAX_NOTE_CHARS],
    }
    if raw.get("kind") == "title1":
        note["kind"] = "title1"
    else:
        note["w"] = _int(raw.get("w"), 220, 40, 4_000)
        note["fill"] = raw.get("fill") if raw.get("fill") in NOTE_FILLS else "yellow"
    if raw.get("s") is not None:
        note["s"] = _num(raw.get("s"), 1, 0.5, 40)
    return note


def normalize_canvas(raw: Any) -> JsonObject:
    raw = raw if isinstance(raw, dict) else {}
    version = raw.get("version")
    if isinstance(version, (int, float)) and not isinstance(version, bool) and version > CANVAS_VERSION:
        raise UnsupportedFormatVersionError(
            f"El lienzo usa el formato v{int(version)}, más reciente que v{CANVAS_VERSION}; actualiza Antares para abrirlo"
        )
    boards: dict[str, JsonObject] = {}
    raw_boards = raw.get("boards") if isinstance(raw.get("boards"), dict) else {}
    for name, item in list(raw_boards.items())[:MAX_BOARDS]:
        board = _board(item)
        if isinstance(name, str) and BOARD_NAME.match(name) and board is not None:
            boards[name] = board
    raw_order = raw.get("order") if isinstance(raw.get("order"), list) else []
    order = [n for n in dict.fromkeys([*(o for o in raw_order if isinstance(o, str)), *boards]) if n in boards]
    notes: dict[str, JsonObject] = {}
    raw_notes = raw.get("notes") if isinstance(raw.get("notes"), dict) else {}
    for note_id, item in list(raw_notes.items())[:MAX_NOTES]:
        note = _note(item)
        if isinstance(note_id, str) and NOTE_ID.match(note_id) and note is not None:
            notes[note_id] = note
    canvas_id = raw.get("id")
    session_id = raw.get("agentSessionId")
    return {
        "version": CANVAS_VERSION,
        "kind": "canvas",
        "id": canvas_id.strip()[:64] if isinstance(canvas_id, str) and canvas_id.strip() else str(uuid.uuid4()),
        "title": _title(raw.get("title")) or "Lienzo sin título",
        "prompt": _title(raw.get("prompt"), 4_000),
        "updatedAt": raw["updatedAt"] if isinstance(raw.get("updatedAt"), str) else utc_now_iso(),
        "boards": boards,
        "order": order,
        "notes": notes,
        "revision": _int(raw.get("revision"), 0, 0, 2**53),
        **({"agentSessionId": session_id} if isinstance(session_id, str) and SESSION_ID.match(session_id) else {}),
    }
