from __future__ import annotations

import base64
from pathlib import Path

import pytest

from backend.core.evidencia_volanteo import RenderingError
from backend.handlers import evidencia_volanteo as handler_module


def _tiny_png() -> str:
    return (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )


def _document_payload() -> dict[str, object]:
    return {
        "title": "EVIDENCIAS FOTOGRAFICAS",
        "pages": [
            {
                "cuadrante": "CHORRILLOS",
                "images": [
                    {"filename": "img1.jpg", "position": 1},
                    {"filename": "img2.jpg", "position": 2},
                ],
            },
        ],
    }


def test_render_pdf_returns_base64(monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_render_pdf(document, logos, images, image_paths=None):
        captured["title"] = document.title
        captured["pages"] = len(document.pages)
        return b"%PDF", "evidencia.pdf"

    monkeypatch.setattr(handler_module, "render_pdf", fake_render_pdf)

    resp = handler_module.evidencia_volanteo_render(
        {
            **_document_payload(),
            "logos": {"left_b64": _tiny_png()},
            "images": {"img1.jpg": _tiny_png()},
            "format": "pdf",
        },
    )

    assert resp["format"] == "pdf"
    assert resp["filename"] == "evidencia.pdf"
    assert captured["title"] == "EVIDENCIAS FOTOGRAFICAS"
    assert captured["pages"] == 1


def test_render_pdf_uses_preview_html_when_provided(monkeypatch) -> None:
    called = {"html": False, "legacy": False}

    def fake_render_pdf_html(html):
        called["html"] = True
        assert "Vista previa" in html
        return b"%PDF", "preview.pdf"

    def fake_render_pdf(document, logos, images, image_paths=None):
        called["legacy"] = True
        return b"%PDF", "legacy.pdf"

    monkeypatch.setattr(handler_module, "render_pdf_html", fake_render_pdf_html)
    monkeypatch.setattr(handler_module, "render_pdf", fake_render_pdf)

    resp = handler_module.evidencia_volanteo_render(
        {
            **_document_payload(),
            "logos": {},
            "images": {},
            "format": "pdf",
            "html": "<html><body>Vista previa</body></html>",
        },
    )

    assert called["html"] is True
    assert called["legacy"] is False
    assert resp["filename"] == "preview.pdf"


def test_render_pdf_html_path_rejects_over_max_pages(monkeypatch) -> None:
    called = {"html": False}

    def fake_render_pdf_html(html):
        called["html"] = True
        return b"%PDF", "preview.pdf"

    monkeypatch.setattr(handler_module, "MAX_PAGES", 2)
    monkeypatch.setattr(handler_module, "render_pdf_html", fake_render_pdf_html)

    pages = [
        {"cuadrante": "A", "images": []},
        {"cuadrante": "B", "images": []},
        {"cuadrante": "C", "images": []},
    ]
    with pytest.raises(RenderingError, match="máximo de 2 páginas"):
        handler_module.evidencia_volanteo_render(
            {
                "title": "EVIDENCIAS FOTOGRAFICAS",
                "pages": pages,
                "logos": {},
                "images": {},
                "format": "pdf",
                "html": "<html><body>Vista previa</body></html>",
            },
        )

    assert called["html"] is False


def test_render_handles_null_images_and_logos(monkeypatch) -> None:
    def fake_render_pdf(document, logos, images, image_paths=None):
        assert logos == {"left": None, "right": None}
        assert images == {}
        assert image_paths == {}
        return b"%PDF", "evidencia.pdf"

    monkeypatch.setattr(handler_module, "render_pdf", fake_render_pdf)

    handler_module.evidencia_volanteo_render(
        {
            **_document_payload(),
            "logos": None,
            "images": None,
            "image_paths": None,
            "format": "pdf",
        },
    )


@pytest.mark.parametrize(("raw_format", "fmt", "destination"), [
    ("pdf", "pdf", "memory"),
    ("docx", "docx", "memory"),
    ("other", "pdf", "memory"),
    ("PDF", "pdf", "path"),
    ("DOCX", "docx", "path"),
    ("pdf", "pdf", "token"),
    ("docx", "docx", "token"),
])
def test_render_preserves_export_response(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, raw_format: str, fmt: str, destination: str,
) -> None:
    content = b"PK\x03\x04docx-content" if fmt == "docx" else b"%PDF-1.4content"
    filename = f"evidencia.{fmt}"
    monkeypatch.setattr(handler_module, f"render_{fmt}", lambda *args: (content, filename))
    output = tmp_path / f"salida.{fmt}"
    params = {**_document_payload(), "format": raw_format}
    if destination == "path":
        params["output_path"] = str(output)
    elif destination == "token":
        params.update(output_path="antares-write_token", _resolved_output_path=str(output))
        params["_write_token"] = "antares-write_token"
    response = handler_module.evidencia_volanteo_render(params)
    save_to_disk = destination != "memory"
    expected = {
        "content_base64": "" if save_to_disk else base64.b64encode(content).decode("ascii"),
        **({"saved_path": str(output)} if save_to_disk else {}),
        "filename": output.name if save_to_disk else filename,
        "format": fmt,
        "mime_type": "application/pdf" if fmt == "pdf" else
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }
    assert response == expected
    assert list(response) == list(expected)
    if save_to_disk:
        assert output.read_bytes() == content
