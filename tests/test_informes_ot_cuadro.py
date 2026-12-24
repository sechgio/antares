from datetime import date
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook

from backend.core.informes_ot.batch import selected
from backend.core.informes_ot.cuadro import read, review
from backend.core.informes_ot.workbook import Template

HEADERS = [
    "N° DVD",
    "ITEM",
    "OT ",
    "SGIO",
    "NIS",
    "DIRECCIÓN",
    "LOCALIDAD",
    "DISTRITO ",
    "DIAM. ",
    "TUBERÍA",
    "METRADO",
    "EST. TUBERÍA",
    "CANT. CONEXIONES ",
    "PROF.DE BZ AGUAS ARRIBA ",
    "PROF.DE BZ AGUAS ABAJO  ",
    "VOL EXTRAIDO (Bol)",
    "FECHA DE EJECUCION ",
    "Informe OT N°:",
    "CONTRATISTA ",
]


def _row(item: int) -> list[object]:
    return [
        " DVD-001",
        item,
        110,
        9000 + item,
        "0123456",
        f"Calle {item}",
        "Sector A",
        "Distrito X",
        '8"',
        "PVC",
        45.2,
        "BUENO",
        None,
        1.4,
        1.6,
        0.036,
        date(2026, 11, 25),
        f"{item:03}",
        "Contratista A",
    ]


def test_compact_summary_preserves_report_sequence_and_all_template_cells(tmp_path: Path):
    source = tmp_path / "CUADRO_TEMPLATE.xlsx"
    data = Workbook()
    sheet = data.active
    sheet.title = "CUADRO"
    sheet.append(HEADERS[1:])
    for n, ot in enumerate([110, 111, 110], 1):
        row = _row(n)[1:]
        row[1] = ot
        sheet.append(row)
    sheet.auto_filter.ref = "A1:R4"
    sheet["J5"] = "=SUM(J2:J4)"
    data.save(source)
    files = ["9003_1.jpg", "9001_1.jpg", "9002_1.jpg"]
    rows = review(read(source), files)
    assert [r["row"] for r in rows] == [2, 3, 4]
    pairs = selected({"cuadro": str(source), "files": files, "items": rows[::-1]})
    assert [r.text("Informe") for r, _ in pairs] == ["001", "002", "003"]
    assert [paths[0].stem for _, paths in pairs] == ["9001_1", "9002_1", "9003_1"]
    template = Workbook()
    template.active.title = "CUADRO"
    for i, name in enumerate(HEADERS, 2):
        template.active.cell(6, i, name)
    report = template.create_sheet("INFORME 0001")
    report["J3"], report["J5"] = "=I86", "=N4"
    report["F8"] = "Empresa de la plantilla"
    targets = {
        "J4": 15,
        "H5": 2,
        "F10": 4,
        "F11": 5,
        "F12": 3,
        "F33": 3,
        "H33": 4,
        "I33": 5,
        "F34": 8,
        "F35": 6,
        "F36": 7,
        "F37": 9,
        "F38": 11,
        "F39": 12,
        "F40": 10,
        **{f"{c}84": i for i, c in enumerate("CDEFGHI", 1)},
        **{f"{c}86": i for i, c in enumerate("CDEFGHI", 8)},
    }
    for address, offset in targets.items():
        end = "S" if offset == 15 else "R"
        report[address] = f"=+VLOOKUP($J$5,CUADRO!E7:{end}52,{offset},0)"
    path = tmp_path / "informe.xlsx"
    template.save(path)
    model = Template(path)
    for record, _ in pairs:
        result = tmp_path / "salida.xlsx"
        model.make(record, [], result)
        output = load_workbook(result).active
        assert output["F8"].value == "Empresa de la plantilla"
        for address, offset in {**targets, "N4": 1, "J5": 1, "J3": 14}.items():
            expected = sheet.cell(record.row, offset + 2).value
            value = output[address].value
            assert (value.date() if isinstance(value, date) else value) == (0 if expected is None else expected)
        assert all(check[-1] == "OK" for check in model.verify(record, output))


def test_summary_excludes_totals_and_keeps_merged_dvd_and_duplicate_orders(tmp_path: Path):
    path = tmp_path / "resumen.xlsx"
    book = Workbook()
    sheet = book.active
    sheet.title = "CUADRO"
    for i, title in enumerate(HEADERS, 2):
        sheet.cell(6, i, title)
    for item in range(1, 47):
        sheet.append([None, *_row(item)])
    sheet.merge_cells("B7:B52")
    sheet.auto_filter.ref = "B6:T52"
    sheet["L53"] = 2079.2
    book.save(path)

    source = read(path)
    rows = review(source, ["9002_1.jpg"])
    assert [r.row for r in source] == list(range(7, 53))
    assert all(r.text("N° DVD") == "DVD-001" for r in source)
    assert rows[1]["values"] == {
        "N° DVD": "DVD-001",
        "ITEM": "2",
        "OT": "110",
        "SGIO": "9002",
        "NIS": "0123456",
        "Dirección": "Calle 2",
        "Localidad": "Sector A",
        "Distrito": "Distrito X",
        "Diámetro": '8"',
        "Tubería": "PVC",
        "Metrado": "45.2",
        "Estado": "BUENO",
        "Conexiones": "",
        "Arriba": "1.4",
        "Abajo": "1.6",
        "Volumen": "0.036",
        "Fecha": "25/11/2026",
        "Informe": "002",
        "Contratista": "Contratista A",
    }
    assert rows[1]["missing"] == ["Conexiones"]
    assert rows[1]["photos"] == [0] and not rows[0]["photos"]
    assert "OT duplicada" in rows[1]["notes"]
    sheet["B7"] = "DVD-002"
    book.save(path)
    with pytest.raises(ValueError, match="cuadro cambió"):
        selected({"cuadro": str(path), "items": [rows[1]], "files": ["9002_1.jpg"]})


def test_dvd_column_does_not_reorder_a_complete_summary(tmp_path: Path):
    path = tmp_path / "cuadro.xlsx"
    book = Workbook()
    book.active.append(HEADERS)
    for item, ot in enumerate([110, 109, 110], 1):
        row = _row(item)
        row[2] = ot
        book.active.append(row)
    book.save(path)
    rows = review(read(path), [])
    pairs = selected({"cuadro": str(path), "files": [], "items": rows[::-1]})
    assert [(r.text("OT"), r.text("Informe")) for r, _ in pairs] == [("110", "001"), ("109", "002"), ("110", "003")]


@pytest.mark.parametrize("header", ["Nº Orden", "N.° DE ORDEN", "Número de orden"])
def test_order_number_is_independent_of_status_and_report(tmp_path: Path, header: str):
    path = tmp_path / "ordenes.xlsx"
    book = Workbook()
    sheet = book.active
    sheet.append([header, "NIS", "SGIO", "ORDEN", "Estado OT", "Informe OT N°", "F_Ejec_MB"])
    sheet.append([728, "0123456", 901, True, "OK", "007", date(2026, 11, 4)])
    sheet["A2"].number_format = "0000"
    sheet.append(["729", None, None, False])
    sheet.append(["Total: 2"])
    book.save(path)
    rows = review(read(path), ["901_1.jpg"])
    assert [r["values"]["OT"] for r in rows] == ["0728", "729"]
    assert rows[0]["values"]["Informe"] == "007" and rows[0]["photos"] == [0]
    assert "OT" not in rows[0]["missing"]


def test_generated_orders_use_the_order_number_and_not_the_contractor_reference(tmp_path: Path):
    path = tmp_path / "generadas.xlsx"
    book = Workbook()
    sheet = book.active
    sheet.append(["os_ot", "nro_ot", "nis_rad", "ot_contrata", "direccion"])
    sheet.append(["O/T", 12345678, 1234567, 0, "Calle 1"])
    book.save(path)
    (record,) = read(path)
    assert (record.text("OT"), record.text("NIS")) == ("12345678", "1234567")
    sheet["B1"] = "N° OT"
    sheet["D1"] = "Nº Orden"
    book.save(path)
    with pytest.raises(ValueError, match=r"Cabecera repetida.*OT"):
        read(path)


def test_iso_dates_are_calendar_dates_and_invalid_input_is_visible(tmp_path: Path):
    path = tmp_path / "fechas.xlsx"
    book = Workbook()
    book.active.append(["OT", "FECHA", "FECHA CIERRE"])
    book.active.append([10, "2026-11-04", "2026-11-05"])
    book.active.append([11, "2026-02-29", "2026-03-01"])
    book.save(path)
    records = read(path)
    valid, invalid = review(records, [])
    assert records[0].lookup("Fecha") == date(2026, 11, 4)
    assert valid["iso"] == "2026-11-04" and valid["values"]["Fecha"] == "04/11/2026"
    assert "Fecha inválida" not in valid["notes"]
    assert not invalid["iso"] and invalid["values"]["Fecha"] == "2026-02-29"
    assert "Fecha inválida" in invalid["notes"]


def test_reordered_summary_maps_by_template_headers_not_input_positions(tmp_path: Path):
    path = tmp_path / "resumen.xlsx"
    data = Workbook()
    data.active.title = "Resumen"
    data.active.append(["Resumen de ejecución"])
    data.active.append(HEADERS[::-1])
    for item in (1, 2):
        data.active.append(_row(item)[::-1])
    data.active.row_dimensions[3].hidden = True
    data.active["B4"] = 2
    data.active["B4"].number_format = "000"
    data.save(path)
    (record,) = read(path)
    assert record.row == 4
    template = Workbook()
    template.active.title = "CUADRO"
    for i, title in enumerate(HEADERS, 2):
        template.active.cell(6, i, title)
    sheet = template.create_sheet("INFORME 0001")
    sheet["F8"] = "EMPRESA FIJA"
    for address, offset in {"J4": 15, "F12": 3, "F40": 10, "F38": 11, "F39": 12, "H86": 13, "I86": 14}.items():
        sheet[address] = f"=+VLOOKUP($J$5,CUADRO!E7:S52,{offset},0)"
    sheet["D54"] = '="Profundidad " & TEXT(F38, "0.00") & " / " & TEXT(F39, "0.00")'
    template.save(tmp_path / "plantilla.xlsx")
    model = Template(tmp_path / "plantilla.xlsx")
    model.make(record, [], tmp_path / "salida.xlsx")
    output = load_workbook(tmp_path / "salida.xlsx").active
    assert output.title == "INFORME 0002"
    assert output["J4"].value == "002"
    assert output["F8"].value == "EMPRESA FIJA"
    assert output["F12"].value == "Calle 2"
    assert output["D54"].value == "Profundidad 1.40 / 1.60"
    assert output["H86"].value == 0.036 and output["F40"].value == 0
    assert output["J3"].value.date() == output["I86"].value.date() == date(2026, 11, 25)
    assert all(check[-1] == "OK" for check in model.verify(record, output))


def test_groups_stop_at_the_merge_and_an_auxiliary_id_is_not_a_photo_key(tmp_path: Path):
    book = Workbook()
    book.active.title = "Catálogo"
    book.active.append(["ID", "ITEM"])
    sheet = book.create_sheet("Resumen")
    sheet.append(["OT", "SGIO"])
    sheet.append(["Nº DVD", "Ítem", "OT", "SGIO", "Contratista", "NIS"])
    for number in range(1, 6):
        sheet.append([None, number, None, 100 + number, None, 123456])
        sheet.cell(number + 2, 6).number_format = "0000000"
    for row in [3, 5]:
        sheet.cell(row, 1, f"DVD-{row}")
        sheet.cell(row, 5, f"Empresa {row}")
        for column in ["A", "E"]:
            sheet.merge_cells(f"{column}{row}:{column}{row + 1}")
    sheet.row_dimensions[3].hidden = True
    path = tmp_path / "bloques.xlsx"
    book.save(path)
    records = read(path)
    assert [r.text("N° DVD") for r in records] == ["DVD-3", "DVD-5", "DVD-5", ""]
    assert [r.text("Contratista") for r in records] == ["Empresa 3", "Empresa 5", "Empresa 5", ""]
    assert records[0].text("NIS") == "0123456"
    assert review(records, ["102_1.jpg"])[0]["photos"] == [0]


def test_cargo_summary_ends_before_the_activity_totals(tmp_path: Path):
    path = tmp_path / "cargo.xlsx"
    book = Workbook()
    sheet = book.active
    sheet.title = "RESUMEN"
    sheet.append(
        ["N°", "NIS", "SGIO", "FECHA DE EJECUCIÓN", "DIRECCION", "LOCALIDAD", "DISTRITO", "TIPO ACT.", "CANTIDAD"]
    )
    sheet.append([1, "0123456", 901, date(2026, 11, 25), "Calle 1", "Sector A", "Distrito", "B.2.1", 12.3])
    sheet.append([])
    sheet.append([2, "0123457", 902, date(2026, 11, 26), "Calle 2", "Sector B", "Distrito", "B.2.1", 21])
    sheet.append([])
    sheet.append(["TIPO", "CANTIDAD", "TOTAL M2"])
    sheet.append(["B.2.1", 2, 33.3])
    sheet.append(["TOTAL", 2, 33.3])
    book.save(path)
    records = read(path)
    assert [r.row for r in records] == [2, 4]
    assert [(r.text("ITEM"), r.text("Metrado")) for r in records] == [("1", "12.3"), ("2", "21")]
    assert [r["photos"] for r in review(records, ["902_1.jpg", "901_1.jpg"])] == [[1], [0]]
    assert all(not r.text("Informe") and not r.text("OT") for r in records)


@pytest.mark.parametrize("date_header", ["F_EJEC", "F_EJEC_MB"])
def test_dvd_maps_machine_work_and_uses_sgio_only_when_identificador_is_unused(tmp_path: Path, date_header: str):
    path = tmp_path / "dvd.xlsx"
    book = Workbook()
    book.active.append(["NIS", "SGIO", "FECHA"])
    sheet = book.create_sheet("DVD")
    sheet.append(
        [
            "ITEM",
            "NIS",
            "SGIO",
            "F_EJEC_TELEV",
            date_header,
            "MUNICIPIOS",
            "URBANIZACION",
            "Ø",
            "TUB",
            "ALT BUZ A",
            "ALT BUZ B",
            "VOL EXTRAIDO",
            "LONG TELV",
            "N° OT",
            "ESTADO TRAMO",
            "Nº CONEXIONES",
            "IDENTIFICADOR",
        ]
    )
    for i in [1, 2]:
        sheet.append(
            [
                i,
                "0123456",
                900 + i,
                date(2026, 12, 2),
                date(2026, 11, 25),
                "Distrito",
                "Sector",
                8,
                "PVC",
                1.4,
                1.6,
                0.036,
                45.2,
                110,
                "BUENO",
                3,
                None,
            ]
        )
    sheet.append(["TOTAL", None, None, None, None, None, None, None, None, None, None, None, 90.4])
    book.save(path)
    files = ["902_1.jpg", "901_1.jpg", "A_1.jpg"]
    rows = review(read(path), files)
    assert [r["photos"] for r in rows] == [[1], [0]]
    assert rows[0]["iso"] == "2026-11-25"
    assert rows[0]["values"] == {
        "ITEM": "1",
        "NIS": "0123456",
        "SGIO": "901",
        "Fecha": "25/11/2026",
        "Distrito": "Distrito",
        "Localidad": "Sector",
        "Diámetro": "8",
        "Tubería": "PVC",
        "Arriba": "1.4",
        "Abajo": "1.6",
        "Volumen": "0.036",
        "Metrado": "45.2",
        "OT": "110",
        "Estado": "BUENO",
        "Conexiones": "3",
        "Informe": "",
        "Dirección": "",
    }
    sheet["Q2"] = "A"
    book.save(path)
    first, second = review(read(path), files)
    assert first["photos"] == [2]
    assert not second["photos"] and "ID vacío" in second["notes"]
    sheet["Q1"] = "ID"
    sheet["Q2"] = None
    book.save(path)
    assert all("ID vacío" in r["notes"] and not r["photos"] for r in review(read(path), files))


def test_repeated_sgio_does_not_share_photos_and_is_rechecked_before_export(tmp_path: Path):
    path = tmp_path / "resumen.xlsx"
    book = Workbook()
    sheet = book.active
    sheet.append(["OT", "SGIO", "NIS"])
    sheet.append([10, "a01", "0123456"])
    sheet.append([10, "A02", "0123457"])
    book.save(path)
    files = ["A01_1.jpg", "A02_1.jpg"]
    original = review(read(path), files)
    assert [r["photos"] for r in original] == [[0], [1]]
    sheet["B3"] = "A01"
    book.save(path)
    rows = review(read(path), files)
    assert all(not r["photos"] and r["notes"].count("SGIO duplicado") == 1 for r in rows)
    params = {"cuadro": str(path), "files": files, "items": original[:1]}
    with pytest.raises(ValueError, match="cuadro cambió"):
        selected(params)
    rows[0]["photos"] = [1]
    assert selected({**params, "items": rows})[0][1] == [Path(files[1])]
    sheet["B3"] = "A02"
    book.save(path)
    assert selected(params)[0][1] == [Path(files[0])]
    with pytest.raises(ValueError, match="fotos"):
        selected({**params, "files": files[::-1]})


def test_repeated_photo_positions_stay_available_for_manual_review(tmp_path: Path):
    path = tmp_path / "cuadro.xlsx"
    book = Workbook()
    book.active.append(["OT", "SGIO"])
    book.active.append([20, 901])
    book.save(path)
    files = ["901_2.jpg", "901_1.jpg", "originales/901_01.png", "901_3.jpg"]
    (row,) = review(read(path), files)
    assert row["photos"] == [0, 3]
    assert "Número de foto repetido" in row["notes"]
    row["photos"] = [2, 0, 3]
    params = {"cuadro": str(path), "files": files, "items": [row]}
    assert selected(params)[0][1] == [Path(files[i]) for i in (2, 0, 3)]


def test_auxiliary_id_list_cannot_replace_the_full_summary(tmp_path: Path):
    path = tmp_path / "completo.xlsx"
    book = Workbook()
    book.active.title = "Catálogo"
    book.active.append(["ID", "SGIO"])
    book.active.append(["X", 9001])
    sheet = book.create_sheet("CUADRO")
    sheet.append([*HEADERS, "Fecha de entrega"])
    sheet.append([*_row(1), date(2026, 12, 1)])
    book.save(path)
    (row,) = review(read(path), ["X_1.jpg", "9001_1.jpg"])
    assert row["values"]["Informe"] == "001"
    assert row["iso"] == "2026-11-25"
    assert row["photos"] == [1]
