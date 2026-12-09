from __future__ import annotations

from pathlib import Path

from backend.core.design import legacy_decks
from backend.core.design.canvas import DesignCanvasStore
from backend.core.design.models import normalize_document
from backend.core.design.store import DesignStore


def _deck(store: DesignStore) -> str:
    document = normalize_document(
        {
            "name": "Plan",
            "prompt": "p",
            "page": {"preset": "16x9"},
            "slides": [{"layout": "title", "title": "Portada"}, {"layout": "bullets", "title": "", "bullets": ["dos"]}],
        }
    )
    document["id"] = store.new_id()
    return str(store.save_document(document)["id"])


def test_deck_to_canvas_makes_one_board_per_slide_with_deck_styles(tmp_path: Path) -> None:
    decks = DesignStore(tmp_path / "documents")
    document = decks.get_document(_deck(decks))
    assert document is not None
    canvas = legacy_decks.deck_to_canvas(document, "abc")
    width = round(float(document["page"]["widthMm"]) * legacy_decks.MM_TO_PX)
    assert canvas["id"] == "deck-abc"
    assert canvas["order"] == ["Slide-1.html", "Slide-2.html"]
    first, second = (canvas["boards"][name] for name in canvas["order"])
    assert (second["x"], second["y"], second["w"]) == (width + 80, 0, width)
    assert second["title"] == "Diapositiva 2"
    assert first["html"].startswith("<style>") and "Portada" in first["html"] and "dos" not in first["html"]
    assert canvas["title"] == "Plan"


def test_migrate_legacy_decks_converts_once_and_keeps_marker_with_data(tmp_path: Path) -> None:
    decks = DesignStore(tmp_path / "documents")
    canvases = DesignCanvasStore(tmp_path / "canvases")
    deck_id = _deck(decks)
    marker = tmp_path / "converted_decks.json"
    assert legacy_decks.migrate_legacy_decks(decks, canvases, marker) == 1
    assert canvases.get(f"deck-{deck_id}") is not None
    canvases.delete(f"deck-{deck_id}")
    assert legacy_decks.migrate_legacy_decks(decks, canvases, marker) == 0
    assert canvases.get(f"deck-{deck_id}") is None
