from __future__ import annotations

import ctypes

import fitz
import pytest

from backend.core import printing
from tests.printing_fixtures import CountingSpool, FakeGdi, ModeSpool, OptionsSpool, PaperSpool


@pytest.fixture(autouse=True)
def _clear_printer_cache():
    printing.reset_printer_cache_for_tests()
    yield
    printing.reset_printer_cache_for_tests()


@pytest.fixture
def device(tmp_path, monkeypatch):
    source = tmp_path / "sellado.pdf"
    with fitz.open() as pdf:
        pdf.new_page(width=200, height=300)
        pdf.new_page(width=300, height=200)
        pdf.save(source)
    gdi = FakeGdi()
    monkeypatch.setattr(printing.sys, "platform", "win32")
    monkeypatch.setattr(printing, "list_printers", lambda: [{"name": "Prueba", "default": True}])
    monkeypatch.setattr(printing, "_gdi", lambda: gdi)
    return source, gdi


def test_print_queues_pages_in_copy_order_and_rotates_landscape(device):
    source, gdi = device
    result = printing.print_pdf(str(source), "Prueba", 2)
    assert result == {"queued": True, "job_id": 42, "printer_name": "Prueba", "copies": 2,
                      "pages": 2, "filename": "sellado.pdf"}
    bitmaps = [call for call in gdi.calls if call[0] == "bitmap"]
    assert len(bitmaps) == 4
    assert all(width < -height for _, width, height in bitmaps)
    assert bitmaps[:2] == bitmaps[2:]
    assert gdi.calls[-2:] == [("end",), ("close",)]
    assert ("abort",) not in gdi.calls


@pytest.mark.parametrize("failure", ["bitmap", "end"])
def test_failed_print_aborts_job_and_closes_device(device, failure):
    source, gdi = device
    gdi.fail = failure
    with pytest.raises(ValueError, match="No se pudo"):
        printing.print_pdf(str(source), "Prueba")
    assert gdi.calls[-2:] == [("abort",), ("close",)]


def test_cancel_between_pages_aborts_job(device):
    source, gdi = device
    cancelled = iter([False, False, True])
    with pytest.raises(ValueError, match="cancelada"):
        printing.print_pdf(str(source), "Prueba", cancelled=lambda: next(cancelled))
    assert len([call for call in gdi.calls if call[0] == "page"]) == 1
    assert gdi.calls[-2:] == [("abort",), ("close",)]


@pytest.mark.parametrize("copies", [0, 100, True, 1.5, "2"])
def test_invalid_copies_never_open_printer(device, copies):
    source, gdi = device
    with pytest.raises(ValueError, match="copias"):
        printing.print_pdf(str(source), "Prueba", copies)
    assert gdi.calls == []


def test_missing_printer_never_opens_device(device):
    source, gdi = device
    with pytest.raises(ValueError, match="impresora instalada"):
        printing.print_pdf(str(source), "Desconectada")
    assert gdi.calls == []


@pytest.mark.parametrize(("color", "duplex", "mode", "sides"), [
    ("monochrome", "long_edge", (1, 2, 1), 3),
    ("color", "short_edge", (2, 3, 1), 3),
    ("color", "none", (2, 1, 1), 2),
])
def test_print_options_and_separate_odd_copies(device, monkeypatch, color, duplex, mode, sides):
    from backend.handlers.printing import _print_pdf

    source, gdi = device
    spool = OptionsSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    with fitz.open() as pdf:
        page = pdf.new_page(width=100, height=100)
        page.draw_rect(page.rect, color=None, fill=(1, 0, 0))
        pdf.save(source)
    pixels = []
    draw = gdi.StretchDIBits

    def capture(*args):
        pixels.append(args[9][:3])
        return draw(*args)

    monkeypatch.setattr(gdi, "StretchDIBits", capture)
    result = _print_pdf({"pdf_path": str(source), "printer_name": "Prueba", "copies": 2,
                         "pages": [1], "color": color, "duplex": duplex})
    assert result["queued"] and result["pages"] == 1
    assert spool.modes == [mode]
    assert gdi.calls.count(("page",)) == sides
    assert len(pixels) == 2
    if color == "monochrome":
        assert all(0 < b == g == r < 255 for b, g, r in pixels)
    else:
        assert pixels == [b"\x00\x00\xff"] * 2


def test_print_modes_filter_driver_substitutions_by_paper_and_edge(device, monkeypatch):
    from backend.handlers.printing import _printers_list

    _, gdi = device
    spool = ModeSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    query = {"printer_name": "Prueba", "include_modes": True}
    result = _printers_list(query)
    modes = result["print_modes"]
    assert modes == [
        {"paper_size": "Letter", "color": "monochrome", "duplex": "none"},
        *[{"paper_size": "A4", "color": color, "duplex": duplex}
          for color in ("color", "monochrome") for duplex in ("none", "short_edge")],
    ]
    assert result["paper_sizes"] == ["Letter", "A4"]
    assert _printers_list({**query, "duplex": "short_edge"})["paper_sizes"] == ["A4"]
    assert _printers_list({**query, "orientation": "landscape"})["print_modes"] == modes[:1]
    assert "print_modes" not in _printers_list({**query, "include_modes": False})
    assert gdi.calls == []


def test_monochrome_simplex_printer_never_receives_color_or_duplex_requests(device, monkeypatch):
    spool = ModeSpool(color=0, duplex=0)
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    assert printing.supported_print_modes("Prueba", "portrait") == [
        {"paper_size": size, "color": "monochrome", "duplex": "none"} for size in ("Letter", "A4")
    ]
    assert set(spool.requests) == {(1, 1)}


def test_color_only_driver_cannot_silently_replace_monochrome(device, monkeypatch):
    source, gdi = device

    class ColorOnlySpool(ModeSpool):
        def DocumentPropertiesW(self, hwnd, handle, printer, output, source, flags):
            result = super().DocumentPropertiesW(hwnd, handle, printer, output, source, flags)
            if source is not None:
                printing._Devmode.from_buffer(output).dmColor = 2
            return result

    spool = ColorOnlySpool(duplex=0)
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    assert printing.supported_print_modes("Prueba", "portrait") == [
        {"paper_size": paper, "color": "color", "duplex": "none"} for paper in ("Letter", "A4")
    ]
    with pytest.raises(ValueError, match="blanco y negro"):
        printing.print_pdf(str(source), "Prueba", color="monochrome", paper_size="A4")
    assert gdi.calls == []


def test_mode_query_error_and_unknown_printer_never_assume_support(device, monkeypatch):
    spool = ModeSpool(duplex=-1)
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    with pytest.raises(ValueError, match="instalada"):
        printing.supported_print_modes("Desconectada", "portrait")
    assert spool.closed == 0
    with pytest.raises(ValueError, match="color y doble cara"):
        printing.supported_print_modes("Prueba", "portrait")
    assert spool.requests == []


def test_quality_query_and_print_use_validated_driver_configuration(device, monkeypatch):
    from backend.handlers.printing import _print_pdf, _printers_list

    source, gdi = device
    spool = ModeSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    mode = {"paper_size": "A4", "duplex": "none", "color": "color"}
    query = {"printer_name": "Prueba", "orientation": "portrait"}

    def qualities(name, base, requested=None):
        assert name == "Prueba"
        accepted = []
        for key, dpi in (("quality-Standard", 150), ("quality-HighQuality", 300), ("invalid", 72)):
            if requested is not None and key != requested:
                continue
            buf = ctypes.create_string_buffer(base.raw, len(base))
            dev = printing._Devmode.from_buffer(buf)
            dev.dmPrintQuality = dpi
            if key == "invalid":
                dev.dmColor = 1
            accepted.append(printing.Quality(key, key, dpi == 150, buf))
        return accepted

    monkeypatch.setattr(printing, "driver_qualities", qualities)
    result = _printers_list({**query, "quality_for": mode})
    assert result["qualities"] == [
        {"value": "quality-Standard", "label": "quality-Standard", "default": True},
        {"value": "quality-HighQuality", "label": "quality-HighQuality", "default": False},
    ]
    job = {**query, **mode, "pdf_path": str(source), "pages": [1]}
    for key in ("invalid", "removed"):
        with pytest.raises(ValueError, match="calidad elegida"):
            _print_pdf({**job, "driver_quality": key})
    with pytest.raises(ValueError, match="una sola calidad"):
        _print_pdf({**job, "quality": "draft", "driver_quality": "quality-HighQuality"})
    assert gdi.calls == []

    def verify_mode(*args):
        dev = ctypes.cast(args[3], ctypes.POINTER(printing._Devmode)).contents
        assert (dev.dmPrintQuality, dev.dmPaperSize, dev.dmColor, dev.dmDuplex) == (300, 9, 2, 1)
        return 1

    monkeypatch.setattr(gdi, "CreateDCW", verify_mode)
    assert _print_pdf({**job, "driver_quality": "quality-HighQuality"})["queued"]
    assert ("bitmap", 1000, -1500) in gdi.calls


@pytest.mark.parametrize("substitute", [True, False])
def test_resolution_must_survive_validation_without_resetting_color(device, monkeypatch, substitute):
    class ResolutionSpool(ModeSpool):
        def DocumentPropertiesW(self, hwnd, handle, printer, output, source, flags):
            result = super().DocumentPropertiesW(hwnd, handle, printer, output, source, flags)
            if source is not None and substitute and printing._Devmode.from_buffer(output).dmPrintQuality == 1200:
                printing._Devmode.from_buffer(output).dmPrintQuality = 600
            return result

    spool = ResolutionSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    base = printing._devmode("Prueba", "none", None, "monochrome", "A4", "portrait")
    original = base.raw
    converted = ctypes.create_string_buffer(base.raw, len(base))
    printing._Devmode.from_buffer(converted).dmColor = 2
    option = printing.Quality("dpi-1200x600", "1200 x 600 ppp", False, converted)
    monkeypatch.setattr(printing, "driver_qualities", lambda *args: [option])
    choices = printing._compatible_qualities("Prueba", base)
    if substitute:
        assert choices == []
    else:
        [choice] = choices
        dev = printing._Devmode.from_buffer(choice.devmode)
        assert (dev.dmColor, dev.dmPrintQuality, dev.dmYResolution) == (1, 1200, 600)
    assert base.raw == original


def test_printer_list_only_queries_selected_printer_and_filters_modes(device, monkeypatch):
    from backend.handlers.printing import _printers_list

    _, gdi = device
    spool = PaperSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    assert _printers_list({}) == {"printers": [{"name": "Prueba", "default": True}]}
    with pytest.raises(ValueError, match="instalada"):
        _printers_list({"printer_name": "Desconectada"})
    assert spool.closed == 0
    query = {"printer_name": "Prueba"}
    assert _printers_list(query)["paper_sizes"] == ["Letter", "A4"]
    assert spool.closed == 4
    assert _printers_list({**query, "duplex": "long_edge"})["paper_sizes"] == ["A4"]
    assert _printers_list({**query, "orientation": "landscape"})["paper_sizes"] == ["Letter"]
    assert _printers_list({**query, "duplex": "short_edge", "orientation": "landscape"})["paper_sizes"] == []
    assert gdi.calls == []


@pytest.mark.parametrize("count", [-1, 0])
def test_printer_capability_error_does_not_fall_back_to_all_papers(device, monkeypatch, count):
    spool = PaperSpool()
    monkeypatch.setattr(spool, "DeviceCapabilitiesW", lambda *args: count)
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    with pytest.raises(ValueError, match="tamaños de papel"):
        printing.supported_paper_sizes("Prueba", "none", "portrait")
    assert spool.closed == 1


def test_paper_orientation_and_physical_margins_reach_printer(device, monkeypatch):
    from backend.handlers.printing import _print_pdf

    source, gdi = device
    spool = OptionsSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    caps = {8: 2910, 10: 2040, 88: 254, 90: 254, 110: 2970, 111: 2100, 112: 30, 113: 30}
    monkeypatch.setattr(gdi, "GetDeviceCaps", lambda dc, index: caps[index])
    targets = []
    monkeypatch.setattr(gdi, "StretchDIBits", lambda *args: targets.append(args[1:5]) or 1)
    margins = {"top": 10, "right": 20, "bottom": 10, "left": 10}
    assert printing._print_area(gdi, 1, dict.fromkeys(margins, 0)) == (0, 0, 2910, 2040, 254, 254)
    assert printing._print_area(gdi, 1, margins) == (70, 70, 2670, 1900, 254, 254)
    result = _print_pdf({"pdf_path": str(source), "printer_name": "Prueba", "pages": [1],
                         "color": "color", "duplex": "none", "paper_size": "A4",
                         "orientation": "landscape", "margins_mm": margins})
    assert result["queued"] and spool.paper == [(9, 2)]
    x, y, width, _ = targets[0]
    height = 0
    for left, top, band_width, band_height in targets:
        assert (left, top, band_width) == (x, y + height, width)
        height += band_height
    assert height == 1900 and y == 70
    assert width == pytest.approx(height * 2 / 3, abs=2)
    assert x == 70 + (2670 - width) // 2


@pytest.mark.parametrize(("dpi_x", "dpi_y", "quality"), [
    (300, 300, "quality-Draft"),
    (600, 600, "quality-Standard"),
    (1200, 600, "dpi-1200x600"),
    (600, 1200, "dpi-600x1200"),
    (1200, 1200, "dpi-1200x1200"),
])
def test_pdf_raster_uses_native_print_grid_and_one_page(device, monkeypatch, dpi_x, dpi_y, quality):
    source, gdi = device
    spool = ModeSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    monkeypatch.setattr(printing, "driver_qualities", lambda name, base, key: [printing.Quality(key, key, True, base)])
    caps = {8: 2 * dpi_x, 10: 3 * dpi_y, 88: dpi_x, 90: dpi_y}
    monkeypatch.setattr(gdi, "GetDeviceCaps", lambda dc, index: caps[index])
    bands = []

    def capture(dc, x, y, w, h, sx, sy, sw, sh, data, info, *args):
        assert (x, y, w, h) == (0, sum(bands), sw, sh)
        assert (sw, sh) == (info._obj.width, -info._obj.height)
        assert sw == 2 * dpi_x and sw * sh <= printing._BAND_PIXELS
        assert len(data) == sw * sh * 4
        bands.append(h)
        return sh

    monkeypatch.setattr(gdi, "StretchDIBits", capture)
    result = printing.print_pdf(str(source), "Prueba", pages=[1], driver_quality=quality, orientation="portrait")
    assert result["pages"] == 1 and gdi.calls.count(("page",)) == 1
    assert sum(bands) == 3 * dpi_y


def test_resolution_substitution_rejected_before_queueing(device, monkeypatch):
    source, gdi = device
    spool = ModeSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    monkeypatch.setattr(printing, "driver_qualities", lambda name, base, key: [printing.Quality(key, key, True, base)])
    with pytest.raises(ValueError, match="cambió la resolución"):
        printing.print_pdf(str(source), "Prueba", driver_quality="dpi-1200x600", orientation="portrait")
    assert gdi.calls == [("open", "Prueba"), ("close",)]


def test_large_native_page_can_cancel_after_one_bounded_band(device, monkeypatch):
    source, gdi = device
    with fitz.open() as pdf:
        pdf.new_page(width=595.28, height=841.89)
        pdf.save(source)
    caps = {8: 9921, 10: 14031, 88: 1200, 90: 1200, 110: 9921, 111: 14031, 112: 0, 113: 0}
    monkeypatch.setattr(gdi, "GetDeviceCaps", lambda dc, index: caps[index])
    bands = []
    monkeypatch.setattr(gdi, "StretchDIBits", lambda *args: bands.append(args[7:9]) or args[8])
    margins = dict.fromkeys(("top", "left", "bottom", "right"), 0)
    with pytest.raises(ValueError, match="cancelada"):
        printing.print_pdf(str(source), "Prueba", margins_mm=margins, cancelled=lambda: bool(bands))
    [(width, height)] = bands
    assert width > 9900 and width * height <= printing._BAND_PIXELS
    assert gdi.calls[-2:] == [("abort",), ("close",)]


@pytest.mark.parametrize("rotate", [True, False])
def test_rendered_bands_reassemble_without_lost_or_repeated_rows(device, monkeypatch, rotate):
    _, gdi = device
    monkeypatch.setattr(printing, "_BAND_PIXELS", 37 * 300)
    with fitz.open() as pdf:
        page = pdf.new_page(width=200, height=300)
        for y in range(0, 300, 3):
            page.draw_rect((0, y, 200, y + 3), color=None, fill=(y / 300, 0, 1 - y / 300))
        page.draw_rect((17, 0, 31, 300), color=None, fill=(0, 1, 0))
        width, height = (300, 200) if rotate else (200, 300)
        area = printing._PrintArea(0, 0, width, height, 600, 600)
        parts = []
        monkeypatch.setattr(gdi, "StretchDIBits", lambda *args: parts.append(args[9]) or args[8])
        printing._draw_native_page(gdi, None, page, area, rotate, "color", None)
        expected = page.get_pixmap(matrix=fitz.Matrix(90 if rotate else 0))
        assert len(parts) > 1
        pixels = b"".join(parts)
        assert pixels[2::4] == expected.samples[0::3]
        assert pixels[1::4] == expected.samples[1::3]
        assert pixels[0::4] == expected.samples[2::3]


@pytest.mark.parametrize("margins", [
    {"left": 1},
    {"left": -1, "right": 0, "top": 0, "bottom": 0},
    {"left": True, "right": 0, "top": 0, "bottom": 0},
    {"left": 101, "right": 0, "top": 0, "bottom": 0},
    {"left": 80, "right": 68, "top": 0, "bottom": 0},
])
def test_invalid_margins_never_start_job(device, monkeypatch, margins):
    source, gdi = device
    caps = {8: 1480, 10: 2100, 88: 254, 90: 254, 110: 1480, 111: 2100, 112: 0, 113: 0}
    monkeypatch.setattr(gdi, "GetDeviceCaps", lambda dc, index: caps[index])
    with pytest.raises(ValueError, match=r"margen|márgenes"):
        printing.print_pdf(str(source), "Prueba", margins_mm=margins)
    assert gdi.calls == [("open", "Prueba"), ("close",)]


@pytest.mark.parametrize(("field", "value", "error"), [
    ("dmPaperSize", 9, "tamaño de papel"),
    ("dmOrientation", 1, "orientación"),
])
def test_driver_substitution_stops_print_job(device, monkeypatch, field, value, error):
    source, gdi = device

    class SubstitutingSpool(OptionsSpool):
        def DocumentPropertiesW(self, hwnd, handle, printer, output, source, flags):
            result = super().DocumentPropertiesW(hwnd, handle, printer, output, source, flags)
            if source is not None:
                setattr(printing._Devmode.from_buffer(output), field, value)
            return result

    spool = SubstitutingSpool()
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    with pytest.raises(ValueError, match=error):
        printing.print_pdf(str(source), "Prueba", duplex="none", color="color",
                           paper_size="A5", orientation="landscape")
    assert gdi.calls == []


def test_rejected_duplex_and_invalid_color_never_start_job(device, monkeypatch):
    source, gdi = device
    spool = OptionsSpool(reject_duplex=True)
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    with pytest.raises(ValueError, match="modo de caras"):
        printing.print_pdf(str(source), "Prueba", duplex="long_edge", color="color")
    with pytest.raises(ValueError, match="color"):
        printing.print_pdf(str(source), "Prueba", color="sepia")
    assert gdi.calls == []


def test_printer_enumeration_uses_registry_and_identifies_default(monkeypatch):
    class Spool:
        printers = (printing._PrinterInfo * 2)(printing._PrinterInfo("Uno", None, 0), printing._PrinterInfo("Dos", None, 0))

        def EnumPrintersW(self, flags, name, level, buffer, size, needed, count):
            assert (flags, level) == (6, 4)
            needed._obj.value = ctypes.sizeof(self.printers)
            count._obj.value = 2
            if buffer is not None:
                ctypes.memmove(buffer, self.printers, needed._obj.value)
                return 1
            return 0

        def GetDefaultPrinterW(self, buffer, size):
            size._obj.value = 4
            if buffer is not None:
                buffer.value = "Dos"
                return 1
            return 0

    monkeypatch.setattr(printing.sys, "platform", "win32")
    monkeypatch.setattr(printing, "_spool", Spool)
    assert printing.list_printers() == [{"name": "Uno", "default": False}, {"name": "Dos", "default": True}]


def test_non_windows_does_not_offer_printing(monkeypatch):
    monkeypatch.setattr(printing.sys, "platform", "linux")
    assert printing.list_printers() == []
    with pytest.raises(ValueError, match="Windows"):
        printing.print_pdf("reporte.pdf", "Prueba")


def test_printer_list_reuses_cache_until_reset_or_expiry(monkeypatch):
    spool = CountingSpool()
    monkeypatch.setattr(printing.sys, "platform", "win32")
    monkeypatch.setattr(printing, "_spool", lambda: spool)
    now = 100.0
    monkeypatch.setattr(printing.time, "monotonic", lambda: now)
    expected = [{"name": "Uno", "default": False}]
    assert printing.list_printers() == expected
    assert printing.list_printers() == expected
    assert spool.enum_calls == 2

    printing.reset_printer_cache_for_tests()
    assert printing.list_printers() == expected
    assert spool.enum_calls == 4

    now += printing._PRINTERS_CACHE_TTL_SECONDS
    assert printing.list_printers() == expected
    assert spool.enum_calls == 6
