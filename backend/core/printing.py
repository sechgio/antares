from __future__ import annotations

import ctypes
import sys
import threading
import time
from collections.abc import Callable
from ctypes import wintypes
from pathlib import Path
from typing import Any

import pymupdf as fitz
from PIL import Image

from backend.core.print_quality import Quality, driver_qualities
from backend.core.print_win32 import (
    _BitmapInfo,
    _Devmode,
    _DocInfo,
    _gdi,
    _JobInfo,
    _print_area,
    _PrintArea,
    _printer_port,
    _PrinterInfo,
    _spool,
    _supports_feature,
)
from backend.core.print_win32 import (
    _PrinterInfo5 as _PrinterInfo5,
)


class _UnsupportedPrintMode(ValueError):
    pass


_DM_ORIENTATION = 0x00000001
_DM_PAPERSIZE = 0x00000002
_DM_PAPERLENGTH = 0x00000004
_DM_PAPERWIDTH = 0x00000008
_DM_FORMNAME = 0x00010000
_PAPER_CODES = {"Letter": 1, "Legal": 5, "A3": 8, "A4": 9, "A5": 11, "Folio": 14}
_DC_PAPERSIZE = 3
_DC_DUPLEX = 7
_DC_COLORDEVICE = 32
# @external(Win32) DC_PAPERSIZE usa décimas de milímetro. Algunos controladores asignan códigos propios a Carta y Legal.
_PAPER_DIMENSIONS = {"Letter": (2159, 2794), "Legal": (2159, 3556), "A3": (2970, 4200),
                     "A4": (2100, 2970), "A5": (1480, 2100), "Folio": (2159, 3302)}
_ORIENTATION_CODES = {"portrait": 1, "landscape": 2}
_DM_COLOR = 0x00000800
_DM_DUPLEX = 0x00001000
_DM_PRINTQUALITY = 0x00000400
_DM_YRESOLUTION = 0x00002000
_DM_OUT_BUFFER = 2
_DM_IN_BUFFER = 8
_COLOR_CODES = {"monochrome": 1, "color": 2}
_QUALITY_DPI = {"draft": 120, "normal": 150, "high": 300}
_DUPLEX_CODES = {"none": 1, "long_edge": 2, "short_edge": 3}


_PRINTERS_CACHE_TTL_SECONDS = 30.0
_printers_cache: tuple[float, list[dict[str, str | bool]]] | None = None
_printers_cache_lock = threading.Lock()


def reset_printer_cache_for_tests() -> None:
    global _printers_cache
    with _printers_cache_lock:
        _printers_cache = None


def printer_job_status(printer_name: str, job_name: str) -> dict[str, str | int | bool]:
    """La ausencia en la cola no demuestra que el papel se imprimió."""
    if sys.platform != "win32":
        return {"uncertain": True, "reason": "El spooler requiere Windows"}
    spool = _spool()
    handle = wintypes.HANDLE()
    if not spool.OpenPrinterW(printer_name, ctypes.byref(handle), None):
        return {"uncertain": True, "reason": "La impresora no está disponible"}
    try:
        needed, count = wintypes.DWORD(), wintypes.DWORD()
        spool.EnumJobsW(handle, 0, 512, 1, None, 0, ctypes.byref(needed), ctypes.byref(count))
        if not needed.value or needed.value > 4 * 1024 * 1024:
            return {"uncertain": True, "reason": "El trabajo no se encontró en la cola; comprueba la impresora"}
        buffer = ctypes.create_string_buffer(needed.value)
        if not spool.EnumJobsW(handle, 0, 512, 1, buffer, len(buffer), ctypes.byref(needed), ctypes.byref(count)):
            return {"uncertain": True, "reason": "No se pudo consultar la cola de impresión"}
        jobs = ctypes.cast(buffer, ctypes.POINTER(_JobInfo))
        for index in range(count.value):
            job = jobs[index]
            if job.document == job_name:
                return {"submitted": True, "job_id": int(job.id), "printer_name": printer_name,
                        "spooler_status": int(job.status), "pages_printed": int(job.pages_printed),
                        "status_text": job.status_text or "En la cola de Windows"}
        return {"uncertain": True, "reason": "El trabajo ya no está en la cola; comprueba la impresora antes de repetir"}
    finally:
        spool.ClosePrinter(handle)


def list_printers() -> list[dict[str, str | bool]]:
    if sys.platform != "win32":
        return []
    global _printers_cache
    with _printers_cache_lock:
        now = time.monotonic()
        if _printers_cache is None or now - _printers_cache[0] >= _PRINTERS_CACHE_TTL_SECONDS:
            _printers_cache = (now, _enum_printers())
        return list(_printers_cache[1])


def _enum_printers() -> list[dict[str, str | bool]]:
    spool = _spool()
    needed, count = wintypes.DWORD(), wintypes.DWORD()
    found = spool.EnumPrintersW(6, None, 4, None, 0, ctypes.byref(needed), ctypes.byref(count))
    if not needed.value:
        if not found and ctypes.get_last_error() not in (0, 122):
            raise ctypes.WinError()
        return []
    buffer = ctypes.create_string_buffer(needed.value)
    if not spool.EnumPrintersW(6, None, 4, buffer, len(buffer), ctypes.byref(needed), ctypes.byref(count)):
        raise ctypes.WinError()
    size = wintypes.DWORD()
    spool.GetDefaultPrinterW(None, ctypes.byref(size))
    default = ""
    if size.value:
        name = ctypes.create_unicode_buffer(size.value)
        if spool.GetDefaultPrinterW(name, ctypes.byref(size)):
            default = name.value
    printers = ctypes.cast(buffer, ctypes.POINTER(_PrinterInfo))
    return [{"name": str(printers[i].name), "default": printers[i].name == default} for i in range(count.value)]


def _parse_pages(pages: Any, total: int) -> list[int] | None:
    if pages is None or pages == "":
        return None
    wanted: set[int] = set()
    if isinstance(pages, str):
        for part in pages.split(","):
            part = part.strip()
            if not part:
                continue
            if "-" in part:
                try:
                    start_s, end_s = part.split("-", 1)
                    start, end = int(start_s), int(end_s)
                except ValueError:
                    raise ValueError(f"Rango de páginas inválido: {part}") from None
                if start < 1 or end > total or start > end:
                    raise ValueError(f"Rango de páginas fuera de 1-{total}: {part}")
                wanted.update(range(start, end + 1))
            else:
                try:
                    wanted.add(int(part))
                except ValueError:
                    raise ValueError(f"Página inválida: {part}") from None
    elif isinstance(pages, list) and all(isinstance(p, int) and not isinstance(p, bool) for p in pages):
        wanted.update(pages)
    else:
        raise ValueError("pages debe ser una lista de números o un rango como '1-3,5'")
    if not wanted or min(wanted) < 1 or max(wanted) > total:
        raise ValueError(f"Las páginas deben estar entre 1 y {total}")
    return sorted(p - 1 for p in wanted)


def _apply_options(dev: _Devmode, duplex: str | None, quality: str | None, color: str | None) -> None:
    if color is not None:
        dev.dmFields |= _DM_COLOR
        dev.dmColor = _COLOR_CODES[color]
    if duplex is not None:
        dev.dmFields |= _DM_DUPLEX
        dev.dmDuplex = _DUPLEX_CODES[duplex]
    if quality is not None:
        dpi = _QUALITY_DPI[quality]
        dev.dmFields |= _DM_PRINTQUALITY | _DM_YRESOLUTION
        dev.dmPrintQuality = dpi
        dev.dmYResolution = dpi
    dev.dmCopies = 1


def _printer_papers(printer_name: str, orientation: str) -> tuple[str, list[str]]:
    if not printer_name or printer_name not in {p["name"] for p in list_printers()}:
        raise ValueError("Selecciona una impresora instalada en Windows")
    if orientation not in _ORIENTATION_CODES:
        raise ValueError("Revisa la orientación y el modo de caras.")
    spool = _spool()
    port = _printer_port(spool, printer_name)
    # @external(Win32) DeviceCapabilitiesW no recibe el tamaño del búfer. Los identificadores de papel son WORD.
    sizes = (wintypes.POINT * 65536)()
    count = spool.DeviceCapabilitiesW(printer_name, port, _DC_PAPERSIZE, sizes, None)
    if not 0 < count <= len(sizes):
        raise ValueError("Windows no informó los tamaños de papel de esta impresora.")
    dimensions = {(s.x, s.y) for s in sizes[:count]}
    return port, [paper for paper, size in _PAPER_DIMENSIONS.items() if size in dimensions]


def supported_paper_sizes(printer_name: str, duplex: str, orientation: str) -> list[str]:
    if duplex not in _DUPLEX_CODES:
        raise ValueError("Revisa el modo de caras.")
    _, papers = _printer_papers(printer_name, orientation)
    accepted = []
    for paper in papers:
        try:
            _devmode(printer_name, duplex, None, paper_size=paper, orientation=orientation)
        except _UnsupportedPrintMode:
            continue
        accepted.append(paper)
    return accepted


def supported_print_modes(printer_name: str, orientation: str) -> list[dict[str, str]]:
    port, papers = _printer_papers(printer_name, orientation)
    spool = _spool()
    colors = ("color", "monochrome") if _supports_feature(spool, printer_name, port, _DC_COLORDEVICE) else ("monochrome",)
    sides = tuple(_DUPLEX_CODES) if _supports_feature(spool, printer_name, port, _DC_DUPLEX) else ("none",)
    modes = []
    for paper in papers:
        for color in colors:
            for duplex in sides:
                try:
                    _devmode(printer_name, duplex, None, color, paper, orientation)
                except _UnsupportedPrintMode:
                    continue
                modes.append({"paper_size": paper, "color": color, "duplex": duplex})
    return modes


def _check_driver_options(dev: _Devmode, duplex: str | None, color: str | None) -> None:
    if duplex is not None:
        actual_duplex = dev.dmDuplex if dev.dmFields & _DM_DUPLEX else _DUPLEX_CODES["none"]
        if actual_duplex != _DUPLEX_CODES[duplex]:
            raise _UnsupportedPrintMode("La impresora no admite el modo de caras seleccionado. Revisa las opciones de impresión.")
    actual_color = dev.dmColor if dev.dmFields & _DM_COLOR else _COLOR_CODES["monochrome"]
    if color == "color" and actual_color != _COLOR_CODES[color]:
        raise _UnsupportedPrintMode("La impresora no admite la impresión a color. Elige blanco y negro.")
    if color == "monochrome" and actual_color != _COLOR_CODES[color]:
        raise _UnsupportedPrintMode("La impresora no aceptó la impresión en blanco y negro.")


def _set_paper(dev: _Devmode, size: str | None, orientation: str | None) -> None:
    if size is not None:
        if size not in _PAPER_CODES:
            raise ValueError("Tamaño de papel desconocido")
        dev.dmFields &= ~(_DM_PAPERLENGTH | _DM_PAPERWIDTH | _DM_FORMNAME)
        dev.dmFields |= _DM_PAPERSIZE
        dev.dmPaperSize = _PAPER_CODES[size]
    if orientation is not None:
        if orientation not in _ORIENTATION_CODES:
            raise ValueError("Orientación de papel desconocida")
        dev.dmFields |= _DM_ORIENTATION
        dev.dmOrientation = _ORIENTATION_CODES[orientation]


def _check_paper(dev: _Devmode, size: str | None, orientation: str | None) -> None:
    if size and (not dev.dmFields & _DM_PAPERSIZE or dev.dmPaperSize != _PAPER_CODES[size]):
        raise _UnsupportedPrintMode(f"La impresora no admite el tamaño de papel seleccionado ({size}).")
    if orientation and (not dev.dmFields & _DM_ORIENTATION or dev.dmOrientation != _ORIENTATION_CODES[orientation]):
        raise _UnsupportedPrintMode("La impresora no admite la orientación seleccionada.")


def _devmode(printer_name: str, duplex: str | None, quality: str | None, color: str | None = None,
             paper_size: str | None = None, orientation: str | None = None) -> ctypes.Array[Any] | None:
    if (duplex, quality, color, paper_size, orientation) == (None,) * 5:
        return None
    spool = _spool()
    handle = wintypes.HANDLE()
    if not spool.OpenPrinterW(printer_name, ctypes.byref(handle), None):
        raise ValueError("No se pudo abrir la impresora para configurar opciones")
    try:
        needed = spool.DocumentPropertiesW(0, handle, printer_name, None, None, 0)
        if needed <= 0:
            raise ValueError("No se pudo consultar la configuración de la impresora")
        buf = ctypes.create_string_buffer(max(needed, ctypes.sizeof(_Devmode)))
        if spool.DocumentPropertiesW(0, handle, printer_name, buf, None, _DM_OUT_BUFFER) != 1:
            raise ValueError("No se pudo leer la configuración de la impresora")
        dev = ctypes.cast(buf, ctypes.POINTER(_Devmode)).contents
        _apply_options(dev, duplex, quality, color)
        _set_paper(dev, paper_size, orientation)
        if spool.DocumentPropertiesW(0, handle, printer_name, buf, buf, _DM_IN_BUFFER | _DM_OUT_BUFFER) != 1:
            raise ValueError("La impresora no aceptó las opciones de impresión")
        _check_driver_options(dev, duplex, color)
        _check_paper(dev, paper_size, orientation)
        return buf
    finally:
        spool.ClosePrinter(handle)


def _keeps_settings(original: _Devmode, buffer: ctypes.Array[Any]) -> bool:
    dev = _Devmode.from_buffer(buffer)
    if dev.dmSize + dev.dmDriverExtra > len(buffer):
        raise ValueError("El controlador devolvió una configuración de impresión incompleta.")
    required = original.dmFields & (_DM_PAPERSIZE | _DM_ORIENTATION | _DM_DUPLEX | _DM_COLOR)
    if dev.dmCopies > 1 or dev.dmFields & required != required:
        return False
    return all(getattr(original, field) == getattr(dev, field) for field in
               ("dmPaperSize", "dmOrientation", "dmDuplex", "dmColor"))


def _set_resolution(printer: str, base: ctypes.Array[Any], option: Quality) -> Quality | None:
    # @external(PrintTicket) Algunos controladores restablecen el color al convertir el ticket a DEVMODE.
    x, y = (int(n) for n in option.key[4:].split("x"))
    buf = ctypes.create_string_buffer(bytes(base), len(base))
    dev = _Devmode.from_buffer(buf)
    fields = _DM_PRINTQUALITY | _DM_YRESOLUTION
    dev.dmFields |= fields
    dev.dmPrintQuality, dev.dmYResolution = x, y
    spool = _spool()
    handle = wintypes.HANDLE()
    if not spool.OpenPrinterW(printer, ctypes.byref(handle), None):
        raise ValueError("No se pudo abrir la impresora para confirmar la resolución.")
    try:
        if spool.DocumentPropertiesW(0, handle, printer, buf, buf, _DM_IN_BUFFER | _DM_OUT_BUFFER) != 1:
            raise ValueError("No se pudo confirmar la resolución con la impresora.")
        if dev.dmFields & fields != fields or (dev.dmPrintQuality, dev.dmYResolution) != (x, y):
            return None
        return option._replace(devmode=buf)
    finally:
        spool.ClosePrinter(handle)


def _compatible_qualities(printer: str, base: ctypes.Array[Any], requested: str | None = None) -> list[Quality]:
    original = _Devmode.from_buffer(base)
    accepted = []
    for option in driver_qualities(printer, base, requested):
        if _keeps_settings(original, option.devmode):
            accepted.append(option)
        elif option.key.startswith("dpi-"):
            resolved = _set_resolution(printer, base, option)
            if resolved and _keeps_settings(original, resolved.devmode):
                accepted.append(resolved)
    return accepted


def print_qualities(printer: str, paper_size: str, orientation: str, color: str, duplex: str) -> list[dict[str, str | bool]]:
    if not printer or printer not in {p["name"] for p in list_printers()}:
        raise ValueError("Selecciona una impresora instalada en Windows")
    _validate_print_options(1, duplex, None, color)
    base = _devmode(printer, duplex, None, color, paper_size, orientation)
    if base is None:
        raise ValueError("Falta la configuración de la impresora.")
    return [{"value": item.key, "label": item.label, "default": item.default}
            for item in _compatible_qualities(printer, base)]


def _apply_driver_quality(printer: str, base: ctypes.Array[Any] | None, requested: str,
                          quality: str | None) -> ctypes.Array[Any]:
    if quality is not None or base is None:
        raise ValueError("Selecciona una sola calidad y la configuración de impresión completa.")
    options = _compatible_qualities(printer, base, requested)
    if not options:
        raise ValueError("La calidad elegida ya no es compatible. Revisa las opciones de impresión.")
    return options[0].devmode


def _validate_print_options(copies: int, duplex: str | None, quality: str | None, color: str | None) -> None:
    if not isinstance(copies, int) or isinstance(copies, bool) or not 1 <= copies <= 99:
        raise ValueError("Las copias deben ser un entero entre 1 y 99")
    if duplex is not None and duplex not in _DUPLEX_CODES:
        raise ValueError("duplex debe ser 'none', 'long_edge' o 'short_edge'")
    if color is not None and color not in _COLOR_CODES:
        raise ValueError("color debe ser 'color' o 'monochrome'")
    if quality is not None and quality not in _QUALITY_DPI:
        raise ValueError("quality debe ser 'draft', 'normal' o 'high'")


def _separate_copies(gdi: Any, dc: Any, duplex: str | None, pages: int,
                     cancelled: Callable[[], bool] | None) -> None:
    if duplex in ("long_edge", "short_edge") and pages % 2:
        if cancelled and cancelled():
            raise ValueError("Impresión cancelada")
        if gdi.StartPage(dc) <= 0 or gdi.EndPage(dc) <= 0:
            raise ValueError("No se pudieron separar las copias a doble cara")


_BAND_PIXELS = 2_000_000


def _draw_bitmap(gdi: Any, dc: Any, image: Image.Image, color: str | None,
                 target: tuple[int, int, int, int]) -> None:
    if color == "monochrome":
        image = image.convert("L").convert("RGB")
    bitmap = image.tobytes("raw", "BGRX")
    header = _BitmapInfo(ctypes.sizeof(_BitmapInfo), image.width, -image.height, 1, 32, 0, len(bitmap), 0, 0, 0, 0)
    drawn = gdi.StretchDIBits(dc, *target, 0, 0, image.width, image.height, bitmap,
                            ctypes.byref(header), 0, 0x00CC0020)
    if drawn in (0, -1):
        raise ValueError("No se pudo enviar la página a la impresora")


def _render_band(display: Any, matrix: Any, width: int, top: int, bottom: int) -> Image.Image:
    # @external(MuPDF) El redondeo de los límites del recorte puede dejar huecos entre franjas contiguas.
    clip = fitz.Rect(0, top - 2, width, bottom + 2) * ~matrix
    pix = display.get_pixmap(matrix=matrix, colorspace=fitz.csRGB, alpha=False, clip=clip)
    if pix.x > 0 or pix.y > top or pix.x + pix.width < width or pix.y + pix.height < bottom:
        raise ValueError("No se pudo procesar la página completa a la resolución elegida.")
    image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    return image.crop((-pix.x, top - pix.y, width - pix.x, bottom - pix.y))


def _draw_native_page(gdi: Any, dc: Any, page: Any, area: _PrintArea, rotate: bool, color: str | None,
                      cancelled: Callable[[], bool] | None) -> None:
    pw, ph = page.rect.width, page.rect.height
    x, y, width, height = area.fit(ph, pw) if rotate else area.fit(pw, ph)
    matrix = fitz.Matrix(0, height / pw, -width / ph, 0, width, 0) if rotate else fitz.Matrix(width / pw, height / ph)
    rows = _BAND_PIXELS // width
    if not rows:
        raise ValueError("La impresora informó un ancho de página excesivo.")
    display = page.get_displaylist()
    for top in range(0, height, rows):
        if cancelled and cancelled():
            raise ValueError("Impresión cancelada")
        bottom = min(top + rows, height)
        image = _render_band(display, matrix, width, top, bottom)
        _draw_bitmap(gdi, dc, image, color, (x, y + top, width, bottom - top))


def _draw_legacy_page(gdi: Any, dc: Any, page: Any, area: _PrintArea, rotate: bool, color: str | None, dpi: int) -> None:
    if page.rect.width * page.rect.height * (dpi / 72) ** 2 > 32_000_000:
        raise ValueError("La página excede el tamaño máximo de impresión")
    matrix = fitz.Matrix(dpi / 72, dpi / 72).prerotate(90 if rotate else 0)
    pix = page.get_pixmap(matrix=matrix, colorspace=fitz.csRGB, alpha=False)
    image = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    _draw_bitmap(gdi, dc, image, color, area.fit(pix.width, pix.height))


def print_pdf(pdf_path: str, printer_name: str, copies: int = 1,
              cancelled: Callable[[], bool] | None = None, *,
              pages: Any = None, duplex: str | None = None, color: str | None = None,
              paper_size: str | None = None, orientation: str | None = None,
              margins_mm: dict[str, float] | None = None,
              quality: str | None = None, driver_quality: str | None = None, job_name: str | None = None,
              on_submitted: Callable[[int], None] | None = None) -> dict[str, str | int | bool]:
    if sys.platform != "win32":
        raise ValueError("La impresión de PDFs requiere Windows")
    if not printer_name or printer_name not in {p["name"] for p in list_printers()}:
        raise ValueError("Selecciona una impresora instalada en Windows")
    _validate_print_options(copies, duplex, quality, color)
    source = Path(pdf_path)
    if not source.is_file() or source.is_symlink() or any(p.is_symlink() for p in source.parents):
        raise ValueError("Selecciona un PDF disponible sin enlaces simbólicos")
    if source.stat().st_size > 100 * 1024 * 1024:
        raise ValueError("El PDF excede el máximo de 100 MiB")
    native = driver_quality is not None or (quality is None and margins_mm is not None)
    with fitz.open(source) as document:
        if not document.is_pdf or document.needs_pass or not 1 <= len(document) <= 200:
            raise ValueError("La impresión requiere un PDF sin contraseña de 1 a 200 páginas")
        wanted = _parse_pages(pages, len(document))
        page_indexes = wanted if wanted is not None else list(range(len(document)))
        gdi = _gdi()
        devmode = _devmode(printer_name, duplex, quality, color, paper_size, orientation)
        if driver_quality is not None:
            devmode = _apply_driver_quality(printer_name, devmode, driver_quality, quality)
        dc = gdi.CreateDCW("WINSPOOL", printer_name, None,
                           ctypes.cast(devmode, ctypes.c_void_p) if devmode is not None else None)
        if not dc:
            raise ValueError("No se pudo abrir la impresora seleccionada")
        started = False
        try:
            area = _print_area(gdi, dc, margins_mm, driver_quality)
            if cancelled and cancelled():
                raise ValueError("Impresión cancelada")
            info = _DocInfo(ctypes.sizeof(_DocInfo), job_name or source.name, None, None, 0)
            job_id = gdi.StartDocW(dc, ctypes.byref(info))
            if job_id <= 0:
                raise ValueError("No se pudo iniciar el trabajo de impresión")
            started = True
            if on_submitted is not None:
                on_submitted(job_id)
            gdi.SetStretchBltMode(dc, 4)
            for copy_index in range(copies):
                if copy_index:
                    _separate_copies(gdi, dc, duplex, len(page_indexes), cancelled)
                for index in page_indexes:
                    page = document[index]
                    if cancelled and cancelled():
                        raise ValueError("Impresión cancelada")
                    rotate = orientation is None and (page.rect.width > page.rect.height) != (area.width > area.height)
                    if gdi.StartPage(dc) <= 0:
                        raise ValueError("No se pudo iniciar la página de impresión")
                    if native:
                        _draw_native_page(gdi, dc, page, area, rotate, color, cancelled)
                    else:
                        _draw_legacy_page(gdi, dc, page, area, rotate, color, _QUALITY_DPI[quality or "normal"])
                    if gdi.EndPage(dc) <= 0:
                        raise ValueError("No se pudo enviar la página a la impresora")
            if gdi.EndDoc(dc) <= 0:
                raise ValueError("No se pudo finalizar el envío a la cola de impresión")
            started = False
            return {"queued": True, "job_id": job_id, "printer_name": printer_name, "copies": copies,
                    "pages": len(page_indexes), "filename": source.name}
        finally:
            if started:
                gdi.AbortDoc(dc)
            gdi.DeleteDC(dc)
