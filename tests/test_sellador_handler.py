from __future__ import annotations

import base64
from io import BytesIO

import pytest
from PIL import Image
from pypdf import PdfReader, PdfWriter

from backend.core.sellador import apply_sellador, distribute_stamp_pages, group_stamp_pages
from backend.core.sellador_io import MAX_STAMP_BYTES
from backend.handlers.sellador import (
    sellador_apply,
    sellador_inspect_pdf,
    sellador_render_page,
)


def _blank_pdf(page_count: int = 3) -> bytes:
    writer = PdfWriter()
    for _ in range(page_count):
        writer.add_blank_page(width=612, height=792)
    buffer = BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def _stamp_png() -> bytes:
    image = Image.new("RGBA", (40, 40), (255, 0, 0, 180))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_distribute_stamp_pages_is_deterministic_with_seed() -> None:
    first, seed = distribute_stamp_pages(10, 5, 12345)
    second, _ = distribute_stamp_pages(10, 5, 12345)
    assert seed == 12345
    assert first == second
    assert len(first) == 5
    assert all(0 <= page < 10 for page in first)
    assert len(set(first)) == len(first)


def test_distribute_stamp_pages_caps_to_one_per_page() -> None:
    pages, _ = distribute_stamp_pages(3, 10, 99)
    assert len(pages) == 3
    assert len(set(pages)) == 3


def test_apply_sellador_stamps_only_selected_pages() -> None:
    pdf_bytes = _blank_pdf(4)
    stamp_bytes = _stamp_png()
    result_bytes, page_indices, seed = apply_sellador(
        pdf_bytes,
        stamp_bytes,
        stamp_count=3,
        x=100,
        y=120,
        width=40,
        height=40,
        seed=999,
    )
    assert seed == 999
    assert len(page_indices) == 3
    grouped = group_stamp_pages(page_indices)
    assert sum(grouped.values()) == 3

    reader = PdfReader(BytesIO(result_bytes))
    assert len(reader.pages) == 4
    stamped = [i for i, page in enumerate(reader.pages) if page.images]
    assert stamped == sorted(page_indices)


def test_sellador_apply_returns_base64_when_no_output_path() -> None:
    payload = {
        "pdf_b64": base64.b64encode(_blank_pdf(2)).decode("ascii"),
        "stamp_b64": base64.b64encode(_stamp_png()).decode("ascii"),
        "stamp_count": 2,
        "x": 50,
        "y": 50,
        "width": 40,
        "height": 40,
        "seed": 42,
        "filename": "sellado.pdf",
    }
    result = sellador_apply(payload)
    assert result["filename"] == "sellado.pdf"
    assert result["seed"] == 42
    assert result["stamp_count"] == 2
    assert len(result["page_assignments"]) == 2
    assert "pdf_base64" in result
    assert "saved_path" not in result


def test_sellador_apply_can_write_to_disk(tmp_path) -> None:
    output_path = tmp_path / "sellado.pdf"
    payload = {
        "pdf_b64": base64.b64encode(_blank_pdf(1)).decode("ascii"),
        "stamp_b64": base64.b64encode(_stamp_png()).decode("ascii"),
        "stamp_count": 1,
        "x": 10,
        "y": 10,
        "width": 30,
        "height": 30,
        "seed": 7,
        "output_path": str(output_path),
    }
    result = sellador_apply(payload)
    assert result["saved_path"] == str(output_path.resolve())
    assert output_path.exists()
    assert output_path.stat().st_size > 0


def test_sellador_inspect_pdf_reads_from_path(tmp_path) -> None:
    pdf_path = tmp_path / "doc.pdf"
    pdf_path.write_bytes(_blank_pdf(3))
    info = sellador_inspect_pdf({"pdf_path": str(pdf_path)})
    assert info["page_count"] == 3
    assert info["page_width"] > 0
    assert info["page_height"] > 0


def test_sellador_render_page_returns_image(tmp_path) -> None:
    pdf_path = tmp_path / "doc.pdf"
    pdf_path.write_bytes(_blank_pdf(2))
    try:
        rendered = sellador_render_page({"pdf_path": str(pdf_path), "page_num": 1, "max_width": 400})
    except ValueError as exc:
        if "PyMuPDF" in str(exc):
            pytest.skip("pymupdf not installed")
        raise
    assert rendered["image_base64"]
    assert rendered["mime_type"] == "image/jpeg"
    assert rendered["rendered_width"] >= 400
    image = Image.open(BytesIO(base64.b64decode(rendered["image_base64"])))
    assert image.format == "JPEG"
    assert image.size == (int(rendered["rendered_width"]), int(rendered["rendered_height"]))


def test_apply_sellador_rejects_duplicate_page_placements() -> None:
    pdf_bytes = _blank_pdf(2)
    stamp_bytes = _stamp_png()
    placements = [
        {"page_index": 0, "x": 40, "y": 40, "width": 40, "height": 40},
        {"page_index": 0, "x": 200, "y": 500, "width": 40, "height": 40},
    ]
    with pytest.raises(ValueError, match="un sello por página"):
        apply_sellador(
            pdf_bytes,
            stamp_bytes,
            stamp_count=2,
            x=0,
            y=0,
            width=40,
            height=40,
            seed=11,
            stamp_placements=placements,
        )


def _is_red(pixel: tuple[int, ...]) -> bool:
    return pixel[0] > 200 and pixel[1] < 80 and pixel[2] < 80


@pytest.mark.parametrize('rotation', [0, 90, 180, 270])
def test_apply_sellador_uses_visible_cropbox_coordinates_for_rotated_pages(rotation: int) -> None:
    fitz = pytest.importorskip('fitz')
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=800)
    page.rotate(rotation)
    page.cropbox.lower_left = (50, 100)
    page.cropbox.upper_right = (550, 700)
    pdf_buffer = BytesIO()
    writer.write(pdf_buffer)

    stamp_buffer = BytesIO()
    Image.new('RGBA', (600, 500), (255, 0, 0, 255)).save(stamp_buffer, format='PNG')
    result_bytes, _, _ = apply_sellador(
        pdf_buffer.getvalue(),
        stamp_buffer.getvalue(),
        stamp_count=1,
        x=0,
        y=0,
        width=60,
        height=50,
        seed=11,
        stamp_placements=[{
            'page_index': 0,
            'x': 80,
            'y': 70,
            'width': 60,
            'height': 50,
        }],
    )

    with fitz.open(stream=result_bytes, filetype='pdf') as doc:
        pixmap = doc[0].get_pixmap(dpi=72, alpha=False)
        image = Image.frombytes('RGB', (pixmap.width, pixmap.height), pixmap.samples)
        red_pixels = [
            (x, y)
            for y in range(image.height)
            for x in range(image.width)
            if _is_red(image.getpixel((x, y)))
        ]

    assert red_pixels
    assert min(x for x, _ in red_pixels) == 80
    assert max(x for x, _ in red_pixels) == 139
    assert 69 <= min(y for _, y in red_pixels) <= 70
    assert max(y for _, y in red_pixels) == 119


def test_apply_sellador_preserves_per_placement_positions_and_sizes() -> None:
    import pymupdf

    buf = BytesIO()
    Image.new("RGBA", (400, 400), (255, 0, 0, 180)).save(buf, format="PNG")
    stamp_bytes = buf.getvalue()

    placements = [
        {"page_index": 0, "x": 40, "y": 40, "width": 40, "height": 40},
        {"page_index": 1, "x": 200, "y": 500, "width": 40, "height": 40},
        {"page_index": 2, "x": 40, "y": 40, "width": 80, "height": 80},
    ]
    result_bytes, page_indices, seed = apply_sellador(
        _blank_pdf(3),
        stamp_bytes,
        stamp_count=3,
        x=0, y=0, width=40, height=40,
        seed=11,
        stamp_placements=placements,
    )

    assert page_indices == [0, 1, 2]
    assert seed == 11
    with pymupdf.open(stream=result_bytes, filetype="pdf") as doc:
        assert len(doc) == 3
        half_pixel_in_points = 0.5 * 72 / 300
        expected = [
            ((40, 40, 80, 80), 167),
            ((200, 500, 240, 540), 167),
            ((40, 40, 120, 120), 333),
        ]
        for page, (bounds, pixels) in zip(doc, expected, strict=True):
            (image,) = page.get_image_info()
            assert image["bbox"] == pytest.approx(bounds, abs=half_pixel_in_points)
            assert (image["width"], image["height"]) == (pixels, pixels)


def test_apply_sellador_dedup_reuses_stamp_for_same_size() -> None:
    import backend.core.sellador as sellador_mod

    buf = BytesIO()
    Image.new("RGBA", (400, 400), (255, 0, 0, 180)).save(buf, format="PNG")
    stamp_bytes = buf.getvalue()

    n = 5
    placements = [
        {"page_index": i, "x": 100, "y": 100, "width": 60, "height": 60}
        for i in range(n)
    ]
    calls = {"count": 0}
    original = sellador_mod._prepare_stamp_image

    def counting_prepare(*args, **kwargs):
        calls["count"] += 1
        return original(*args, **kwargs)

    sellador_mod._prepare_stamp_image = counting_prepare
    try:
        out, _, _ = apply_sellador(
            _blank_pdf(n),
            stamp_bytes,
            stamp_count=n,
            x=0, y=0, width=60, height=60,
            seed=11,
            stamp_placements=placements,
        )
    finally:
        sellador_mod._prepare_stamp_image = original

    assert calls["count"] == 1
    pages = PdfReader(BytesIO(out)).pages
    assert len(pages) == n
    assert all(len(page.images) == 1 for page in pages)


def test_sellador_apply_from_paths(tmp_path) -> None:
    pdf_path = tmp_path / "source.pdf"
    stamp_path = tmp_path / "stamp.png"
    output_path = tmp_path / "sellado.pdf"
    pdf_path.write_bytes(_blank_pdf(2))
    stamp_path.write_bytes(_stamp_png())
    result = sellador_apply({
        "pdf_path": str(pdf_path),
        "stamp_path": str(stamp_path),
        "stamp_count": 1,
        "x": 10,
        "y": 10,
        "width": 30,
        "height": 30,
        "seed": 3,
        "output_path": str(output_path),
    })
    assert result["saved_path"] == str(output_path.resolve())
    assert output_path.exists()


def test_sellador_apply_rejects_oversized_stamp_b64() -> None:
    pdf = base64.b64encode(_blank_pdf(1)).decode("ascii")
    huge_stamp = base64.b64encode(b"x" * (MAX_STAMP_BYTES + 1)).decode("ascii")
    with pytest.raises(ValueError, match="Sello demasiado grande"):
        sellador_apply({
            "pdf_b64": pdf,
            "stamp_b64": huge_stamp,
            "stamp_count": 1,
            "x": 1,
            "y": 1,
            "width": 10,
            "height": 10,
        })
