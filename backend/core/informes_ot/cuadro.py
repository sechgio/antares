from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter
from collections.abc import Iterator
from contextlib import closing
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

from openpyxl.worksheet.worksheet import Worksheet

from backend.core.agent.file_preview import open_xlsx
from backend.core.informes_ot.photos import match_files

ID_HEADERS = {"id", "id foto", "id fotos", "id imagen", "identificador"}
IDENTIFIERS = {"OT", "SGIO", "NIS", "Informe", "ID"}
HEADERS = {
    "Informe": ("informe ot", "n informe ot", "numero de informe"),
    "OT": ("ot", "n ot", "nro ot", "orden de trabajo", "n orden", "n de orden", "numero de orden"),
    "SGIO": ("sgio",),
    "NIS": ("nis",),
    "Dirección": ("direccion",),
    "Localidad": ("localidad",),
    "Distrito": ("distrito",),
    "Diámetro": ("diam", "diametro"),
    "Tubería": ("tuberia", "material"),
    "Metrado": ("metrado",),
    "Estado": ("est tuberia", "estado de la tuberia", "estado de tuberia"),
    "Conexiones": ("cant conexiones", "cantidad de conexiones", "conexiones"),
    "Arriba": ("aguas arriba",),
    "Abajo": ("aguas abajo",),
    "Volumen": ("vol extraido", "volumen extraido"),
    "Fecha": ("fecha de ejecucion", "fecha ejecucion", "fecha"),
}
ALL_HEADERS = {
    "N° DVD": ("n dvd", "no dvd", "numero de dvd", "dvd"),
    "ITEM": ("item",),
    **HEADERS,
    "Contratista": ("contratista",),
}
DVD_HEADERS = {
    "f ejec": "Fecha",
    "f ejec mb": "Fecha",
    "municipios": "Distrito",
    "urbanizacion": "Localidad",
    "ø": "Diámetro",
    "tub": "Tubería",
    "alt buz a": "Arriba",
    "alt buz b": "Abajo",
    "long telv": "Metrado",
    "estado tramo": "Estado",
    "n conexiones": "Conexiones",
}


def _title(value: object) -> str:
    normalized = unicodedata.normalize("NFD", str(value or "").lower())
    return " ".join(re.findall("[a-z0-9ø]+", "".join(x for x in normalized if not unicodedata.combining(x))))


def _field(title: str) -> str | None:
    if title == "ot contrata":
        return None
    if title in ID_HEADERS:
        return "ID"
    if title in DVD_HEADERS:
        return DVD_HEADERS[title]
    for name, aliases in ALL_HEADERS.items():
        if any(
            title == a
            or (a not in {"fecha", "n orden", "n de orden", "numero de orden"} and title.startswith(a + " "))
            or (title.endswith(" " + a) and a.startswith("aguas"))
            for a in aliases
        ):
            return name
    return None


def columns(sheet: Worksheet, row: int = 6) -> dict[int, str]:
    result: dict[int, str] = {}
    titles = [_title(cell.value) for cell in sheet[row]]
    cargo = {"n", "nis", "sgio", "tipo act", "cantidad"}.issubset(titles)
    extra = {"n": "ITEM", "cantidad": "Metrado"} if cargo else {}
    for index, title in enumerate(titles, 1):
        name = extra.get(title) or _field(title)
        if not name:
            continue
        if name in result.values():
            raise ValueError(f"Cabecera repetida en la fila {row}: {name}")
        result[index] = name
    return result


@dataclass
class Record:
    row: int
    values: dict[str, str | int | float | date]
    blank_cells: frozenset[str] = frozenset()
    summary_order: bool = False

    def lookup(self, key: str) -> str | int | float | date:
        # @external(Excel) BUSCARV devuelve cero si encuentra una celda vacía en una columna existente.
        return 0 if key in self.blank_cells else self.values[key]

    def text(self, key: str) -> str:
        value = self.values[key]
        return value.strftime("%d/%m/%Y") if isinstance(value, date) else str(value)

    def revision(self, association: str = "") -> str:
        data = json.dumps(self.values, default=str, sort_keys=True)
        if self.blank_cells:
            data += json.dumps(sorted(self.blank_cells))
        return hashlib.sha256((data + association).encode()).hexdigest()

    def order(self) -> tuple[list[str], list[str]]:
        if self.summary_order:
            return [str(self.row).zfill(7)], []

        def numeric(key: str) -> list[str]:
            return [n.zfill(32) if n.isdigit() else n for n in re.split(r"(\d+)", self.text(key))]

        return numeric("OT"), numeric("Informe")


def _detail(sheets: list[Worksheet]) -> tuple[Worksheet, int, dict[int, str]]:
    candidates: list[tuple[Worksheet, int, dict[int, str]]] = []
    anchors = ID_HEADERS.union(*(HEADERS[k] for k in IDENTIFIERS if k != "ID"))
    for sheet in sheets:
        for row, cells in enumerate(sheet.iter_rows(max_row=min(sheet.max_row, 30)), 1):
            if not any(_title(c.value) in anchors for c in cells):
                continue
            keys = columns(sheet, row)
            if len(keys) > 1 or (row == 6 and "OT" in keys.values()):
                candidates.append((sheet, row, keys))
    if not candidates:
        raise ValueError("No se encontraron encabezados del cuadro. Revisa las columnas OT, SGIO o ID.")

    def priority(candidate: tuple[Worksheet, int, dict[int, str]]) -> tuple[bool, bool, bool, bool, int]:
        sheet, _, keys = candidate
        name = sheet.title.casefold()
        detail = "ID" in keys.values() and ("OT" in keys.values() or "SGIO" in keys.values())
        complete = HEADERS.keys() <= set(keys.values())
        return complete, detail, detail and "detalle" in name, name == "cuadro", len(keys)

    return max(candidates, key=priority)


def _value(key: str, value: object, number_format: str) -> str | int | float | date:
    if isinstance(value, datetime):
        return value.date()
    if key == "Fecha" and isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value.strip()):
        try:
            return date.fromisoformat(value.strip())
        except ValueError:
            return value
    if key in IDENTIFIERS or key in {"N° DVD", "ITEM"}:
        if isinstance(value, float) and value.is_integer():
            value = int(value)
        if isinstance(value, int) and re.fullmatch("0+", number_format) and len(str(value)) < len(number_format):
            return str(value).zfill(len(number_format))
        if key == "ID" or isinstance(value, str):
            return str(value).strip()
    return value if isinstance(value, (date, str, int, float)) else str(value)


def _unused_dvd_id(sheet: Worksheet, header: int, titles: dict[str, int]) -> bool:
    if sheet.title.strip().casefold() != "dvd" or not {"identificador", "long telv"}.issubset(titles):
        return False
    ids = (sheet.cell(row, titles["identificador"]).value for row in range(header + 1, sheet.max_row + 1))
    return all(value is None or not str(value).strip() for value in ids)


def _records(sheet: Worksheet, header: int, keys: dict[int, str]) -> list[Record]:
    titles = {_title(cell.value): i for i, cell in enumerate(sheet[header], 1)}
    if _unused_dvd_id(sheet, header, titles):
        keys = {i: name for i, name in keys.items() if i != titles["identificador"]}
    cargo = keys.get(titles.get("cantidad", 0)) == "Metrado"
    fields = set(keys.values())
    summary_order = {"ITEM", "Contratista", *HEADERS} <= fields
    grouped = {}
    for area in sheet.merged_cells.ranges:
        if area.min_col == area.max_col and keys.get(area.min_col) in {"N° DVD", "Contratista"}:
            for row in range(area.min_row + 1, area.max_row + 1):
                grouped[row, area.min_col] = sheet.cell(area.min_row, area.min_col)
    records = []
    for number, cells in enumerate(sheet.iter_rows(min_row=header + 1, max_col=max(keys)), header + 1):
        if cargo and (
            _title(cells[0].value) == "total" or [_title(c.value) for c in cells[:2]] == ["tipo", "cantidad"]
        ):
            break
        if sheet.row_dimensions[number].hidden:
            continue
        values: dict[str, str | int | float | date] = dict.fromkeys(HEADERS, "")
        blanks = set()
        for index, key in keys.items():
            cell = grouped.get((number, index), cells[index - 1])
            if cell.value is None:
                values[key] = ""
                if key != "SGIO":
                    blanks.add(key)
            else:
                values[key] = _value(key, cell.value, cell.number_format)
        # @external(Excel) El valor almacenado de SUM es numérico, igual que el metrado de un tramo.
        present = {key for key in IDENTIFIERS if str(values.get(key, "")).strip()}
        if present == {"OT"} and re.fullmatch(r"total(?:\s*:\s*\d+)?", str(values["OT"]), re.I):
            continue
        if present:
            records.append(Record(number, values, frozenset(blanks), summary_order))
    return records


def read(path: Path) -> list[Record]:
    with closing(open_xlsx(path, read_only=False)) as book:
        return _records(*_detail([s for s in book.worksheets if isinstance(s, Worksheet)]))


def check_nis(nis: str, watermark: str = "") -> list[str]:
    warnings = []
    if nis and not re.fullmatch(r"[0-9]{7}", nis):
        warnings.append("NIS inválido")
    if watermark and watermark != nis:
        warnings.append("NIS no coincide")
    return warnings


@dataclass
class Association:
    record: Record
    photos: list[int]
    warning: str
    revision: str


def associations(records: list[Record], files: list[str]) -> Iterator[Association]:
    by_id = any("ID" in record.values for record in records)
    assignments = match_files([r.text("ID" if by_id else "SGIO") for r in records], files, by_id=by_id)
    file_order = hashlib.sha256(json.dumps(files).encode()).hexdigest() if files else ""
    for r, (photos, warning) in zip(records, assignments, strict=True):
        context = file_order + str(photos) if files else ""
        yield Association(r, photos, warning, r.revision(context))


def review(records: list[Record], files: list[str]) -> list[dict[str, object]]:
    duplicates = {k: Counter(r.text(k).casefold() for r in records) for k in ("OT", "SGIO")}
    result = []
    for entry in associations(records, files):
        r = entry.record
        notes = check_nis(r.text("NIS"))
        if entry.warning:
            notes.append(entry.warning)
        missing = [k for k in HEADERS if not r.text(k).strip()]
        if missing:
            notes.append("Campos vacíos")
        for k, counts in duplicates.items():
            if r.text(k) and counts[r.text(k).casefold()] > 1:
                notes.append(k + (" duplicada" if k == "OT" else " duplicado"))
        iso = ""
        if r.text("Fecha"):
            try:
                iso = datetime.strptime(r.text("Fecha"), "%d/%m/%Y").date().isoformat()
            except ValueError:
                notes.append("Fecha inválida")
        result.append(
            {
                "row": r.row,
                "revision": entry.revision,
                "values": {k: r.text(k) for k in r.values},
                "iso": iso,
                "notes": notes,
                "missing": missing,
                "photos": entry.photos,
            }
        )
    return result
