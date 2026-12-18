from __future__ import annotations

import base64
import json
import zlib
from pathlib import Path

import fitz
import pytest

from backend.core.canvas.models import create_empty_document
from backend.core.cmyk_pdf.renderer import CanvasCmykRenderer
from backend.handlers.canvas import canvas_embed_pdf_manifest


def test_cmyk_export_embeds_canvas_manifest() -> None:
    manifest = {
        "schema": "antares.canvas.pdf",
        "version": 1,
        "document": create_empty_document(name="Manifest"),
        "assets": [],
    }
    encoded = base64.b64encode(json.dumps(manifest).encode("utf-8")).decode("ascii")
    pdf_bytes = CanvasCmykRenderer(
        document=manifest["document"],
        canvas_manifest_b64=encoded,
    ).render()

    pdf = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        assert "antares-canvas-manifest.json" in pdf.embfile_names()
        attached = pdf.embfile_get("antares-canvas-manifest.json")
        raw = attached["content"] if isinstance(attached, dict) else attached
        assert json.loads(raw.decode("utf-8"))["schema"] == "antares.canvas.pdf"
    finally:
        pdf.close()


@pytest.mark.parametrize("image_size", [0, 4120])
def test_staged_rgb_pdf_embeds_canvas_manifest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, image_size: int
) -> None:
    monkeypatch.setenv("ANTARES_CANVAS_PDF_TEMP_DIR", str(tmp_path))
    job = tmp_path / "antares-pdf-a1B2c3"
    job.mkdir()
    source = job / "source.pdf"
    document = create_empty_document(name="Manifest RGB")
    manifest = json.dumps({"schema": "antares.canvas.pdf", "version": 1, "document": document}).encode()
    with fitz.open() as pdf:
        page = pdf.new_page()
        page.insert_text((40, 40), "Canvas RGB")
        if image_size:
            pixels = bytes(image_size * image_size * 3)
            image = fitz.Pixmap(fitz.csRGB, image_size, image_size, pixels, False)
            xref = page.insert_image(fitz.Rect(40, 60, 400, 420), pixmap=image)
            pdf.update_stream(xref, zlib.compress(pixels, level=0), compress=False)
            pdf.xref_set_key(xref, "Filter", "/FlateDecode")
            del image, pixels
        pdf.save(source, deflate=True)
    if image_size:
        assert source.stat().st_size > 48 * 1024 * 1024

    params = {"job": job.name, "canvas_manifest_b64": base64.b64encode(manifest).decode("ascii")}
    assert canvas_embed_pdf_manifest(params) == {"ok": True}
    output = job / "embedded.pdf"
    with fitz.open(output) as pdf:
        assert pdf.embfile_names() == ["antares-canvas-manifest.json"]
        assert pdf.embfile_get("antares-canvas-manifest.json") == manifest
        assert "Canvas RGB" in pdf[0].get_text()
        if image_size:
            assert pdf[0].get_images()[0][2:4] == (image_size, image_size)
        subtypes = [
            pdf.xref_get_key(xref, "Subtype")
            for xref in range(1, pdf.xref_length())
            if pdf.xref_get_key(xref, "Type") == ("name", "/EmbeddedFile")
        ]
        assert subtypes == [("name", "/application/json")]
    if image_size:
        assert output.stat().st_size > 48 * 1024 * 1024


def test_failed_staged_pdf_keeps_the_source_and_does_not_publish(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ANTARES_CANVAS_PDF_TEMP_DIR", str(tmp_path))
    job = tmp_path / "antares-pdf-a1B2c3"
    job.mkdir()
    source = job / "source.pdf"
    with fitz.open() as pdf:
        pdf.new_page()
        pdf.save(source)
    original = source.read_bytes()

    with pytest.raises(ValueError, match="schema is invalid"):
        canvas_embed_pdf_manifest({"job": job.name, "canvas_manifest_b64": "e30="})
    assert source.read_bytes() == original
    assert list(job.iterdir()) == [source]

    with pytest.raises(ValueError, match="Trabajo temporal PDF inválido"):
        canvas_embed_pdf_manifest({"job": "source.pdf", "canvas_manifest_b64": "e30="})
