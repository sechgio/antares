from io import BytesIO

import pytest
from PIL import Image

from backend.core.ubicaciones import client as u_client
from backend.core.ubicaciones import composer as u_composer
from backend.core.ubicaciones.cache import _map_cache_key
from backend.core.ubicaciones.composer import (
    _BG_RGB,
    _PIN_TIP_RATIO,
    _REF_LAYOUT,
    _compose_ubicacion_image,
    _crop_footer_bar,
    _dimensions_for,
    _is_gutter_pixel,
    _map_capture_size,
    _normalize_map_screenshot,
    _output_pdf_filename,
)
from backend.utils.paths import resource_path


def _fake_map_png(width: int, height: int, color: tuple[int, int, int] = (80, 120, 160)) -> bytes:
    img = Image.new("RGB", (width, height), color)
    buf = BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


SAMPLE_DATOS = {
    "cod_componente": "RA-10",
    "direccion": "Ca Monshe Ben Maimon Mmaimonides,448",
    "localidad": "Urb Country Club",
    "distrito": "San Juan de Lurigancho",
    "lat": -12.0,
    "lon": -77.0,
}


@pytest.mark.parametrize("formato", ["vertical", "horizontal"])
def test_dimensions_preview_matches_export_proportions(formato: str) -> None:
    export = _dimensions_for(formato, preview=False)
    preview = _dimensions_for(formato, preview=True)
    assert export[2] / export[1] == pytest.approx(preview[2] / preview[1], abs=0.002)


@pytest.mark.parametrize("formato", ["vertical", "horizontal"])
def test_compose_output_dimensions(formato: str) -> None:
    cap_w, cap_h = _map_capture_size(formato, preview=False)
    img = _compose_ubicacion_image(
        SAMPLE_DATOS,
        formato,
        _fake_map_png(cap_w, cap_h),
        preview=False,
    )
    expected = _dimensions_for(formato, preview=False)
    assert img.size == (expected[0], expected[1])


@pytest.mark.parametrize("formato", ["vertical", "horizontal"])
def test_compose_preview_dimensions(formato: str) -> None:
    cap_w, cap_h = _map_capture_size(formato, preview=True)
    img = _compose_ubicacion_image(
        SAMPLE_DATOS,
        formato,
        _fake_map_png(cap_w, cap_h),
        preview=True,
    )
    expected = _dimensions_for(formato, preview=True)
    assert img.size == (expected[0], expected[1])


@pytest.mark.parametrize("formato", ["vertical", "horizontal"])
def test_footer_is_black_without_map_strip(formato: str) -> None:
    cap_w, cap_h = _map_capture_size(formato, preview=False)
    map_bytes = _fake_map_png(cap_w, cap_h, (100, 150, 200))
    img = _compose_ubicacion_image(SAMPLE_DATOS, formato, map_bytes, preview=False)
    out_w, out_h, footer_h = _dimensions_for(formato, preview=False)
    map_h = out_h - footer_h

    left = img.getpixel((0, map_h))
    right = img.getpixel((out_w - 1, map_h))
    assert sum(left) < 80
    assert sum(right) < 80

    above = img.getpixel((out_w // 2, map_h - 1))
    assert sum(above) > 150


def test_crop_footer_bar_removes_map_preview_strip() -> None:
    footer_path = resource_path("assets/ubicaciones/footer_horizontal.png")
    original = Image.open(footer_path)
    cropped = _crop_footer_bar(original)
    assert cropped.height <= original.height
    assert cropped.height <= max(original.height, 260) * 0.55


@pytest.mark.parametrize("formato", ["vertical", "horizontal"])
def test_pin_is_within_map_area(formato: str) -> None:
    cap_w, cap_h = _map_capture_size(formato, preview=False)
    img = _compose_ubicacion_image(
        SAMPLE_DATOS,
        formato,
        _fake_map_png(cap_w, cap_h),
        preview=False,
    )
    out_w, out_h, footer_h = _dimensions_for(formato, preview=False)
    map_h = out_h - footer_h
    pin_scale = float(_REF_LAYOUT[formato]["pin_scale"])
    pin_w = int(out_w * pin_scale)
    pin_y = (map_h // 2) - int(pin_w * _PIN_TIP_RATIO)
    assert 0 <= pin_y < map_h
    center_x = out_w // 2
    assert img.getpixel((center_x, pin_y + pin_w // 2)) != _BG_RGB


def test_pin_tip_constants_match_colored_tip_in_asset() -> None:
    pin_path = resource_path("assets/ubicaciones/pin.png")
    with Image.open(pin_path) as opened:
        pin = opened.convert("RGBA")

    pixels = pin.load()
    assert pixels is not None
    tip_y = next(
        y
        for y in range(pin.height - 1, -1, -1)
        if any(pixels[x, y][3] >= 128 and max(pixels[x, y][:3]) >= 40 for x in range(pin.width))
    )
    tip_xs = [
        x
        for x in range(pin.width)
        if pixels[x, tip_y][3] >= 128 and max(pixels[x, tip_y][:3]) >= 40
    ]
    tip_x = (min(tip_xs) + max(tip_xs)) / 2

    assert tip_y / pin.height == pytest.approx(u_composer._PIN_TIP_RATIO, abs=1 / pin.height)
    assert tip_x / pin.width == pytest.approx(u_composer._PIN_TIP_X_RATIO, abs=1 / pin.width)


@pytest.mark.parametrize("formato", ["vertical", "horizontal"])
def test_composed_pin_colored_tip_is_at_map_center(formato: str) -> None:
    cap_w, cap_h = _map_capture_size(formato, preview=True)
    hidden_texts = {
        key: {"visible": False}
        for key in ("cod_componente", "direccion", "localidad", "distrito")
    }
    img = _compose_ubicacion_image(
        SAMPLE_DATOS,
        formato,
        _fake_map_png(cap_w, cap_h, (20, 20, 20)),
        preview=True,
        custom_styles={"texts": hidden_texts, "map": {"overlayAlpha": 0}},
    )
    out_w, out_h, footer_h = _dimensions_for(formato, preview=True)
    map_center = (out_w / 2, (out_h - footer_h) / 2)

    colored_pin_pixels = [
        (x, y)
        for y in range(out_h - footer_h)
        for x in range(out_w)
        if (lambda pixel: pixel[0] < 50 and pixel[1] > 80 and pixel[2] > 100)(img.getpixel((x, y)))
    ]
    tip_y = max(y for _, y in colored_pin_pixels)
    tip_xs = [x for x, y in colored_pin_pixels if y == tip_y]
    tip_x = (min(tip_xs) + max(tip_xs)) / 2

    assert tip_x == pytest.approx(map_center[0], abs=2)
    assert tip_y == pytest.approx(map_center[1], abs=2)


def test_ref_layout_horizontal_matches_reference_jpg() -> None:
    spec = _REF_LAYOUT["horizontal"]
    assert spec["out_w"] == 3508
    assert spec["out_h"] == 2480
    assert spec["footer_h"] == 135


def test_ref_layout_vertical_a4_aspect() -> None:
    spec = _REF_LAYOUT["vertical"]
    assert spec["out_w"] / spec["out_h"] == pytest.approx(2480 / 3508, rel=0.001)
    assert spec["footer_h"] / spec["out_h"] == pytest.approx(122 / 3508, rel=0.01)


def test_footer_logo_fills_bar_width() -> None:
    cap_w, cap_h = _map_capture_size("vertical", preview=False)
    img = _compose_ubicacion_image(
        SAMPLE_DATOS,
        "vertical",
        _fake_map_png(cap_w, cap_h),
        preview=False,
    )
    out_w, out_h, footer_h = _dimensions_for("vertical", preview=False)
    map_h = out_h - footer_h
    row_y = map_h + footer_h // 2
    xs = [x for x in range(out_w) if max(img.getpixel((x, row_y))) > 30]
    assert xs, "footer row should contain logo pixels"
    assert (max(xs) - min(xs)) >= out_w * 0.08
    assert max(img.getpixel((out_w // 2, row_y))) > 100


def test_normalize_map_screenshot_trims_left_gutter() -> None:
    combined = Image.new("RGB", (400, 200), (244, 251, 252))
    map_part = Image.new("RGB", (320, 200), (100, 150, 200))
    combined.paste(map_part, (80, 0))
    buf = BytesIO()
    combined.save(buf, format="PNG")
    normalized = _normalize_map_screenshot(buf.getvalue(), 320, 200)
    result = Image.open(BytesIO(normalized))
    assert result.size == (320, 200)
    assert not _is_gutter_pixel(*result.getpixel((0, 100)))
    assert result.getpixel((0, 100)) == (100, 150, 200)


@pytest.mark.parametrize("formato", ["vertical", "horizontal"])
def test_preview_and_export_reuse_the_same_map_extent(formato: str, monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.core.ubicaciones import cache as u_cache

    latitude, longitude = SAMPLE_DATOS["lat"], SAMPLE_DATOS["lon"]
    captured_sizes: list[tuple[int, int]] = []

    def fetch(_lat, _lon, width, height, _zoom, **_options):
        size = u_client._cap_fetch_size(width, height)
        captured_sizes.append(size)
        return _fake_map_png(*size, (100, 150, 200))

    u_cache._clear_ubicaciones_caches()
    monkeypatch.setattr(u_cache, "fetch_static_map", fetch)
    with (
        u_composer.render_ubicacion(SAMPLE_DATOS, formato, preview=True) as preview,
        u_composer.render_ubicacion(SAMPLE_DATOS, formato) as export,
    ):
        assert preview.size == _dimensions_for(formato, preview=True)[:2]
        assert export.size == _dimensions_for(formato)[:2]

    assert _map_cache_key(latitude, longitude, formato, preview=True) == _map_cache_key(latitude, longitude, formato, preview=False)
    assert captured_sizes == [u_client._cap_fetch_size(*_map_capture_size(formato))]


def test_output_pdf_filename_sanitizes_windows_invalid_chars() -> None:
    invalid = set('<>:"/\\|?*')

    assert _output_pdf_filename("A:B") == "A_B.pdf"
    assert _output_pdf_filename("A?B*C") == "A_B_C.pdf"
    assert _output_pdf_filename('A"B|C') == "A_B_C.pdf"
    assert _output_pdf_filename("A<B>C") == "A_B_C.pdf"
    assert _output_pdf_filename("A/B\\C") == "A_B_C.pdf"

    assert _output_pdf_filename("RA-10") == "RA-10.pdf"

    for cod in ["A:B", "A?B*C", 'A"B|C', "A<B>C", "A/B\\C", "RA-10", "ID 42"]:
        name = _output_pdf_filename(cod)
        assert not (invalid & set(name)), f"{name!r} still contains invalid chars"
        assert name.endswith(".pdf")


def test_compose_skips_resize_when_map_size_matches(monkeypatch: pytest.MonkeyPatch) -> None:
    out_w, out_h, footer_h = _dimensions_for("vertical", preview=False)
    map_h = out_h - footer_h
    resize_sizes: list[tuple[int, int]] = []
    original_resize = Image.Image.resize

    def tracked_resize(self, *args, **kwargs):
        size = args[0] if args else kwargs.get("size")
        if isinstance(size, tuple):
            resize_sizes.append(size)
        return original_resize(self, *args, **kwargs)

    monkeypatch.setattr(Image.Image, "resize", tracked_resize)
    _compose_ubicacion_image(
        SAMPLE_DATOS,
        "vertical",
        _fake_map_png(out_w, map_h),
        preview=False,
    )
    assert (out_w, map_h) not in resize_sizes


def test_compose_custom_styles() -> None:
    cap_w, cap_h = _map_capture_size("vertical", preview=True)
    custom_styles = {
        "texts": {
            "cod_componente": {"fontSize": 150, "bold": False, "color": "#FF0000", "offsetX": 10, "offsetY": -20, "visible": True},
            "direccion": {"visible": False},
        },
        "pin": {
            "color": "#00FF00",
            "scale": 0.20,
            "offsetX": -5,
            "offsetY": 15,
            "visible": True,
        },
        "map": {
            "overlayAlpha": 150,
            "overlayColor": "#0000FF",
        },
        "layout": {
            "yStart": 100,
            "lineSpacing": 150,
            "lineGap": 0.8,
        }
    }

    img = _compose_ubicacion_image(
        SAMPLE_DATOS,
        "vertical",
        _fake_map_png(cap_w, cap_h),
        preview=True,
        custom_styles=custom_styles,
    )
    assert img.size == _dimensions_for("vertical", preview=True)[:2]


def test_compose_rejects_unbounded_pin_scale() -> None:
    cap_w, cap_h = _map_capture_size("vertical", preview=True)
    with pytest.raises(ValueError, match=r"pin.scale"):
        _compose_ubicacion_image(
            SAMPLE_DATOS,
            "vertical",
            _fake_map_png(cap_w, cap_h),
            preview=True,
            custom_styles={"pin": {"scale": 1e8}},
        )
