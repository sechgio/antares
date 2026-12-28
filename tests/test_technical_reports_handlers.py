import base64

import pytest

from backend.handlers import HANDLERS


def test_crud_errors_preserve_public_messages(monkeypatch, tmp_path) -> None:
    from backend.core.technical_reports import database as db_module

    monkeypatch.setattr(db_module, "DEFAULT_DB_PATH", tmp_path / "technical_reports.json")
    db_module._db_singleton.reset()

    with pytest.raises(ValueError, match="Informe no encontrado: missing"):
        HANDLERS["technical_reports_get"]({"id": "missing"})
    with pytest.raises(ValueError, match="Informe no encontrado: missing"):
        HANDLERS["technical_reports_update"]({"id": "missing", "report": {}})
    with pytest.raises(ValueError, match="Informe no encontrado: missing"):
        HANDLERS["technical_reports_delete"]({"id": "missing"})
    with pytest.raises(ValueError, match="id y report son requeridos"):
        HANDLERS["technical_reports_update"]({"id": "missing"})


def test_import_file_handler_imports_csv(monkeypatch, tmp_path) -> None:
    from backend.core.technical_reports import database as db_module

    monkeypatch.setattr(db_module, "DEFAULT_DB_PATH", tmp_path / "technical_reports.json")
    db_module._db_singleton.reset()
    raw_csv = (
        b"Nro Informe;Centro de Servicio;Codigo Infraestructura;Tipo;Volumen;Caja Registro;Mes\n"
        b"3;SUR;RES-01;ELEVADO;150;X;5\n"
    )
    content = base64.b64encode(raw_csv).decode("ascii")

    result = HANDLERS["technical_reports_import_file"]({"filename": "datos.csv", "content_b64": content})

    assert result["imported_count"] == 1
    assert HANDLERS["technical_reports_list"]({"summary": True})["items"][0]["id"] == "RPT-0003"
    report = HANDLERS["technical_reports_get"]({"id": "RPT-0003"})["item"]
    assert report["header"]["cs"] == "SUR"
    assert report["metadata"]["mes"] == "MAYO"
    assert report["inspeccion"]["caja_registro"] == "normal"


def test_render_html_prefers_inline_report_over_database(monkeypatch, tmp_path) -> None:
    from backend.core.technical_reports import database as db_module
    from backend.handlers.technical_reports import HANDLERS

    monkeypatch.setattr(db_module, "DEFAULT_DB_PATH", tmp_path / "technical_reports.json")
    stored = HANDLERS["technical_reports_create"]({})["item"]
    stored["medidas"]["etiqueta_diametro"] = "DIAMETRO"
    stored["medidas"]["etiqueta_diametro_interno"] = "DIAMETRO INTERNO"
    stored["valvulas"]["aduccion"]["3"] = 3
    HANDLERS["technical_reports_update"]({"id": stored["id"], "report": stored})

    inline = dict(stored)
    inline["medidas"]["etiqueta_diametro"] = "LARGO"
    inline["medidas"]["etiqueta_diametro_interno"] = "ANCHO"
    inline["valvulas"]["aduccion"]["4"] = 1
    inline["valvulas"]["impulsion"]["4"] = 1
    inline["valvulas"]["aduccion"]["3"] = 0
    inline["valvulas"]["bypass"]["3"] = 0
    inline["valvulas"]["desague"]["3"] = 0

    result = HANDLERS["technical_reports_render_html"]({"id": stored["id"], "report": inline})

    assert '<td class="row-label">LARGO</td>' in result["html"]
    assert '<td class="row-label">ANCHO</td>' in result["html"]
    assert 'font-weight:bold;">2</td>' in result["html"]


def test_import_file_handler_accepts_data_uri_and_unpadded_base64(monkeypatch, tmp_path) -> None:
    from backend.core.technical_reports import database as db_module

    monkeypatch.setattr(db_module, "DEFAULT_DB_PATH", tmp_path / "technical_reports.json")
    raw_csv = b"Informe;CS;Codigo;Tipo\n1;NORTE;RES-22;ELEVADO\n"
    encoded = base64.b64encode(raw_csv).decode("ascii").rstrip("=")
    assert len(encoded) % 4 != 0
    data_uri = f"data:text/csv;base64,{encoded}"

    result = HANDLERS["technical_reports_import_file"]({"filename": "datos.csv", "content_b64": data_uri})

    assert result["imported_count"] == 1
    assert result["total_rows_in_file"] == 1
    reports = HANDLERS["technical_reports_list"]({})["items"]
    assert len(reports) == 1
    assert reports[0]["header"]["cs"] == "NORTE"


def test_import_file_handler_raises_descriptive_error_on_invalid_base64(monkeypatch, tmp_path) -> None:
    from backend.core.technical_reports import database as db_module

    monkeypatch.setattr(db_module, "DEFAULT_DB_PATH", tmp_path / "technical_reports.json")

    with pytest.raises(ValueError, match="No se pudo decodificar el contenido base64"):
        HANDLERS["technical_reports_import_file"]({"filename": "datos.csv", "content_b64": "!!!NOT_VALID_BASE64!!!"})


def test_import_file_handler_imports_xlsx_multisheet(monkeypatch, tmp_path) -> None:
    import io

    from openpyxl import Workbook

    from backend.core.technical_reports import database as db_module

    monkeypatch.setattr(db_module, "DEFAULT_DB_PATH", tmp_path / "technical_reports.json")

    wb = Workbook()
    ws1 = wb.active
    ws1.title = "Instrucciones"
    ws1.append(["Por favor complete los datos en la siguiente hoja"])

    ws2 = wb.create_sheet(title="Reportes")
    ws2.append(["Nro Informe", "Centro de Servicio", "Codigo Infraestructura", "Tipo", "Volumen", "Descarga"])
    ws2.append([4, "CENTRO", "CIS-02", "CISTERNA", 80, "MALO"])

    buf = io.BytesIO()
    wb.save(buf)
    content_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    result = HANDLERS["technical_reports_import_file"]({"filename": "reportes.xlsx", "content_b64": content_b64})

    assert result["imported_count"] == 1
    report = HANDLERS["technical_reports_get"]({"id": "RPT-0004"})["item"]
    assert report["header"]["cs"] == "CENTRO"
    assert report["header"]["tipo"] == "CISTERNA"
    assert report["inspeccion"]["descarga"] == "critico"


