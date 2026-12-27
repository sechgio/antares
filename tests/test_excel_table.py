from __future__ import annotations

import io
import math
from pathlib import Path

import openpyxl

from backend.core.excel_table import ExcelTable, read_table, write_table


def _save(path: Path, rows: list[list[object]]) -> Path:
    workbook = openpyxl.Workbook()
    for row in rows:
        workbook.active.append(row)
    workbook.save(path)
    return path


def _plain(table: ExcelTable) -> list[list[object]]:
    return [[None if isinstance(v, float) and math.isnan(v) else v for v in row] for row in table.rows]


def test_each_column_infers_its_own_type(tmp_path: Path) -> None:
    columns = {
        "integers": ([1, 2], [1, 2]),
        "integer with blank": ([1, None], [1.0, None]),
        "padded integer": (["007", 12], [7, 12]),
        "numeric text": ([" 5 ", "12"], [5, 12]),
        "integer with NA": (["007", "N/A"], [7.0, None]),
        "decimal and integer": (["-77.04", 3], [-77.04, 3.0]),
        "identifier and integer": (["A-1", 2], ["A-1", 2]),
        "comma decimal": (["1,5", "2"], ["1,5", "2"]),
        "booleans": ([True, False], [True, False]),
        "boolean with blank": ([True, None], [1.0, None]),
        "boolean text": (["true", "FALSE"], [True, False]),
        "oversized integer": (["99999999999999999999", "1"], ["99999999999999999999", "1"]),
        "missing values": ([None, "null"], [None, None]),
    }
    inputs = [values for values, _ in columns.values()]
    rows = [list(columns), *[list(row) for row in zip(*inputs, strict=True)]]
    table = read_table(_save(tmp_path / "t.xlsx", rows))

    assert table.columns == list(columns)
    for name, actual in zip(columns, zip(*_plain(table), strict=True), strict=True):
        _, expected = columns[name]
        assert list(actual) == expected, name
        assert [type(value) for value in actual] == [type(value) for value in expected], name


def test_tabla_solo_numerica_con_decimales_vuelve_decimal_el_codigo(tmp_path: Path) -> None:
    rows = [["cod", "lat"], [123, -12.5]]
    assert str(read_table(_save(tmp_path / "n.xlsx", rows)).record(0)["cod"]) == "123.0"
    rows = [["cod", "lat", "direccion"], [123, -12.5, "Av X"]]
    assert str(read_table(_save(tmp_path / "t.xlsx", rows)).record(0)["cod"]) == "123"


def test_as_text_conserva_ceros_y_marca_vacios(tmp_path: Path) -> None:
    path = _save(tmp_path / "t.xlsx", [["id", "n"], ["007", 12], [3.5, "NA"], [True, ""]])
    assert _plain(read_table(path, as_text=True)) == [["007", "12"], ["3.5", None], ["True", None]]


def test_cabeceras_vacias_repetidas_y_filas_en_blanco(tmp_path: Path) -> None:
    path = _save(tmp_path / "t.xlsx", [["a", None, "a", "a.1"], [1, 2, 3, 4], [], [5, 6, 7, 8], []])
    table = read_table(path)
    assert table.columns == ["a", "Unnamed: 1", "a.2", "a.1"]
    assert _plain(table) == [[1.0, 2.0, 3.0, 4.0], [None] * 4, [5.0, 6.0, 7.0, 8.0]]


def test_hoja_vacia_y_archivo_liberado(tmp_path: Path) -> None:
    path = _save(tmp_path / "t.xlsx", [])
    table = read_table(path)
    assert (table.columns, len(table)) == ([], 0)
    path.unlink()


def test_record_con_columna_repetida_usa_la_primera() -> None:
    assert ExcelTable(["lat", "lat"], [[1, 2]]).record(0) == {"lat": 1}


def test_write_table_formatea_cabecera_y_cuenta_filas() -> None:
    target = io.BytesIO()
    assert write_table(target, ["a", "b"], [("007", None), ("x", 1.5)]) == 2
    target.seek(0)
    sheet = openpyxl.load_workbook(target).active
    assert sheet.title == "Sheet1"
    assert list(sheet.values) == [("a", "b"), ("007", None), ("x", 1.5)]
    header = sheet["A1"]
    assert header.font.b
    assert (header.alignment.horizontal, header.alignment.vertical) == ("center", "top")
    assert header.border.top.style == "thin"
    assert not sheet["A2"].font.b


def test_text_export_preserves_literal_formula(tmp_path):
    from openpyxl import load_workbook

    from backend.core.excel_table import write_table

    path = tmp_path / "text.xlsx"
    write_table(path, ["=1+1"], [["=2+2"], [42]])
    book = load_workbook(path)
    assert [row[0].data_type for row in book.active] == ["s", "s", "n"]
    assert book.active["A2"].value == "=2+2"
    book.close()
