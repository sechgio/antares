from __future__ import annotations

from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pytest
from docx import Document
from docx.oxml.ns import qn
from pypdf import PdfReader

from backend.core.evidencia_volanteo import (
    EvidenciaDocument,
    EvidenciaPage,
    ImageRef,
    RenderingError,
    render_docx,
    render_pdf,
    render_pdf_html,
    rendering,
)
from backend.core.evidencia_volanteo.layout import (
    BORDER_PT,
    EMPTY_CUADRANTE_PLACEHOLDER,
    PHOTO_GAP_CM,
    PHOTO_TABLE_COLS,
    PHOTO_TABLE_ROWS,
)
from backend.utils.image_data import build_image_uris as _build_image_uris
from tests.weasyprint_env import weasyprint_native_available

requires_weasyprint = pytest.mark.skipif(
    not weasyprint_native_available(),
    reason="WeasyPrint native libraries (GTK/Pango) unavailable on this host",
)


def _tiny_png() -> str:
    return (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )


def _make_document() -> EvidenciaDocument:
    return EvidenciaDocument(
        title="EVIDENCIAS FOTOGRAFICAS DEL VOLANTEO",
        cuadrante="AV EL SOL - DISTRITO CHORRILLOS",
        pages=(
            EvidenciaPage(images=(
                ImageRef(filename="img1.jpg", position=1),
                ImageRef(filename="img2.jpg", position=2),
            )),
        ),
    )


@pytest.mark.parametrize("render", [render_pdf, render_docx])
def test_render_empty_pages_raises(render) -> None:
    doc = EvidenciaDocument(title="T", cuadrante="C", pages=())
    with pytest.raises(RenderingError, match="No hay páginas"):
        render(doc, {}, {})


@pytest.mark.parametrize("render", [render_pdf, render_docx])
def test_render_rejects_over_max_pages(monkeypatch: pytest.MonkeyPatch, render) -> None:
    monkeypatch.setattr(rendering, "MAX_PAGES", 2)
    doc = EvidenciaDocument(
        title="T",
        cuadrante="C",
        pages=tuple(EvidenciaPage(images=()) for _ in range(3)),
    )
    with pytest.raises(RenderingError, match="máximo de 2 páginas"):
        render(doc, {}, {})


@requires_weasyprint
def test_render_pdf_with_photos_and_logos() -> None:
    doc = _make_document()
    logos = {"left": _tiny_png(), "right": _tiny_png()}
    images = {"img1.jpg": _tiny_png(), "img2.jpg": _tiny_png()}
    pdf_bytes, filename = render_pdf(doc, logos, images)
    assert filename.endswith(".pdf")
    assert len(PdfReader(BytesIO(pdf_bytes)).pages) == 1
    assert len(pdf_bytes) > 500


@requires_weasyprint
def test_render_pdf_per_page_cuadrante() -> None:
    doc = EvidenciaDocument(
        title="TEST",
        cuadrante="",
        pages=(
            EvidenciaPage(images=(), cuadrante="ZONA A"),
            EvidenciaPage(images=(), cuadrante="ZONA B"),
        ),
    )
    pdf_bytes, _ = render_pdf(doc, {}, {})
    reader = PdfReader(BytesIO(pdf_bytes))
    assert len(reader.pages) == 2
    for page, zone in zip(reader.pages, ("ZONA A", "ZONA B"), strict=True):
        assert zone in page.extract_text()


def test_docx_borders_and_photo_grid_match_preview() -> None:
    doc = _make_document()
    docx_bytes, _ = render_docx(doc, {}, {})
    document = Document(BytesIO(docx_bytes))
    expected_sz = str(int(BORDER_PT * 8))
    header_borders = document.tables[0]._tbl.tblPr.find(qn("w:tblBorders"))
    assert header_borders is not None
    top = header_borders.find(qn("w:top"))
    assert top is not None
    assert top.get(qn("w:sz")) == expected_sz
    assert len(document.tables) >= 3
    assert len(document.tables[2].columns) == PHOTO_TABLE_COLS
    assert len(document.tables[2].rows) == PHOTO_TABLE_ROWS
    spacer_borders = document.tables[1]._tbl.tblPr.find(qn("w:tblBorders"))
    assert spacer_borders is not None
    assert spacer_borders.find(qn("w:top")).get(qn("w:val")) == "nil"
    photos_borders = document.tables[2]._tbl.tblPr.find(qn("w:tblBorders"))
    assert photos_borders is not None
    assert photos_borders.find(qn("w:top")).get(qn("w:sz")) == expected_sz
    assert photos_borders.find(qn("w:insideH")).get(qn("w:val")) == "nil"
    corner = document.tables[2].cell(0, 0)._tc.tcPr.find(qn("w:tcBorders"))
    assert corner is not None
    assert corner.find(qn("w:top")).get(qn("w:val")) == "single"
    assert corner.find(qn("w:left")).get(qn("w:val")) == "single"
    assert corner.find(qn("w:top")).get(qn("w:sz")) == expected_sz
    inner_photo = document.tables[2].cell(1, 1)._tc.tcPr.find(qn("w:tcBorders"))
    assert inner_photo is not None
    assert inner_photo.find(qn("w:top")).get(qn("w:val")) == "nil"
    assert inner_photo.find(qn("w:left")).get(qn("w:val")) == "nil"


def test_docx_info_row_grows_and_preserves_long_cuadrante() -> None:
    long_value = "QWSADD" + ("D" * 80)
    doc = EvidenciaDocument(
        title="TEST",
        cuadrante="",
        pages=(EvidenciaPage(images=(), cuadrante=long_value),),
    )
    docx_bytes, _ = render_docx(doc, {}, {})
    document = Document(BytesIO(docx_bytes))
    info_height = document.tables[0].rows[1]._tr.trPr.find(qn("w:trHeight"))
    assert info_height is not None
    assert info_height.get(qn("w:hRule")) == "atLeast"
    info_text = document.tables[0].cell(1, 1).paragraphs[0].text.replace("\u200b", "")
    assert long_value in info_text
    assert info_text.endswith("D" * 10)
    assert len(document.tables) == 3


def _pdf_markup(doc: EvidenciaDocument, images: dict[str, str]) -> str:
    with patch.object(rendering, "write_pdf_sanitized", return_value=b"") as write:
        render_pdf(doc, {}, images)
    write.assert_called_once()
    return write.call_args.args[0]


@pytest.mark.parametrize(("zone", "label", "visible", "expected"), [
    ("", "CUADRANTE AFECTADO:", True, EMPTY_CUADRANTE_PLACEHOLDER),
    ("zona norte", "CUADRANTE AFECTADO:", True, "ZONA NORTE"),
    ("ZONA A", "SECTOR INTERVENIDO:", True, "ZONA A"),
    ("zona b", "CUADRANTE AFECTADO:", False, "ZONA B"),
])
def test_cuadrante_in_docx_and_pdf_markup(zone: str, label: str, visible: bool, expected: str) -> None:
    doc = EvidenciaDocument(
        title="TEST",
        cuadrante="",
        pages=(EvidenciaPage(images=(), cuadrante=zone),),
        cuadrante_label=label,
        show_cuadrante_label=visible,
    )
    docx_bytes, _ = render_docx(doc, {}, {})
    info = Document(BytesIO(docx_bytes)).tables[0].cell(1, 1).paragraphs[0].text
    html = _pdf_markup(doc, {})
    for output in (info, html):
        assert expected in output
        if visible:
            assert label in output
        if not visible or label != "CUADRANTE AFECTADO:":
            assert "CUADRANTE AFECTADO:" not in output


def test_build_image_uris_embeds_disk_paths_as_data_uri(tmp_path: Path) -> None:
    import base64

    png = base64.b64decode(_tiny_png(), validate=True)
    image_path = Path(tmp_path) / "foto.png"
    image_path.write_bytes(png)

    uris = _build_image_uris({}, {"foto.png": str(image_path)})
    assert "foto.png" in uris
    assert uris["foto.png"].startswith("data:image/png;base64,")
    assert "file:" not in uris["foto.png"]


@requires_weasyprint
def test_render_pdf_disk_backed_images_embed(tmp_path: Path) -> None:
    import base64

    png = base64.b64decode(_tiny_png(), validate=True)
    image_path = Path(tmp_path) / "img1.png"
    image_path.write_bytes(png)
    doc = EvidenciaDocument(
        title="TEST",
        cuadrante="C1",
        pages=(EvidenciaPage(images=(ImageRef(filename="img1.jpg", position=1),)),),
    )
    pdf_bytes, _ = render_pdf(
        doc,
        logos={},
        images={},
        image_paths={"img1.jpg": str(image_path)},
    )
    reader = PdfReader(BytesIO(pdf_bytes))
    assert any(page.images for page in reader.pages), "disk-backed image missing from PDF"


def test_build_image_uris_preserves_gif_mime(tmp_path: Path) -> None:
    from PIL import Image

    image_path = tmp_path / "foto.gif"
    image = Image.new("P", (1, 1))
    image.save(image_path, format="GIF")

    uris = _build_image_uris({}, {"foto.gif": str(image_path)})

    assert uris["foto.gif"].startswith("data:image/gif;base64,")


@requires_weasyprint
def test_render_pdf_html_six_images_one_a4_page() -> None:
    tiny = _tiny_png()
    data_uri = f"data:image/png;base64,{tiny}"
    row = "".join(
        f'<td style="border:0.75pt solid #000;height:12cm;overflow:hidden;padding:0">'
        f'<img src="{data_uri}" style="width:100%;height:12cm;object-fit:contain;display:block;'
        f'max-height:12cm"/></td>'
        for _ in range(3)
    )
    html = f"""<!DOCTYPE html><html><head><meta charset='utf-8'><style>
    @page {{ size: A4 portrait; margin: 8mm; }}
    .ev-sheet-page {{
      width: 100%; height: 27.8cm; max-height: 27.8cm; overflow: hidden;
      page-break-inside: avoid; page-break-after: always;
    }}
    </style></head><body>
    <div class="ev-sheet-page"><table style="width:19.4cm;border-collapse:collapse;table-layout:fixed">
    <tr style="height:12cm">{row}</tr>
    <tr style="height:0.6cm"><td colspan="3" style="border:0.75pt solid #000"></td></tr>
    <tr style="height:12cm">{row}</tr>
    </table></div></body></html>"""
    pdf_bytes, filename = render_pdf_html(html)
    assert filename.endswith(".pdf")
    assert pdf_bytes.startswith(b"%PDF")
    reader = PdfReader(BytesIO(pdf_bytes))
    assert len(reader.pages) == 1


def test_pdf_html_photo_layout() -> None:
    doc = _make_document()
    html = _pdf_markup(doc, {"img1.jpg": _tiny_png()})
    assert "0.75pt solid #000" in html
    assert "object-fit: fill" in html
    assert "object-position: center" in html
    assert f'colspan="{PHOTO_TABLE_COLS}"' in html
    assert "col-gap" in html
    assert f"width: {PHOTO_GAP_CM}cm" in html


def test_docx_embeds_both_photos() -> None:
    doc = _make_document()
    images = {"img1.jpg": _tiny_png(), "img2.jpg": _tiny_png()}
    docx_bytes, filename = render_docx(doc, {}, images)
    assert filename.endswith(".docx")
    assert len(docx_bytes) > 1000
    document = Document(BytesIO(docx_bytes))
    photos_table = document.tables[2]
    shapes = photos_table._element.findall(".//{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}inline")
    assert len(shapes) >= 2


@requires_weasyprint
def test_render_pdf_six_images_per_page() -> None:
    images = {f"img{i}.jpg": _tiny_png() for i in range(1, 7)}
    refs = [ImageRef(filename=name, position=i) for i, name in enumerate(images, 1)]
    doc = EvidenciaDocument(
        title="TEST",
        cuadrante="ZONA",
        pages=(EvidenciaPage(images=tuple(refs)),),
    )
    pdf_bytes, _ = render_pdf(doc, {}, images)
    reader = PdfReader(BytesIO(pdf_bytes))
    assert len(reader.pages) == 1
