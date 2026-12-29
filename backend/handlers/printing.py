from __future__ import annotations

from backend.core.integrations.types import JsonObject
from backend.handlers.common import with_locale


def _paper_options(params: JsonObject) -> JsonObject:
    from backend.core.printing import print_qualities, supported_paper_sizes, supported_print_modes

    if "printer_name" not in params:
        return {}
    printer = params["printer_name"]
    duplex = params.get("duplex", "none")
    orientation = params.get("orientation", "portrait")
    if "quality_for" in params:
        mode = params["quality_for"]
        return {"qualities": print_qualities(printer, mode["paper_size"], orientation, mode["color"], mode["duplex"])}
    if params.get("include_modes") is True:
        modes = supported_print_modes(printer, orientation)
        sizes = dict.fromkeys(mode["paper_size"] for mode in modes if mode["duplex"] == duplex)
        return {"paper_sizes": list(sizes), "print_modes": modes}
    return {"paper_sizes": supported_paper_sizes(printer, duplex, orientation)}


@with_locale
def _printers_list(params: JsonObject) -> JsonObject:
    from backend.core.printing import list_printers

    return {"printers": list_printers(), **_paper_options(params)}


@with_locale
def _print_pdf(params: JsonObject) -> JsonObject:
    from backend.core.printing import print_pdf

    if not params.get("pdf_path") or not params.get("printer_name"):
        return {"ready": False, "reason": "Selecciona el PDF y la impresora"}
    return print_pdf(
        params["pdf_path"],
        params["printer_name"],
        params.get("copies", 1),
        params.get("_cancelled"),
        pages=params.get("pages"),
        color=params.get("color"),
        duplex=params.get("duplex"),
        quality=params.get("quality"),
        driver_quality=params.get("driver_quality"),
        paper_size=params.get("paper_size"),
        orientation=params.get("orientation"),
        margins_mm=params.get("margins_mm"),
    )


HANDLERS = {
    "printers_list": _printers_list,
    "print_pdf": _print_pdf,
}
