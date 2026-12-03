from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date, time, timedelta
from pathlib import Path
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from openpyxl.utils.exceptions import InvalidFileException
from openpyxl.worksheet._read_only import ReadOnlyWorksheet

from backend.core.agent import file_preview, resource_grants
from backend.core.integrations.types import JsonObject

_MAX_ROWS = 2_000
_MAX_COLUMNS = 100
_MAX_CELL_CHARS = 256
_DETAIL_BYTES = 32_000
Cell = str | float | int | bool | None
Key = tuple[str, str]


@dataclass
class Sheet:
    source: JsonObject
    groups: dict[Key, list[tuple[int, Cell, Cell]]] = field(default_factory=dict)
    blank: list[int] = field(default_factory=list)


def _text(args: JsonObject, name: str) -> str:
    value = args.get(name)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"Indica {name} en cada hoja de reconcile")
    return value


def _cell(value: object) -> Cell:
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    if isinstance(value, str) and len(value) <= _MAX_CELL_CHARS:
        return value
    raise ValueError(f"La celda supera {_MAX_CELL_CHARS} caracteres o su tipo no es compatible")


def _column(header: Sequence[object], name: str) -> int:
    if header.count(name) != 1:
        raise ValueError(f"La cabecera «{name}» falta o está repetida")
    return header.index(name)


def _scan(sheet: ReadOnlyWorksheet, source: JsonObject, key: str, value: str | None) -> Sheet:
    sheet.reset_dimensions()
    rows = sheet.rows
    header = [cell.value for cell in next(rows, ())]
    if len(header) > _MAX_COLUMNS:
        raise ValueError(f"La hoja excede {_MAX_COLUMNS} columnas")
    key_index = _column(header, key)
    value_index = _column(header, value) if value is not None else key_index
    result = Sheet(source)
    for number, row in enumerate(rows, 2):
        if number > _MAX_ROWS + 1 or len(row) > _MAX_COLUMNS:
            raise ValueError(f"La hoja excede {_MAX_ROWS} filas de datos o {_MAX_COLUMNS} columnas")
        if not any(cell.value is not None and cell.value != "" for cell in row):
            continue
        key_cell = row[key_index] if key_index < len(row) else None
        value_cell = row[value_index] if value_index < len(row) else None
        if any(cell is not None and cell.data_type == "e" for cell in (key_cell, value_cell)):
            raise ValueError(f"La fila {number} contiene un error de Excel en la clave o el valor")
        key_value = _cell(key_cell.value if key_cell is not None else None)
        if key_value is None or (isinstance(key_value, str) and not key_value.strip()):
            result.blank.append(number)
            continue
        identity = (str(key_value), type(key_value).__name__)
        amount = _cell(value_cell.value if value_cell is not None else None)
        result.groups.setdefault(identity, []).append((number, key_value, amount))
    source["rows"] = sum(map(len, result.groups.values())) + len(result.blank)
    return result


def _read(args: JsonObject, grants: dict[str, JsonObject]) -> Sheet:
    raw = _text(args, "path")
    name, key = _text(args, "sheet"), _text(args, "key")
    value = _text(args, "value") if "value" in args else None
    source = resource_grants.check(raw, grants)
    path = Path(source["path"])
    if path.suffix.lower() != ".xlsx" or source["size"] > file_preview.MAX_FILE_BYTES:
        raise ValueError("Usa un archivo .xlsx de hasta 50 MiB")
    workbook = file_preview.open_xlsx(path, read_only=True)
    try:
        if name not in workbook.sheetnames:
            raise ValueError(f"No existe la hoja «{name}». Disponibles: {', '.join(workbook.sheetnames[:20])}")
        revision = {**source, "mtime_ns": str(source["mtime_ns"]), "sheet": name, "key": key, "value": value}
        sheet = workbook[name]
        if not isinstance(sheet, ReadOnlyWorksheet):
            raise ValueError(f"«{name}» no contiene una tabla de celdas")
        result = _scan(sheet, revision, key, value)
        if resource_grants.check(raw, grants) != source:
            raise ValueError("El archivo cambió durante la lectura. Vuelve a adjuntarlo.")
        return result
    finally:
        workbook.close()


def _compare(left: Sheet, right: Sheet) -> list[JsonObject]:
    details: list[JsonObject] = []
    for identity in sorted(left.groups.keys() | right.groups.keys()):
        a, b = left.groups.get(identity, []), right.groups.get(identity, [])
        item: JsonObject = {"key": (a or b)[0][1], "left": [r[0] for r in a], "right": [r[0] for r in b]}
        if max(len(a), len(b)) > 1:
            item["kind"] = "duplicate"
        elif not a:
            item["kind"] = "right_only"
        elif not b:
            item["kind"] = "left_only"
        elif left.source["value"] is not None and (a[0][2] != b[0][2] or isinstance(a[0][2], bool) != isinstance(b[0][2], bool)):
            item.update(kind="different", left_value=a[0][2], right_value=b[0][2])
        else:
            item["kind"] = "match"
        details.append(item)
    if left.blank or right.blank:
        details.append({"kind": "blank_key", "key": None, "left": left.blank, "right": right.blank})
    return details


def _page(details: list[JsonObject], offset: int, limit: int) -> list[JsonObject]:
    result: list[JsonObject] = []
    budget = _DETAIL_BYTES
    for item in details[offset : offset + limit]:
        budget -= len(json.dumps(item, ensure_ascii=False).encode("utf-8")) + 2
        if budget < 0 and result:
            break
        result.append(item)
    return result


def run(params: JsonObject, grants: dict[str, JsonObject]) -> JsonObject:
    inputs = params["reconcile"]
    if "path" in params or not isinstance(inputs, list) or len(inputs) != 2 or not all(isinstance(x, dict) for x in inputs):
        raise ValueError('Usa reconcile con dos objetos {"path":"ruta absoluta","sheet":"Hoja","key":"ID"} sin path principal')
    if ("value" in inputs[0]) != ("value" in inputs[1]):
        raise ValueError("Selecciona value en ambas hojas o en ninguna")
    offset, limit = params.get("detail_offset", 0), params.get("max_rows", 20)
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 200:
        raise ValueError("Usa detail_offset desde 0 y max_rows entre 1 y 200")
    sheets: list[tuple[str, Sheet]] = []
    sources: list[JsonObject] = []
    for item in inputs:
        try:
            sheet = _read(item, grants)
        except (ValueError, OSError, BadZipFile, KeyError, ParseError, InvalidFileException) as err:
            sources.append({"path": item.get("path"), "sheet": item.get("sheet"), "error": str(err)})
        else:
            sheets.append((str(item["path"]), sheet))
            sources.append(sheet.source)
    for raw, sheet in sheets:
        try:
            current = resource_grants.check(raw, grants)
            if (current["path"], current["size"], str(current["mtime_ns"])) != (
                sheet.source["path"], sheet.source["size"], sheet.source["mtime_ns"],
            ):
                raise ValueError("El archivo cambió durante la conciliación. Vuelve a adjuntarlo.")
        except (ValueError, OSError) as err:
            sheet.source["error"] = str(err)
    complete = len(sheets) == 2 and not any(source.get("error") for source in sources)
    result: JsonObject = {"criterion": "excel_reconciliation", "complete": complete, "sources": sources}
    if not complete:
        return result
    (_, left), (_, right) = sheets
    details = _compare(left, right)
    counts = dict.fromkeys(("match", "different", "left_only", "right_only", "duplicate", "blank_key"), 0)
    for item in details:
        counts[item["kind"]] += 1
    counts["blank_key"] = len(left.blank) + len(right.blank)
    page = _page(details, offset, limit)
    result.update(counts=counts, details=page)
    if offset + len(page) < len(details):
        result["next_offset"] = offset + len(page)
    return result
