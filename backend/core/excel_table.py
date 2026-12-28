from __future__ import annotations

import math
import re
import sys
from collections.abc import Iterable, Iterator, Sequence
from importlib import import_module
from io import StringIO
from pathlib import Path
from typing import IO, Any

from backend.core.import_guard import serialized_import

_NA_TEXT = frozenset({
    "", "#N/A", "#N/A N/A", "#NA", "-1.#IND", "-1.#QNAN", "-NaN", "-nan", "1.#IND", "1.#QNAN",
    "<NA>", "N/A", "NA", "NULL", "NaN", "None", "n/a", "nan", "null",
})
_NUMBER_RE = re.compile(r"\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*", re.ASCII)
_INTEGER_RE = re.compile(r"\s*[+-]?\d+\s*", re.ASCII)
_INFINITY_RE = re.compile(r"[+-]?inf(?:inity)?", re.IGNORECASE)
_BOOL_TEXT = {"True": True, "TRUE": True, "true": True, "False": False, "FALSE": False, "false": False}
_INT64_LIMIT = 2**63
_UINT64_LIMIT = 2**64
_NAN = math.nan


class ExcelTable:
    def __init__(self, columns: list[Any], rows: list[list[Any]], *, sheet_name: str = '') -> None:
        self.columns = columns
        self.source_columns = tuple(columns)
        self.rows = rows
        self.sheet_name = sheet_name

    def __len__(self) -> int:
        return len(self.rows)

    @property
    def nbytes(self) -> int:
        return sum(sys.getsizeof(row) + sum(sys.getsizeof(value) for value in row) for row in self.rows)

    def column(self, name: Any) -> list[Any]:
        position = self.columns.index(name)
        return [row[position] for row in self.rows]

    def add_column(self, name: str, values: Sequence[Any]) -> None:
        self.columns.append(name)
        for row, value in zip(self.rows, values, strict=True):
            row.append(value)

    def record(self, index: int) -> dict[Any, Any]:
        record: dict[Any, Any] = {}
        for name, value in zip(self.columns, self.rows[index], strict=True):
            record.setdefault(name, value)
        return record

    def records(self) -> Iterator[tuple[int, dict[Any, Any]]]:
        return ((index, self.record(index)) for index in range(len(self.rows)))


def _is_missing(value: Any) -> bool:
    if isinstance(value, str):
        return value in _NA_TEXT
    return value is None or (isinstance(value, float) and math.isnan(value))


def _cell_value(cell: Any) -> Any:
    value = cell.value
    if value is None:
        return None
    if cell.data_type == "e":
        return _NAN
    if cell.data_type == "n" and isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def _rectangular_rows(values: Iterable[list[Any]]) -> list[list[Any]]:
    rows: list[list[Any]] = []
    last_with_data = 0
    for number, row in enumerate(values, 1):
        while row and (row[-1] is None or row[-1] == ""):
            row.pop()
        if row:
            last_with_data = number
        rows.append(row)
    del rows[last_with_data:]
    width = max((len(row) for row in rows), default=0)
    for row in rows:
        row.extend([None] * (width - len(row)))
    return rows


def _xls_rows(path: Path) -> tuple[str, list[list[Any]]]:
    with serialized_import():
        xlrd = import_module("xlrd")
        compdoc = import_module("xlrd.compdoc")

    try:
        workbook = xlrd.open_workbook(str(path), on_demand=True, ragged_rows=True, logfile=StringIO())
    except (xlrd.XLRDError, compdoc.CompDocError) as exc:
        raise ValueError("No se pudo leer el libro Excel; puede estar dañado o cifrado") from exc

    def cell_value(cell: Any) -> Any:
        kind, value = cell.ctype, cell.value
        if kind == xlrd.XL_CELL_BOOLEAN:
            return bool(value)
        if kind == xlrd.XL_CELL_ERROR:
            return _NAN
        if kind == xlrd.XL_CELL_DATE:
            return xlrd.xldate_as_datetime(value, workbook.datemode)
        if kind == xlrd.XL_CELL_NUMBER and value.is_integer():
            return int(value)
        return value if value != "" else None

    try:
        if not workbook.nsheets:
            return '', []
        sheet = workbook.sheet_by_index(0)
        return sheet.name, _rectangular_rows(
            [cell_value(cell) for cell in sheet.row(index)] for index in range(sheet.nrows)
        )
    finally:
        workbook.release_resources()


def _header_names(cells: list[Any]) -> list[Any]:
    names = [f"Unnamed: {i}" if cell is None or cell == "" else cell for i, cell in enumerate(cells)]
    taken = set(names)
    seen: set[Any] = set()
    counts: dict[Any, int] = {}
    unique: list[Any] = []
    for name in names:
        final = name
        if name in seen:
            count = counts.get(name, 0) + 1
            while f"{name}.{count}" in taken:
                count += 1
            counts[name] = count
            final = f"{name}.{count}"
            taken.add(final)
        seen.add(name)
        unique.append(final)
    return unique


def _as_number(value: Any) -> Any:
    if isinstance(value, (bool, int, float)):
        return value
    if not isinstance(value, str):
        return None
    if _INTEGER_RE.fullmatch(value):
        number = int(value)
        return number if -_INT64_LIMIT <= number < _UINT64_LIMIT else None
    if _NUMBER_RE.fullmatch(value) or _INFINITY_RE.fullmatch(value):
        return float(value)
    return None


def _infer_column(values: list[Any]) -> tuple[list[Any], str]:
    present = [value for value in values if not _is_missing(value)]
    if not present:
        return [_NAN] * len(values), "float"
    complete = len(present) == len(values)
    if complete and all(isinstance(value, bool) for value in values):
        return values, "bool"
    numbers = [_as_number(value) for value in present]
    if all(number is not None for number in numbers):
        as_int = complete and all(isinstance(number, int) for number in numbers)
        if as_int and not (
            min(numbers) >= -_INT64_LIMIT and max(numbers) < (_INT64_LIMIT if min(numbers) < 0 else _UINT64_LIMIT)
        ):
            as_int = False
        cast = int if as_int else float
        return [_NAN if _is_missing(value) else cast(_as_number(value)) for value in values], cast.__name__
    if all(isinstance(value, bool) or (isinstance(value, str) and value in _BOOL_TEXT) for value in present):
        return [
            _NAN if _is_missing(value) else value if isinstance(value, bool) else _BOOL_TEXT[value] for value in values
        ], "bool" if complete else "object"
    return [_NAN if _is_missing(value) else value for value in values], "object"


def _table_values(body: list[list[Any]], width: int, *, preserve_text: bool) -> list[list[Any]]:
    inferred = [_infer_column([row[i] for row in body]) for i in range(width)]
    if {kind for _values, kind in inferred} == {"int", "float"}:
        inferred = [([float(v) for v in values], "float") for values, _kind in inferred]
    values = zip(*(column for column, _kind in inferred), strict=True)
    if preserve_text:
        return [
            [original if isinstance(original, (str, bool)) else value for original, value in zip(raw, converted, strict=True)]
            for raw, converted in zip(body, values, strict=True)
        ]
    return [list(row) for row in values]


def read_table(path: str | Path, *, as_text: bool = False, preserve_text: bool = False) -> ExcelTable:
    """Primera hoja, con la cabecera en la primera fila.

    Cada columna toma un único tipo: si todos sus valores son numéricos, los
    textos numéricos pasan a número y un hueco la vuelve decimal. En una tabla
    solo numérica basta una columna decimal para que todas lo sean.
    """
    from zipfile import is_zipfile

    excel_path = Path(path)
    is_legacy = excel_path.suffix.lower() == ".xls" and not is_zipfile(excel_path)
    if is_legacy:
        sheet_name, rows = _xls_rows(excel_path)
    else:
        with serialized_import():
            from openpyxl import load_workbook

        # @external(openpyxl) Al recibir una ruta en modo read_only, la biblioteca mantiene el archivo abierto en Windows.
        with excel_path.open("rb") as source:
            workbook = load_workbook(source, read_only=True, data_only=True, keep_links=False)
            try:
                sheet = workbook.worksheets[0]
                sheet_name = sheet.title
                sheet.reset_dimensions()
                rows = _rectangular_rows([_cell_value(cell) for cell in cells] for cells in sheet.rows)
            finally:
                workbook.close()
    if not rows:
        return ExcelTable([], [], sheet_name=sheet_name)
    columns = _header_names(rows[0])
    body = rows[1:]
    if as_text:
        return ExcelTable(columns, [[_NAN if _is_missing(v) else str(v) for v in row] for row in body], sheet_name=sheet_name)
    return ExcelTable(columns, _table_values(body, len(columns), preserve_text=preserve_text), sheet_name=sheet_name)


def write_table(target: str | Path | IO[bytes], columns: Sequence[str], rows: Iterable[Sequence[Any]]) -> int:
    with serialized_import():
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Border, Font, Side

    workbook = Workbook()
    sheet = workbook.worksheets[0]
    sheet.title = "Sheet1"

    def append_values(row_number: int, values: Sequence[Any]) -> None:
        sheet.append(list(values))
        for index, value in enumerate(values, 1):
            if isinstance(value, str) and value.startswith("="):
                sheet.cell(row_number, index).data_type = "s"

    append_values(1, columns)
    side = Side(style="thin")
    for cell in sheet[1] if columns else ():
        cell.font = Font(bold=True)
        cell.alignment = Alignment(horizontal="center", vertical="top")
        cell.border = Border(left=side, right=side, top=side, bottom=side)
    count = 0
    for row in rows:
        append_values(count + 2, row)
        count += 1
    workbook.save(target)
    return count
