from __future__ import annotations

import re
from collections import Counter, defaultdict
from collections.abc import Sequence
from io import BytesIO
from pathlib import Path
from typing import Protocol, cast

import pymupdf
from openpyxl import load_workbook
from openpyxl.drawing.image import Image as Drawing
from openpyxl.drawing.spreadsheet_drawing import AnchorMarker, OneCellAnchor
from openpyxl.drawing.xdr import XDRPositiveSize2D
from openpyxl.styles import Alignment
from openpyxl.worksheet.worksheet import Worksheet
from PIL import Image, ImageOps

CM = 96 / 2.54
GAP = 0.35 * CM
Box = tuple[float, float, float, float]


class _Pictures(Protocol):
    _images: list[Drawing]


def match_files(keys: list[str], files: list[str], *, by_id: bool) -> list[tuple[list[int], str]]:
    identifiers = [key.strip().casefold() for key in keys]
    counts = Counter(identifiers)
    groups: dict[str, list[tuple[int, int]]] = defaultdict(list)
    suffix = re.compile(r"(.+?)(?:[_ -](\d+)|\s*\((\d+)\))" if by_id else r"(.+)_(\d+)")
    for index, name in enumerate(files):
        path = Path(name)
        if path.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
            continue
        stem = path.stem.strip().casefold()
        if by_id and stem in counts:
            groups[stem].append((-1, index))
            continue
        match = suffix.fullmatch(stem)
        if match and match[1] in counts:
            number = match[2] or match[3]
            groups[match[1]].append((int(number), index))
    result: list[tuple[list[int], str]] = []
    for key in identifiers:
        if by_id and not key:
            result.append(([], "ID vacío"))
        elif counts[key] > 1:
            result.append(([], "ID duplicado" if by_id else ""))
        else:
            positions = Counter(n for n, _ in groups[key])
            unique = [i for n, i in sorted(groups[key]) if positions[n] == 1]
            warning = "Número de foto repetido" if len(unique) < len(groups[key]) else ""
            result.append((unique, warning))
    return result


def layout(ratios: list[float], width: float, height: float) -> list[Box]:
    def fit(split: int, transpose: bool) -> list[Box]:
        w, h = (height, width) if transpose else (width, height)
        groups = [ratios[:split]]
        if split < len(ratios):
            groups.append(ratios[split:])
        result = []
        band = (h - GAP * (len(groups) - 1)) / len(groups)
        for j, group in enumerate(groups):
            factors = [1 / r if transpose else r for r in group]
            size = min(band, (w - GAP * (len(group) - 1)) / sum(factors))
            if not vertical:
                size = min(size, (8 if transpose else 6) * CM)
            x = (w - sum(factors) * size - GAP * (len(group) - 1)) / 2
            y = j * (band + GAP) + (band - size) / 2
            for factor in factors:
                length = size * factor
                result.append((y, x, size, length) if transpose else (x, y, length, size))
                x += length + GAP
        return result

    vertical = min(ratios) < 1
    if not vertical:
        return fit(min(2, len(ratios)), False)
    choices = [fit(i, t) for i in range(1, len(ratios) + 1) for t in (False, True)]
    return max(choices, key=lambda boxes: min(w * h for _, _, w, h in boxes))


def prepare(path: Path) -> Drawing:
    stream = BytesIO(path.read_bytes())
    with Image.open(stream, formats=["JPEG", "PNG"]) as original:
        if original.getexif().get(274, 1) in range(2, 9):
            stream = BytesIO()
            ImageOps.exif_transpose(original).save(stream, "PNG")
        else:
            original.load()
    stream.seek(0)
    return Drawing(stream)


def offset(distance: float, sizes: Sequence[float]) -> tuple[int, int]:
    for index, length in enumerate(sizes):
        if distance < length:
            return index, round(distance * 9525)
        distance -= length
    raise ValueError("Foto fuera de la sección 9")


def _grid(sheet: Worksheet) -> tuple[list[int], list[float]]:
    widths = [
        round(
            (
                sheet.column_dimensions[c].width
                if c in sheet.column_dimensions
                else (sheet.sheet_format.defaultColWidth or 9.14)
            )
            * 7
        )
        for c in "CDEFGHIJ"
    ]
    heights = [(sheet.row_dimensions[i].height or 15) * 4 / 3 for i in range(65, 80)]
    return widths, heights


def insert(sheet: Worksheet, photos: list[Path]) -> None:
    if not photos:
        sheet.merge_cells("C71:J72")
        sheet["C71"] = "SIN REGISTRO FOTOGRÁFICO"
        sheet["C71"].alignment = Alignment(horizontal="center", vertical="center")
        return
    images = [prepare(path) for path in photos[:3]]
    widths, heights = _grid(sheet)
    boxes = layout([img.width / img.height for img in images], sum(widths) - GAP, sum(heights) - GAP * 2)
    for image, (x, y, w, h) in zip(images, boxes, strict=True):
        col, dx = offset(x + GAP / 2, widths)
        row, dy = offset(y + GAP / 2, heights)
        anchor = AnchorMarker(col=2 + col, row=64 + row, colOff=dx, rowOff=dy)
        image.anchor = OneCellAnchor(_from=anchor, ext=XDRPositiveSize2D(round(w * 9525), round(h * 9525)))
        sheet.add_image(image)


def restore_originals(workbook: Path, page: pymupdf.Page) -> bool:
    # @external(Excel) ExportAsFixedFormat reduce la resolución de las fotos aun con calidad estándar.
    sheet = load_workbook(workbook, keep_links=False).worksheets[0]
    widths, heights = _grid(sheet)
    originals = []
    for image in cast(_Pictures, sheet)._images:
        anchor = image.anchor
        if not isinstance(anchor, OneCellAnchor) or not 64 <= anchor._from.row < 79:
            continue
        marker = anchor._from
        x = sum(widths[:marker.col - 2]) + (marker.colOff + anchor.ext.cx / 2) / 9525
        y = sum(heights[:marker.row - 64]) + (marker.rowOff + anchor.ext.cy / 2) / 9525
        originals.append((x, y, image))
    if not originals:
        return False
    pictures = page.get_image_info(xrefs=True)
    if len(pictures) != len(originals):
        raise ValueError("Excel cambió la cantidad de fotos en el registro fotográfico.")
    scale = (sheet.page_setup.scale or 100) * 0.75 / 100
    boxes = [pymupdf.Rect(p["bbox"]) for p in pictures]
    left = min(b.x0 + b.width / 2 for b in boxes) - min(o[0] for o in originals) * scale
    top = min(b.y0 + b.height / 2 for b in boxes) - min(o[1] for o in originals) * scale
    replacements: dict[int, bytes] = {}
    for x, y, image in originals:
        center = pymupdf.Point(left + x * scale, top + y * scale)
        matches = [i for i, box in enumerate(boxes) if center in box]
        if len(matches) != 1 or not pictures[matches[0]]["xref"]:
            raise ValueError("No se pudo identificar la posición de cada foto en el PDF.")
        boxes.pop(matches[0])
        xref = pictures.pop(matches[0])["xref"]
        data = cast(BytesIO, image.ref).getvalue()
        if xref in replacements and replacements[xref] != data:
            raise ValueError("Excel fusionó fotos distintas del registro fotográfico.")
        replacements[xref] = data
    for xref, data in replacements.items():
        page.replace_image(xref, stream=data)
    return True
