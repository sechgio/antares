from __future__ import annotations

import io
import re

from pypdf import PdfReader, PdfWriter

from backend.core.format_strategies import get_strategy


def _minimal_pdf_bytes() -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def test_simple_overlay_preserves_default_mapping_and_pdf_bytes() -> None:
    from backend.core.format_strategies.visual_overlay import _DEFAULT_OVERLAY_MAPPING

    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.add_blank_page(width=300, height=400)
    buffer = io.BytesIO()
    writer.write(buffer)
    simple = get_strategy("simple_overlay")
    visual = get_strategy("visual_overlay")
    default_before = _DEFAULT_OVERLAY_MAPPING.copy()
    for template in (_minimal_pdf_bytes(), buffer.getvalue(), _bundled_template("template-d")):
        for desde, hasta in ((1, 1), (1, 3), (42, 43), (3, 2)):
            expected = visual.generate(template, desde, hasta, _DEFAULT_OVERLAY_MAPPING)
            for mapping in (None, {}, {"page": 1, "padding": 1, "blank_mcids": [63]}):
                result = simple.generate(template, desde, hasta, mapping)
                assert result == expected
                pages = PdfReader(io.BytesIO(result)).pages
                assert len(pages) == max(0, hasta - desde + 1)
                for index, page in enumerate(pages):
                    assert str(desde + index).zfill(7) in (page.extract_text() or "")
    assert default_before == _DEFAULT_OVERLAY_MAPPING


def test_legacy_xobject_rejects_blank_template() -> None:
    strategy = get_strategy("legacy_xobject")
    template = _minimal_pdf_bytes()
    try:
        strategy.generate(template, 5, 6, mapping=None)
        raise AssertionError("expected ValueError for blank template")
    except ValueError as exc:
        assert "xobject" in str(exc).lower()


def test_visual_overlay_requires_mapping() -> None:
    strategy = get_strategy("visual_overlay")
    template = _minimal_pdf_bytes()
    try:
        strategy.generate(template, 1, 1, mapping=None)
        raise AssertionError("expected ValueError for missing mapping")
    except ValueError as exc:
        assert "mapping" in str(exc).lower()


def _visual_mapping(**overrides):
    mapping = {
        "page": 0,
        "x": 50,
        "y": 30,
        "width": 100,
        "height": 20,
        "font_size": 12,
        "font_name": "Helvetica-Bold",
        "color_r": 0.1,
        "color_g": 0.2,
        "color_b": 0.5,
        "padding": 7,
        "blank_x": None,
        "blank_y": None,
        "blank_width": None,
        "blank_height": None,
        "redraw_top_border": False,
        "redraw_ot_badge": False,
        "blank_mcids": None,
    }
    mapping.update(overrides)
    return mapping


def _bundled_template(name: str) -> bytes:
    import base64
    from pathlib import Path

    b64 = Path(__file__).resolve().parent.parent / "formatos" / f"{name}.b64"
    return base64.b64decode(b64.read_text(encoding="ascii").strip())


def test_overlays_read_template_once_and_stamp_each_page(monkeypatch) -> None:
    import backend.core.format_strategies.visual_overlay as overlay_module

    template = _minimal_pdf_bytes()
    original_reader = overlay_module.PdfReader
    template_reads = 0

    def counting_reader(stream, *args, **kwargs):
        nonlocal template_reads
        if stream.getvalue() == template:
            template_reads += 1
        return original_reader(stream, *args, **kwargs)

    monkeypatch.setattr(overlay_module, "PdfReader", counting_reader)
    for strategy_name, mapping in (("visual_overlay", _visual_mapping()), ("simple_overlay", None)):
        template_reads = 0
        pdf_bytes = get_strategy(strategy_name).generate(template, 1, 3, mapping=mapping)
        assert template_reads == 1
        assert pdf_bytes.startswith(b"%PDF")
        pages = PdfReader(io.BytesIO(pdf_bytes)).pages
        stamps = ["0000001", "0000002", "0000003"]
        assert len(pages) == len(stamps)
        for page, expected in zip(pages, stamps, strict=True):
            text = page.extract_text() or ""
            assert [stamp for stamp in stamps if stamp in text] == [expected]


def test_visual_overlay_redraws_badge_or_top_border_over_blank_rect() -> None:
    strategy = get_strategy("visual_overlay")
    template = _minimal_pdf_bytes()
    rect = _visual_mapping(blank_x=40, blank_y=25, blank_width=120, blank_height=22)
    badge = strategy.generate(template, 7, 7, mapping={**rect, "redraw_ot_badge": True})
    (page,) = PdfReader(io.BytesIO(badge)).pages
    text = page.extract_text() or ""
    assert "0000007" in text and "OT:" in text

    border = strategy.generate(template, 9, 9, mapping={**rect, "redraw_top_border": True})
    (page,) = PdfReader(io.BytesIO(border)).pages
    assert "0000009" in (page.extract_text() or "")
    assert ([], b"S") in page.get_contents().operations


def test_visual_overlay_blank_mcids_en_template_real() -> None:
    strategy = get_strategy("visual_overlay")
    template = _bundled_template("template-d")

    def marked_text(mcids):
        pdf_bytes = strategy.generate(template, 1, 1, mapping=_visual_mapping(blank_mcids=mcids))
        (page,) = PdfReader(io.BytesIO(pdf_bytes)).pages
        for ref in page["/Resources"]["/XObject"].get_object().values():
            obj = ref.get_object()
            if obj.get("/Subtype") == "/Form":
                data = obj.get_data()
                marker = re.search(rb"MCID\s+63\s*>>\s*BDC", data)
                if marker:
                    section = data[marker.end():].split(b"EMC", 1)[0]
                    text = re.search(rb"\(([^)]*)\)\s*Tj", section)
                    assert text is not None
                    return text[1]
        raise AssertionError("No se encontró el texto de MCID 63")

    assert marked_text(None) == b"\x00\x1f\x00\x0b"
    assert marked_text([63]) == b"\x00\x03"


def test_legacy_xobject_generate_con_template_bundled() -> None:
    strategy = get_strategy("legacy_xobject")
    pdf_bytes = strategy.generate(_bundled_template("template-d"), 42, 43, mapping=None)
    reader = PdfReader(io.BytesIO(pdf_bytes))
    assert len(reader.pages) == 2
    xobjects = reader.pages[0]["/Resources"].get("/XObject")
    assert xobjects is not None
    blobs = [
        ref.get_object().get_data()
        for ref in xobjects.get_object().values()
        if ref.get_object().get("/Subtype") == "/Form"
    ]
    assert any(b"0000042" in blob for blob in blobs)
