from __future__ import annotations

from collections.abc import Sequence
from io import BytesIO
from pathlib import Path

from openpyxl.drawing.image import Image as Drawing
from openpyxl.drawing.spreadsheet_drawing import AnchorMarker, OneCellAnchor
from openpyxl.drawing.xdr import XDRPositiveSize2D
from openpyxl.styles import Alignment
from openpyxl.worksheet.worksheet import Worksheet
from PIL import Image, ImageDraw, ImageOps

CM = 96 / 2.54
GAP = 0.35 * CM
Box = tuple[float, float, float, float]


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
    with Image.open(path, formats=["JPEG", "PNG"]) as original:
        img = ImageOps.exif_transpose(original).convert("RGB")
    if img.width > 1200:
        img = img.resize((1200, round(img.height * 1200 / img.width)), Image.Resampling.LANCZOS)
    ImageDraw.Draw(img).rectangle(
        (0, 0, img.width - 1, img.height - 1), outline="black", width=max(1, img.width // 400)
    )
    stream = BytesIO()
    img.save(stream, "JPEG", quality=85, optimize=True)
    stream.seek(0)
    return Drawing(stream)


def offset(distance: float, sizes: Sequence[float]) -> tuple[int, int]:
    for index, length in enumerate(sizes):
        if distance < length:
            return index, round(distance * 9525)
        distance -= length
    raise ValueError("Foto fuera de la sección 9")


def insert(sheet: Worksheet, photos: list[Path]) -> None:
    if not photos:
        sheet.merge_cells("C71:J72")
        sheet["C71"] = "SIN REGISTRO FOTOGRÁFICO"
        sheet["C71"].alignment = Alignment(horizontal="center", vertical="center")
        return
    images = [prepare(path) for path in photos[:3]]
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
    boxes = layout([img.width / img.height for img in images], sum(widths) - GAP, sum(heights) - GAP * 2)
    for image, (x, y, w, h) in zip(images, boxes, strict=True):
        col, dx = offset(x + GAP / 2, widths)
        row, dy = offset(y + GAP / 2, heights)
        anchor = AnchorMarker(col=2 + col, row=64 + row, colOff=dx, rowOff=dy)
        image.anchor = OneCellAnchor(_from=anchor, ext=XDRPositiveSize2D(round(w * 9525), round(h * 9525)))
        sheet.add_image(image)
