from __future__ import annotations

import base64
from collections import OrderedDict
from io import BytesIO

import openpyxl

from backend.handlers import panel_aviso_corte as handler_module


def _xlsx_b64(rows: list[list[object]]) -> str:
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    for row in rows:
        sheet.append(row)
    buffer = BytesIO()
    workbook.save(buffer)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def _parse(rows: list[list[object]]) -> dict[str, object]:
    return handler_module.panel_aviso_corte_parse_excel({"xlsx_b64": _xlsx_b64(rows), "filename": "lista.xlsx"})


_ROWS: list[list[object]] = [
    ["ID", "Dirección", "Cuadrante Afectado", "Fecha de Corte", "Motivo"],
    ["101", "Calle 1", "C-1", "3/5/2024", "Mantenimiento"],
    ["102", "Calle 2", "C-1", "3/5/2024", "Mantenimiento"],
    ["103", "", "C-2", "4/5/2024", "Reparación"],
]


def _match_params(**extra: object) -> dict[str, object]:
    return {
        "key_column": "ID",
        "strategy": "prefix",
        "address_column": "Dirección",
        "image_names": ["101_a.jpg", "101_b.jpg", "103.jpg", "999.jpg"],
        "export_mode": "include_empty",
        **extra,
    }


def test_compute_match_usa_fuente_hasta_su_expulsion_y_recupera_con_filas(monkeypatch) -> None:
    monkeypatch.setattr(handler_module, "_source_cache", OrderedDict())
    parsed = _parse(_ROWS)
    first = parsed["sourceId"]
    assert isinstance(first, str) and first

    match = handler_module.panel_aviso_corte_compute_match
    by_rows = match(_match_params(rows=parsed["rows"]))
    assert by_rows["summary"]["matched_images"] == 3
    assert match(_match_params(source_id=first)) == by_rows

    second = _parse(_ROWS)["sourceId"]
    third = _parse(_ROWS)["sourceId"]
    assert list(handler_module._source_cache) == [second, third]
    assert match(_match_params(source_id=first)) == {"sourceMissing": True}
    assert match(_match_params(source_id=first, rows=parsed["rows"])) == by_rows
