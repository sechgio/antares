from __future__ import annotations

import hashlib
import re
from copy import copy
from datetime import date, time
from decimal import ROUND_HALF_UP, Decimal
from functools import lru_cache
from io import BytesIO
from pathlib import Path
from typing import Protocol, cast

from openpyxl import load_workbook
from openpyxl.cell.cell import MergedCell
from openpyxl.drawing.image import Image
from openpyxl.drawing.spreadsheet_drawing import OneCellAnchor, TwoCellAnchor
from openpyxl.formula import Tokenizer
from openpyxl.utils import column_index_from_string
from openpyxl.workbook import Workbook
from openpyxl.worksheet.header_footer import HeaderFooterItem
from openpyxl.worksheet.print_settings import PrintArea
from openpyxl.worksheet.worksheet import Worksheet

from backend.core.agent.file_preview import _check_zip
from backend.core.informes_ot import photos
from backend.core.informes_ot.cuadro import Record, columns
from backend.utils.validators import sanitizar_nombre

LOOKUP = re.compile(r"=\+?(?:VLOOKUP|BUSCARV)\([^,;]+[,;]'?CUADRO'?!([A-Z]+)\d+:[A-Z]+\d+[,;](\d+)[,;][^)]+\)", re.I)
ERROR = re.compile(r"#(?:REF!|N/A|VALUE!?|NAME\??)", re.I)


class Drawings(Protocol):
    _images: list[Image]


def report_number(record: Record) -> str:
    value = record.text("Informe")
    return value.zfill(4) if value.isdigit() else value


def report_title(record: Record, *, filename: bool = False) -> str:
    number = sanitizar_nombre(report_number(record))
    sgio = sanitizar_nombre(record.text("SGIO"))
    if not number:
        return f"INFORME SGIO {sgio}" if sgio else f"INFORME FILA {record.row}"
    return f"INFORME {number}" + (f" - SGIO {sgio}" if filename and sgio else "")


def _page_number(sheet: Worksheet) -> None:
    # @external(openpyxl) Al guardar se añade un espacio tras el tamaño de fuente, incluso delante del código &P.
    if not sheet.oddFooter:
        return
    right = sheet.oddFooter.right
    if right.size and right.text == "&P" and not right.color:
        right.text = f"&{right.size}&P"
        right.size = None


def _paragraph(formula: str, sheet: Worksheet) -> str:
    def part(token: str) -> str:
        if token.startswith('"') and token.endswith('"'):
            return token[1:-1].replace('""', '"')
        match = re.fullmatch(r'(?:TEXT\()?([A-Z]+\d+)(?:,\s*"0.00"\))?', token)
        if not match:
            raise ValueError("Fórmula de texto no compatible en la plantilla")
        value = sheet[str(match[1])].value
        if value is None:
            return ""
        if token.startswith("TEXT(") and isinstance(value, int | float):
            return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
        return str(value)

    parts = [""]
    for token in Tokenizer(formula).items:
        if token.value == "&":
            parts.append("")
        else:
            parts[-1] += token.value
    return "".join(part(t.strip()) for t in parts)


class Template:
    def __init__(self, path: Path):
        _check_zip(path)
        book = load_workbook(path, keep_links=False, rich_text=True)
        if "INFORME 0001" not in book or "CUADRO" not in book:
            raise ValueError("Faltan las hojas CUADRO e INFORME 0001")
        keys = columns(book["CUADRO"])
        sheet = book["INFORME 0001"]
        for other in list(book):
            if other != sheet:
                book.remove(other)
        book.active = 0
        book.defined_names.clear()
        sheet.defined_names.clear()
        sheet.data_validations.dataValidation.clear()
        sheet.conditional_formatting = type(sheet.conditional_formatting)()
        images = cast(Drawings, sheet)._images
        images[:] = [
            img
            for img in images
            if isinstance(img.anchor, OneCellAnchor | TwoCellAnchor)
            and img.anchor._from.row < 64
            and img.anchor._from.col < 10
        ]
        self.targets = {"N4": "SGIO", "J5": "SGIO", "J3": "Fecha"}
        self.paragraphs: dict[str, str] = {}
        for row in sheet:
            for cell in row:
                if cell.data_type != "f":
                    continue
                formula = str(cell.value)
                match = LOOKUP.fullmatch(formula.replace("$", "").replace(" ", ""))
                if match:
                    col = column_index_from_string(match[1]) + int(match[2]) - 1
                    if col not in keys:
                        raise ValueError(f"Encabezado desconocido para {cell.coordinate}")
                    self.targets[cell.coordinate] = keys[col]
                elif formula.startswith('="'):
                    self.paragraphs[cell.coordinate] = formula
                elif cell.coordinate not in self.targets:
                    raise ValueError(f"Fórmula no compatible en {cell.coordinate}")
                sheet[cell.coordinate].value = None
        if len(self.targets) <= 3:
            raise ValueError("No se encontraron los BUSCARV de la plantilla")
        if not sheet.print_area:
            sheet.print_area = "B1:J94"
        if sheet.page_setup.scale is None:
            sheet.page_setup.scale = 88
        if not sheet.oddFooter:
            sheet.oddFooter = HeaderFooterItem()
            sheet.oddFooter.right.text = "pág. &P"
        stream = BytesIO()
        book.save(stream)
        self.data = stream.getvalue()

    def make(self, record: Record, files: list[Path], output: Path) -> None:
        book = load_workbook(BytesIO(self.data), rich_text=True)
        sheet = book.worksheets[0]
        sheet.title = report_title(record)[:31]
        for address, key in self.targets.items():
            cell = sheet[address]
            value = record.lookup(key)
            if key == "Fecha" and cell.number_format == "General":
                cell.number_format = "dd/mm/yyyy"
            cell.value = value
            if isinstance(value, str):
                cell.data_type = "s"
        for address, formula in self.paragraphs.items():
            sheet[address] = _paragraph(formula, sheet)
        photos.insert(sheet, files)
        _page_number(sheet)
        book.save(output)

    def verify(self, record: Record, sheet: Worksheet) -> list[list[str]]:
        for row in sheet:
            for cell in row:
                if cell.data_type in {"e", "f"} or ERROR.search(str(cell.value)):
                    raise ValueError(f"Error de Excel o fórmula pendiente en {cell.coordinate}")
        checks = []
        for address, formula in self.paragraphs.items():
            if sheet[address].value != _paragraph(formula, sheet):
                raise ValueError(f"El texto generado no coincide con la plantilla en {address}")
        for address, key in self.targets.items():
            value = sheet[address].value
            expected = "0" if key in record.blank_cells else record.text(key)
            if key == "Fecha" and value == time.min:
                value = 0
            actual = value.strftime("%d/%m/%Y") if isinstance(value, date) else str(value if value is not None else "")
            checks.append(
                [
                    str(record.row),
                    record.text("OT"),
                    sheet.title,
                    address,
                    key,
                    expected,
                    actual,
                    "OK" if actual == expected else "DIFERENCIA",
                ]
            )
        return checks


def _digest(path: Path) -> bytes:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").digest()


@lru_cache(maxsize=1)
def _prepare(path: Path, digest: bytes) -> Template:
    template = Template(path)
    if digest != _digest(path):
        raise ValueError("La plantilla cambió durante la lectura. Vuelve a cargarla.")
    return template


def prepared_template(path: Path) -> Template:
    return _prepare(path, _digest(path))


def consolidate(paths: list[Path], output: Path) -> None:
    book: Workbook = load_workbook(paths[0], rich_text=True)
    base = book.worksheets[0]
    for path in paths[1:]:
        source = load_workbook(path, rich_text=True).worksheets[0]
        sheet = book.copy_worksheet(base)
        title = source.title
        if title.casefold() in {s.title.casefold() for s in book if s != sheet}:
            title = f"{title[:22]} ({len(book.worksheets)})"
        sheet.title = title
        sheet.print_area = [area.coord for area in PrintArea.from_string(source.print_area).ranges]
        sheet.oddFooter = copy(source.oddFooter)
        sheet.row_breaks = copy(source.row_breaks)
        sheet.merged_cells = copy(source.merged_cells)
        for row in source:
            for cell in row:
                if isinstance(cell, MergedCell):
                    continue
                dest = sheet[cell.coordinate]
                if cell.value is None and dest.value is None:
                    continue
                dest.value = cell.value
                dest.data_type = cell.data_type
                dest.number_format = cell.number_format
                dest.alignment = copy(cell.alignment)
        for image in cast(Drawings, source)._images:
            sheet.add_image(image)
    for sheet in book.worksheets:
        _page_number(sheet)
    book.save(output)
