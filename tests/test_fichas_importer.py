from __future__ import annotations

import io

import pytest
from openpyxl import Workbook

from backend.core.fichas_tecnicas.importer import (
    import_fichas_from_bytes,
    parse_csv_bytes,
    parse_xlsx_bytes,
)


def _xlsx_bytes(rows: list[list[object]], number_formats: dict[tuple[int, int], str] | None = None) -> bytes:
    wb = Workbook()
    ws = wb.active
    for row in rows:
        ws.append(row)
    if number_formats:
        for (r, c), fmt in number_formats.items():
            ws.cell(row=r, column=c).number_format = fmt
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_parse_csv_normalizes_cp1252_headers_and_skips_blank_rows() -> None:
    content = "Cliente;Distrito\nJosé — ACME\u2019 Norte;Lima\n;\n".encode("cp1252")

    rows = parse_csv_bytes(content)

    assert rows == [{"cliente": "José — ACME\u2019 Norte", "distrito": "Lima"}]


def test_parse_csv_falls_back_to_latin1_for_non_cp1252_bytes() -> None:
    rows = parse_csv_bytes(b"a,b\n\xff,\x81\n")

    assert rows == [{"a": "ÿ", "b": "\x81"}]


def test_parse_xlsx_normaliza_y_omite_vacias() -> None:
    content = _xlsx_bytes(
        [
            ["Cliente", "Distrito"],
            ["ACME", "Lima"],
            [None, None],
            ["", ""],
            ["XYZ", "Surco"],
        ]
    )
    rows = parse_xlsx_bytes(content)
    assert rows == [
        {"cliente": "ACME", "distrito": "Lima"},
        {"cliente": "XYZ", "distrito": "Surco"},
    ]


def test_parse_xlsx_sin_filas_devuelve_vacio() -> None:
    wb = Workbook()
    buf = io.BytesIO()
    wb.save(buf)
    assert parse_xlsx_bytes(buf.getvalue()) == []


def test_import_fichas_rechaza_extension_desconocida_y_vacio() -> None:
    with pytest.raises(ValueError, match="no soportado"):
        import_fichas_from_bytes("datos.txt", b"a,b\n1,2\n")
    with pytest.raises(ValueError, match="vacio"):
        import_fichas_from_bytes("datos.csv", b"a;b\n;\n")


def test_import_fichas_xlsx_end_to_end() -> None:
    content = _xlsx_bytes(
        [["cliente", "hora_inicio", "producto_1_nombre", "producto_1_concentracion"], ["ACME", "08:00", "Cloro", 0.5]],
        number_formats={(2, 4): "0.000"},
    )
    fichas = import_fichas_from_bytes("fichas.xlsx", content)
    assert fichas[0]["cliente"] == "ACME"
    assert fichas[0]["hora_inicio"] == "08:00"
    assert fichas[0]["productos"][0]["concentracion"] == "0.500"
