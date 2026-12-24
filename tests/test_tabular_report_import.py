from io import BytesIO

import pytest
from openpyxl import Workbook, load_workbook

from backend.core import tabular_report_import
from backend.core.tabular_report_import import (
    normalize_tabular_header,
    normalize_tabular_key,
    parse_csv_rows,
)


def test_normalize_tabular_header_preserves_domain_quote_policy() -> None:
    assert normalize_tabular_header('Valv Cond 2"', strip_quotes=True) == "valvcond2"
    assert normalize_tabular_header('Valv Cond 2"', strip_quotes=False) == 'valvcond2"'


def test_normalize_tabular_key_uses_mapping_then_falls_back_to_snake_case() -> None:
    mapping = {"fechaejecucion": "fecha_ejecucion"}

    def normalize_header(value: str) -> str:
        return normalize_tabular_header(value, strip_quotes=True)

    assert normalize_tabular_key("Fecha de Ejecución", mapping, normalize_header) == "fecha_ejecucion"
    assert normalize_tabular_key("Dato Libre", mapping, normalize_header) == "dato_libre"


def test_parse_csv_rows_lee_cp1252_antes_que_latin1() -> None:
    content = "Observacion;Detalle\nZona 2 \u2014 alta\u2019 ok;listo\n".encode("cp1252")

    rows = parse_csv_rows(content, column_mapping={}, normalize_key=lambda value: str(value))

    assert rows[0]["Observacion"] == "Zona 2 \u2014 alta\u2019 ok"


def test_parse_csv_rows_solo_materializa_el_delimitador_elegido(monkeypatch) -> None:
    content = "fecha;valor\n" + "".join(f"{index};v{index}\n" for index in range(40))
    original_reader = tabular_report_import.csv.DictReader
    yielded_rows = 0

    class CountingDictReader:
        def __init__(self, *args, **kwargs):
            self.reader = original_reader(*args, **kwargs)

        @property
        def fieldnames(self):
            return self.reader.fieldnames

        def __iter__(self):
            return self

        def __next__(self):
            nonlocal yielded_rows
            row = next(self.reader)
            yielded_rows += 1
            return row

    monkeypatch.setattr(tabular_report_import.csv, "DictReader", CountingDictReader)

    rows = parse_csv_rows(
        content.encode(),
        column_mapping={"fecha": "fecha", "valor": "valor"},
        normalize_key=str.lower,
    )

    assert len(rows) == 40
    assert rows[0] == {"fecha": "0", "valor": "v0"}
    assert yielded_rows <= 43


def test_parse_xlsx_rows_usa_lectura_read_only_y_selecciona_la_mejor_hoja(monkeypatch) -> None:
    workbook = Workbook()
    first = workbook.active
    first.append(["fecha"])
    first.append(["1"])
    second = workbook.create_sheet("mejor")
    second.append(["fecha", "valor"])
    second.append(["2", "ok"])
    second.cell(row=4, column=120, value="nota fuera de la tabla")
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()

    def load_read_only(source, **kwargs):
        assert kwargs.get("read_only") is True
        return load_workbook(source, **kwargs)

    row_dict = tabular_report_import._xlsx_row_dict
    row_widths: list[int] = []

    def record_row_width(columns, values):
        row_widths.append(len(values))
        return row_dict(columns, values)

    monkeypatch.setattr(tabular_report_import, "load_workbook", load_read_only)
    monkeypatch.setattr(tabular_report_import, "_xlsx_row_dict", record_row_width)
    rows = tabular_report_import.parse_xlsx_rows(
        buffer.getvalue(),
        column_mapping={"fecha": "fecha", "valor": "valor"},
        normalize_header=str.lower,
        normalize_key=str.lower,
    )

    assert rows == [{"fecha": "2", "valor": "ok"}]
    assert max(row_widths) == 2


def test_parse_xlsx_rows_conserva_cero_y_falso_en_filas_dispersas() -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["cantidad", None, "ejecutado"])
    sheet.append([0])
    sheet.append([None, None, False])
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()

    rows = tabular_report_import.parse_xlsx_rows(
        buffer.getvalue(),
        column_mapping={"cantidad": "cantidad", "ejecutado": "ejecutado"},
        normalize_header=str.lower,
        normalize_key=str.lower,
    )

    assert rows == [{"cantidad": 0, "ejecutado": None}, {"cantidad": None, "ejecutado": False}]
    assert rows[1]["ejecutado"] is False


@pytest.mark.parametrize("blank_rows", [49, 50, 250])
def test_parse_xlsx_rows_permite_filas_vacias_iniciales(blank_rows: int) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["fecha"])
    sheet.cell(row=blank_rows + 2, column=1, value="01/01/2026")
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()

    rows = tabular_report_import.parse_xlsx_rows(
        buffer.getvalue(),
        column_mapping={"fecha": "fecha"},
        normalize_header=str.lower,
        normalize_key=str.lower,
    )

    assert rows == [{"fecha": "01/01/2026"}]


def test_parse_xlsx_rows_skips_higher_scored_sheet_without_rows() -> None:
    workbook = Workbook()
    empty = workbook.active
    empty.title = "prioridad"
    empty.append(["suministro"])
    data = workbook.create_sheet("datos")
    data.append(["fecha"])
    data.append(["01/01/2026"])
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()

    rows = tabular_report_import.parse_xlsx_rows(
        buffer.getvalue(),
        column_mapping={"suministro": "suministro", "fecha": "fecha"},
        normalize_header=str.lower,
        normalize_key=str.lower,
    )

    assert rows == [{"fecha": "01/01/2026"}]


@pytest.mark.parametrize("module", ["technical_reports", "informes_v2"])
def test_report_import_preserves_duplicate_numbers_and_rejects_unrelated_data(module):
    from importlib import import_module

    load = import_module(f"backend.core.{module}.importer").import_reports_from_bytes
    reports = load("datos.csv", b"informe,suministro\n7,uno\n7,dos")
    assert len({report["id"] for report in reports}) == 2
    with pytest.raises(ValueError, match="columnas"):
        load("datos.csv", b"color,fruta\nrojo,manzana")


def test_import_does_not_truncate_rows_after_large_gap():
    from backend.core.technical_reports.importer import import_reports_from_bytes

    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["informe"])
    sheet.append([1])
    sheet.cell(row=53, column=1, value=2)
    data = BytesIO()
    workbook.save(data)
    assert len(import_reports_from_bytes("datos.xlsx", data.getvalue())) == 2


@pytest.mark.parametrize("module,header", [
    ("technical_reports", "suministro"), ("informes_v2", "suministro"), ("fichas_tecnicas", "cliente"),
])
def test_mixed_import_does_not_create_empty_reports(module, header):
    from importlib import import_module

    importer = import_module(f"backend.core.{module}.importer")
    load = importer.import_fichas_from_bytes if module == "fichas_tecnicas" else importer.import_reports_from_bytes
    reports = load("datos.csv", f"{header},ignorada\nuno,\n ,texto\ndos,".encode())
    assert len(reports) == 2
    assert reports[1]["id"].endswith("2")
