from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

from openpyxl.worksheet.worksheet import Worksheet

from backend.core.agent.file_preview import open_xlsx
from backend.core.mapping_index import MappingIndex

HEADERS = {
    "Informe": ("informe ot", "n informe ot", "numero de informe"),
    "OT": ("ot", "n ot", "orden de trabajo"),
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


def columns(sheet: Worksheet) -> dict[int, str]:
    result: dict[int, str] = {}
    for index, cell in enumerate(sheet[6], 1):
        normalized = unicodedata.normalize("NFD", str(cell.value or "").lower())
        title = " ".join(re.findall("[a-z0-9]+", "".join(x for x in normalized if not unicodedata.combining(x))))
        for name, aliases in HEADERS.items():
            if any(
                title == a or title.startswith(a + " ") or (title.endswith(" " + a) and a.startswith("aguas"))
                for a in aliases
            ):
                if name in result.values():
                    raise ValueError(f"Cabecera repetida en la fila 6: {name}")
                result[index] = name
                break
    return result


@dataclass
class Record:
    row: int
    values: dict[str, str | int | float | date]

    def text(self, key: str) -> str:
        value = self.values[key]
        return value.strftime("%d/%m/%Y") if isinstance(value, date) else str(value)

    def revision(self) -> str:
        data = json.dumps(self.values, default=str, sort_keys=True)
        return hashlib.sha256(data.encode()).hexdigest()

    def order(self) -> tuple[list[str], list[str]]:
        def numeric(key: str) -> list[str]:
            return [n.zfill(32) if n.isdigit() else n for n in re.split(r"(\d+)", self.text(key))]

        return numeric("OT"), numeric("Informe")


def read(path: Path) -> list[Record]:
    book = open_xlsx(path, read_only=False)
    sheet = book["CUADRO"] if "CUADRO" in book else book.worksheets[0]
    keys = columns(sheet)
    if not keys:
        raise ValueError("No se reconocen los encabezados de la fila 6")
    records = []
    for number, cells in enumerate(sheet.iter_rows(min_row=7, max_col=max(keys)), 7):
        if sheet.row_dimensions[number].hidden:
            continue
        values: dict[str, str | int | float | date] = dict.fromkeys(HEADERS, "")
        for index, key in keys.items():
            value = cells[index - 1].value
            if isinstance(value, datetime):
                value = value.date()
            if value is not None:
                values[key] = value if isinstance(value, (date, str, int, float)) else str(value)
        if any(str(v).strip() for v in values.values()):
            records.append(Record(number, values))
    book.close()
    return records


def check_nis(nis: str, watermark: str = "") -> list[str]:
    warnings = []
    if nis and not re.fullmatch(r"[0-9]{7}", nis):
        warnings.append("NIS inválido")
    if watermark and watermark != nis:
        warnings.append("NIS no coincide")
    return warnings


def review(records: list[Record], files: list[str]) -> list[dict[str, object]]:
    duplicates = {k: Counter(r.text(k) for r in records) for k in ("OT", "SGIO")}
    index = MappingIndex({r.text("SGIO"): r.text("SGIO") for r in records})
    groups: dict[str, list[tuple[int, int]]] = defaultdict(list)
    for i, path in enumerate(files):
        match = re.fullmatch(r"(.+)_(\d+)\.(?:jpe?g|png)", Path(path).name, re.I)
        if match and (key := index.lookup(match[1])) and key.casefold() == match[1].casefold():
            groups[key].append((int(match[2]), i))
    result = []
    for r in records:
        notes = check_nis(r.text("NIS"))
        missing = [k for k in HEADERS if not r.text(k).strip()]
        if missing:
            notes.append("Campos vacíos")
        for k, counts in duplicates.items():
            if r.text(k) and counts[r.text(k)] > 1:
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
                "revision": r.revision(),
                "values": {k: r.text(k) for k in HEADERS},
                "iso": iso,
                "notes": notes,
                "missing": missing,
                "photos": [i for _, i in sorted(groups[r.text("SGIO")])],
            }
        )
    return result
