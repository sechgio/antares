from __future__ import annotations

from pathlib import Path

import pytest

from backend.core.design.models import normalize_document
from backend.core.design.render import render_html
from backend.core.design.store import DesignStore
from backend.core.exceptions import ValidationError
from backend.handlers import design as design_handlers


def test_design_save_persists_hand_edits_normalized(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = DesignStore(tmp_path)
    monkeypatch.setattr(design_handlers, "get_design_store", lambda: store)
    created = store.create_empty("Original")
    edited = {
        **created,
        "name": "Editado a mano",
        "theme": {**created["theme"], "accent": "red; x:url(javascript:1)"},
        "slides": [*created["slides"], {"layout": "bullets", "title": "Nueva", "bullets": ["uno", "  ", "dos"]}],
    }

    saved = design_handlers.design_save({"document": edited})["document"]

    reopened = store.get_document(created["id"])
    assert reopened is not None
    assert reopened["name"] == saved["name"] == "Editado a mano"
    assert reopened["theme"]["accent"] == "#2563EB"
    assert [s["title"] for s in reopened["slides"]] == [created["slides"][0]["title"], "Nueva"]
    assert reopened["slides"][1]["bullets"] == ["uno", "dos"]


@pytest.mark.parametrize("document", [None, "texto", {}, {"name": "sin id"}, {"id": "   "}])
def test_design_save_requires_a_document_with_id(
    document: object, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(design_handlers, "get_design_store", lambda: DesignStore(tmp_path))
    with pytest.raises((ValidationError, ValueError)):
        design_handlers.design_save({"document": document})
    assert list(tmp_path.glob("*.json")) == []


def test_design_save_refuses_a_newer_format_instead_of_downgrading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = DesignStore(tmp_path)
    monkeypatch.setattr(design_handlers, "get_design_store", lambda: store)
    created = store.create_empty("Actual")
    with pytest.raises(ValidationError):
        design_handlers.design_save({"document": {**created, "version": 99, "name": "Futuro"}})
    reopened = store.get_document(created["id"])
    assert reopened is not None and reopened["name"] == "Actual"


def test_render_marks_each_editable_text_with_its_field() -> None:
    html = render_html(
        normalize_document(
            {
                "slides": [
                    {"layout": "title", "title": "Portada", "subtitle": "Sub"},
                    {"layout": "bullets", "title": "Lista", "bullets": ["a", "b"]},
                    {"layout": "twoColumn", "title": "Cols", "left": ["l"], "right": ["r"]},
                    {"layout": "stat", "statValue": "42%", "statLabel": "Crecimiento"},
                    {"layout": "quote", "quoteText": "Cita", "quoteAuthor": "Autor"},
                    {"layout": "bullets", "title": "Solo texto", "body": "Cuerpo"},
                ]
            }
        )
    )
    for marker in (
        'data-field="title">Portada',
        'data-field="subtitle"',
        'data-field="bullets" data-index="1">b',
        'data-field="left" data-index="0">l',
        'data-field="right" data-index="0">r',
        'data-field="statValue">42%',
        'data-field="statLabel">Crecimiento',
        'data-field="quoteText">Cita',
        'data-field="quoteAuthor">Autor',
        '<li data-field="body">Cuerpo',
    ):
        assert marker in html, marker
