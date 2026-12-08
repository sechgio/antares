from __future__ import annotations

import json
import logging
import re
import threading
from pathlib import Path

from backend.core.design.canvas import BOARD_GAP_X, CANVAS_VERSION, DesignCanvasStore
from backend.core.design.render import render_html
from backend.core.design.store import DesignStore
from backend.core.design.types import JsonObject
from backend.core.observability import log_event
from backend.utils.atomic_write import atomic_write_json

logger = logging.getLogger(__name__)

MM_TO_PX = 96 / 25.4
_STYLE = re.compile(r"<style\b[^>]*>.*?</style>", re.IGNORECASE | re.DOTALL)
_SLIDE = re.compile(r"<section\b[^>]*\bclass=\"slide\b[^\"]*\"[^>]*>.*?</section>", re.IGNORECASE | re.DOTALL)


def legacy_canvas_id(deck_id: str) -> str:
    return f"deck-{deck_id}"


def deck_to_canvas(document: JsonObject, deck_id: str) -> JsonObject:
    raw_page = document.get("page")
    page: JsonObject = raw_page if isinstance(raw_page, dict) else {}
    width = round(float(page.get("widthMm") or 210) * MM_TO_PX)
    height = round(float(page.get("heightMm") or 297) * MM_TO_PX)
    rendered = render_html(document)
    styles = "\n".join(_STYLE.findall(rendered))
    sections = _SLIDE.findall(rendered)
    slides = [slide for slide in document.get("slides") or [] if isinstance(slide, dict)]
    boards: JsonObject = {}
    order: list[str] = []
    for index, slide in enumerate(slides):
        name = f"Slide-{index + 1}.html"
        boards[name] = {
            "x": index * (width + BOARD_GAP_X),
            "y": 0,
            "w": width,
            "h": height,
            "title": str(slide.get("title") or "") or f"Diapositiva {index + 1}",
            "html": "\n".join([styles, sections[index] if index < len(sections) else "", ""]),
        }
        order.append(name)
    return {
        "version": CANVAS_VERSION,
        "kind": "canvas",
        "id": legacy_canvas_id(deck_id),
        "title": document.get("name"),
        "prompt": document.get("prompt"),
        "updatedAt": "",
        "boards": boards,
        "order": order,
        "notes": {},
    }


def _read_done(path: Path) -> set[str]:
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return set()
    return {item for item in parsed if isinstance(item, str)} if isinstance(parsed, list) else set()


_lock = threading.Lock()
_checked = False


def migrate_legacy_decks_once(decks: DesignStore, canvases: DesignCanvasStore) -> None:
    global _checked
    with _lock:
        if _checked:
            return
        _checked = True
        migrate_legacy_decks(decks, canvases, decks.root.parent / "converted_decks.json")


def migrate_legacy_decks(decks: DesignStore, canvases: DesignCanvasStore, done_path: Path) -> int:
    """Convierte cada deck antiguo en un lienzo una sola vez; el marcador vive junto a los datos."""
    done = _read_done(done_path)
    converted = 0
    for item in decks.list_documents():
        deck_id = str(item.get("id") or "")
        if not deck_id or deck_id in done:
            continue
        try:
            if canvases.get(legacy_canvas_id(deck_id)) is None:
                document = decks.get_document(deck_id)
                if document is None:
                    continue
                canvases.save(deck_to_canvas(document, deck_id))
                converted += 1
            done.add(deck_id)
            atomic_write_json(done_path, sorted(done))
        except Exception as exc:
            log_event(logger, logging.WARNING, "design.legacy_deck.failed", deck=deck_id, reason=str(exc)[:200])
    return converted
