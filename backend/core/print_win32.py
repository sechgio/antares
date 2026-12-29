from __future__ import annotations

import ctypes
import math
import sys
from ctypes import wintypes
from typing import Any, NamedTuple


class _PrinterInfo(ctypes.Structure):
    _fields_ = [("name", wintypes.LPWSTR), ("server", wintypes.LPWSTR), ("attributes", wintypes.DWORD)]


class _PrinterInfo5(ctypes.Structure):
    _fields_ = [("name", wintypes.LPWSTR), ("port", wintypes.LPWSTR), ("attributes", wintypes.DWORD),
                ("device_timeout", wintypes.DWORD), ("retry_timeout", wintypes.DWORD)]


class _DocInfo(ctypes.Structure):
    _fields_ = [("size", ctypes.c_int), ("name", wintypes.LPCWSTR), ("output", wintypes.LPCWSTR),
                ("datatype", wintypes.LPCWSTR), ("flags", wintypes.DWORD)]


class _BitmapInfo(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("width", wintypes.LONG), ("height", wintypes.LONG),
                ("planes", wintypes.WORD), ("bits", wintypes.WORD), ("compression", wintypes.DWORD),
                ("image_size", wintypes.DWORD), ("x_resolution", wintypes.LONG), ("y_resolution", wintypes.LONG),
                ("colors", wintypes.DWORD), ("important_colors", wintypes.DWORD)]


class _SystemTime(ctypes.Structure):
    _fields_ = [(name, wintypes.WORD) for name in ("year", "month", "weekday", "day", "hour", "minute", "second", "milliseconds")]


class _JobInfo(ctypes.Structure):
    _fields_ = [("id", wintypes.DWORD), ("printer", wintypes.LPWSTR), ("machine", wintypes.LPWSTR),
               ("user", wintypes.LPWSTR), ("document", wintypes.LPWSTR), ("datatype", wintypes.LPWSTR),
               ("status_text", wintypes.LPWSTR), ("status", wintypes.DWORD), ("priority", wintypes.DWORD),
               ("position", wintypes.DWORD), ("total_pages", wintypes.DWORD), ("pages_printed", wintypes.DWORD),
               ("submitted", _SystemTime)]


class _Devmode(ctypes.Structure):
    """DEVMODEW público (hasta dmPanningHeight) para dúplex y calidad."""
    _fields_ = [
        ("dmDeviceName", wintypes.WCHAR * 32),
        ("dmSpecVersion", wintypes.WORD), ("dmDriverVersion", wintypes.WORD),
        ("dmSize", wintypes.WORD), ("dmDriverExtra", wintypes.WORD),
        ("dmFields", wintypes.DWORD),
        ("dmOrientation", ctypes.c_short), ("dmPaperSize", ctypes.c_short),
        ("dmPaperLength", ctypes.c_short), ("dmPaperWidth", ctypes.c_short),
        ("dmScale", ctypes.c_short), ("dmCopies", ctypes.c_short),
        ("dmDefaultSource", ctypes.c_short), ("dmPrintQuality", ctypes.c_short),
        ("dmColor", ctypes.c_short), ("dmDuplex", ctypes.c_short),
        ("dmYResolution", ctypes.c_short), ("dmTTOption", ctypes.c_short),
        ("dmCollate", ctypes.c_short),
        ("dmFormName", wintypes.WCHAR * 32),
        ("dmLogPixels", wintypes.WORD), ("dmBitsPerPel", wintypes.DWORD),
        ("dmPelsWidth", wintypes.DWORD), ("dmPelsHeight", wintypes.DWORD),
        ("dmNup", wintypes.DWORD), ("dmDisplayFrequency", wintypes.DWORD),
        ("dmICMMethod", wintypes.DWORD), ("dmICMIntent", wintypes.DWORD),
        ("dmMediaType", wintypes.DWORD), ("dmDitherType", wintypes.DWORD),
        ("dmReserved1", wintypes.DWORD), ("dmReserved2", wintypes.DWORD),
        ("dmPanningWidth", wintypes.DWORD), ("dmPanningHeight", wintypes.DWORD),
    ]


def _spool() -> Any:
    if sys.platform != "win32":
        return None
    spool = ctypes.WinDLL("winspool.drv", use_last_error=True)
    spool.EnumPrintersW.argtypes = [wintypes.DWORD, wintypes.LPWSTR, wintypes.DWORD, ctypes.c_void_p,
                                   wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD)]
    spool.EnumPrintersW.restype = wintypes.BOOL
    spool.GetDefaultPrinterW.argtypes = [wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    spool.GetDefaultPrinterW.restype = wintypes.BOOL
    spool.OpenPrinterW.argtypes = [wintypes.LPWSTR, ctypes.POINTER(wintypes.HANDLE), wintypes.LPVOID]
    spool.OpenPrinterW.restype = wintypes.BOOL
    spool.GetPrinterW.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD,
                                 ctypes.POINTER(wintypes.DWORD)]
    spool.GetPrinterW.restype = wintypes.BOOL
    spool.DeviceCapabilitiesW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.WORD,
                                         ctypes.c_void_p, ctypes.c_void_p]
    spool.DeviceCapabilitiesW.restype = ctypes.c_int
    spool.ClosePrinter.argtypes = [wintypes.HANDLE]
    spool.ClosePrinter.restype = wintypes.BOOL
    spool.EnumJobsW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
                               ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD)]
    spool.EnumJobsW.restype = wintypes.BOOL
    spool.DocumentPropertiesW.argtypes = [wintypes.HWND, wintypes.HANDLE, wintypes.LPWSTR,
                                          ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD]
    spool.DocumentPropertiesW.restype = ctypes.c_long
    return spool


def _gdi() -> Any:
    if sys.platform != "win32":
        return None
    gdi = ctypes.WinDLL("gdi32", use_last_error=True)
    gdi.CreateDCW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.c_void_p]
    gdi.CreateDCW.restype = wintypes.HDC
    gdi.StartDocW.argtypes = [wintypes.HDC, ctypes.POINTER(_DocInfo)]
    gdi.StartDocW.restype = ctypes.c_int
    for name in ("StartPage", "EndPage", "EndDoc", "AbortDoc", "DeleteDC"):
        getattr(gdi, name).argtypes = [wintypes.HDC]
        getattr(gdi, name).restype = ctypes.c_int
    gdi.GetDeviceCaps.argtypes = [wintypes.HDC, ctypes.c_int]
    gdi.GetDeviceCaps.restype = ctypes.c_int
    gdi.SetStretchBltMode.argtypes = [wintypes.HDC, ctypes.c_int]
    gdi.SetStretchBltMode.restype = ctypes.c_int
    gdi.StretchDIBits.argtypes = [wintypes.HDC, *([ctypes.c_int] * 8), ctypes.c_void_p,
                                 ctypes.POINTER(_BitmapInfo), wintypes.UINT, wintypes.DWORD]
    gdi.StretchDIBits.restype = ctypes.c_int
    return gdi


def _printer_port(spool: Any, printer_name: str) -> str:
    handle = wintypes.HANDLE()
    if not spool.OpenPrinterW(printer_name, ctypes.byref(handle), None):
        raise ValueError("No se pudo abrir la impresora seleccionada.")
    try:
        needed = wintypes.DWORD()
        spool.GetPrinterW(handle, 5, None, 0, ctypes.byref(needed))
        if not ctypes.sizeof(_PrinterInfo5) <= needed.value <= 4 * 1024 * 1024:
            raise ValueError("No se pudo consultar el puerto de la impresora.")
        buffer = ctypes.create_string_buffer(needed.value)
        if not spool.GetPrinterW(handle, 5, buffer, len(buffer), ctypes.byref(needed)):
            raise ValueError("No se pudo leer el puerto de la impresora.")
        port = _PrinterInfo5.from_buffer(buffer).port
        if not port:
            raise ValueError("La impresora no informó su puerto.")
        return str(port)
    finally:
        spool.ClosePrinter(handle)


def _supports_feature(spool: Any, printer_name: str, port: str, feature: int) -> bool:
    result: int = spool.DeviceCapabilitiesW(printer_name, port, feature, None, None)
    if result not in (0, 1):
        raise ValueError("Windows no pudo confirmar las opciones de color y doble cara.")
    return result == 1


class _PrintArea(NamedTuple):
    x: int
    y: int
    width: int
    height: int
    dpi_x: int = 1
    dpi_y: int = 1

    def fit(self, width: float, height: float) -> tuple[int, int, int, int]:
        scale = min(self.width / (width * self.dpi_x), self.height / (height * self.dpi_y))
        w = max(1, round(width * self.dpi_x * scale))
        h = max(1, round(height * self.dpi_y * scale))
        return self.x + (self.width - w) // 2, self.y + (self.height - h) // 2, w, h


def _print_area(gdi: Any, dc: Any, margins: dict[str, float] | None, driver_quality: str | None = None) -> _PrintArea:
    width, height = gdi.GetDeviceCaps(dc, 8), gdi.GetDeviceCaps(dc, 10)
    if width <= 0 or height <= 0:
        raise ValueError("La impresora no informó un área imprimible válida")
    if margins is None and driver_quality is None:
        return _PrintArea(0, 0, width, height)
    dpi_x, dpi_y = gdi.GetDeviceCaps(dc, 88), gdi.GetDeviceCaps(dc, 90)
    if min(dpi_x, dpi_y) <= 0:
        raise ValueError("La impresora no informó una resolución válida.")
    if driver_quality and driver_quality.startswith("dpi-") and driver_quality != f"dpi-{dpi_x}x{dpi_y}":
        raise ValueError(f"Windows cambió la resolución a {dpi_x} x {dpi_y} ppp. Revisa la calidad elegida.")
    if margins is None:
        return _PrintArea(0, 0, width, height, dpi_x, dpi_y)
    if not isinstance(margins, dict) or margins.keys() != {"top", "right", "bottom", "left"}:
        raise ValueError("Indica los cuatro márgenes de impresión.")
    if any(type(v) not in (int, float) or not 0 <= v <= 100 for v in margins.values()):
        raise ValueError("Cada margen debe estar entre 0 y 100 mm.")
    paper_w, paper_h = gdi.GetDeviceCaps(dc, 110), gdi.GetDeviceCaps(dc, 111)
    offset_x, offset_y = gdi.GetDeviceCaps(dc, 112), gdi.GetDeviceCaps(dc, 113)
    if min(paper_w, paper_h) <= 0:
        raise ValueError("La impresora no informó las dimensiones del papel.")
    # @external(GDI) El origen del área imprimible se desplaza respecto al borde físico del papel.
    left = max(0, math.ceil(margins["left"] * dpi_x / 25.4) - offset_x)
    top = max(0, math.ceil(margins["top"] * dpi_y / 25.4) - offset_y)
    right = min(width, paper_w - offset_x - math.ceil(margins["right"] * dpi_x / 25.4))
    bottom = min(height, paper_h - offset_y - math.ceil(margins["bottom"] * dpi_y / 25.4))
    if left >= right or top >= bottom:
        raise ValueError("Los márgenes no dejan espacio para imprimir.")
    return _PrintArea(left, top, right - left, bottom - top, dpi_x, dpi_y)
