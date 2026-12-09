from __future__ import annotations

import html
import math
from collections.abc import Callable

from backend.core.design.canvas import HOST_SELECTOR
from backend.core.design.types import JsonObject


def canvas_print_html(canvas: JsonObject) -> str:
    rules: list[str] = []
    pages: list[str] = []
    for index, name in enumerate(canvas.get("order") or []):
        board = (canvas.get("boards") or {}).get(name)
        if not isinstance(board, dict):
            continue
        page = f"b{index}"
        width, height = int(board["w"]), int(board["h"])
        rules.append(
            f"@page {page} {{ size: {width}px {height}px; margin: 0 }}"
            f"#{page} {{ page: {page}; position: relative; width: {width}px; height: {height}px; overflow: hidden;"
            " background: #fff; color: #111; font: 16px/1.4 sans-serif; break-after: page }"
        )
        pages.append(f'<section id="{page}">{HOST_SELECTOR.sub(f"#{page}", str(board.get("html") or ""))}</section>')
    title = html.escape(str(canvas.get("title") or "Lienzo"))
    return (
        f'<!doctype html><html><head><meta charset="utf-8"><title>{title}</title>'
        f"<style>html, body {{ margin: 0 }}{''.join(rules)}</style></head><body>{''.join(pages)}</body></html>"
    )


MAX_PNG_PIXELS = 16_000_000


def board_png(canvas: JsonObject, name: str, pdf_writer: Callable[[str], bytes]) -> bytes:
    import pymupdf

    board = canvas["boards"][name]
    width, height = int(board["w"]), int(board["h"])
    scale = min(2.0, math.sqrt(MAX_PNG_PIXELS / (width * height)))
    pdf = pdf_writer(canvas_print_html({**canvas, "order": [name]}))
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        page = document[0]
        factor = width * scale / page.rect.width
        return bytes(page.get_pixmap(matrix=pymupdf.Matrix(factor, factor), alpha=False).tobytes("png"))
