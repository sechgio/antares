import base64

import pytest

from backend.handlers import HANDLERS


@pytest.fixture(autouse=True)
def _isolated_fichas_db(monkeypatch, tmp_path):
    from backend.core.fichas_tecnicas import database as db_module

    monkeypatch.setattr(db_module, "DEFAULT_DB_PATH", tmp_path / "fichas_tecnicas.json")
    db_module._db_singleton.reset()
    try:
        yield
    finally:
        db_module._db_singleton.reset()


def test_create_list_update_delete_clear() -> None:
    created = HANDLERS["fichas_tecnicas_create"]({})["item"]
    assert created["id"].startswith("FT-")

    listed = HANDLERS["fichas_tecnicas_list"]({"summary": True})
    assert listed["total"] == 1
    assert listed["items"][0]["id"] == created["id"]

    created["cliente"] = "Cliente Demo"
    created["servicio"]["desinfeccion"] = True
    updated = HANDLERS["fichas_tecnicas_update"]({"id": created["id"], "ficha": created})["item"]
    assert updated["cliente"] == "Cliente Demo"
    assert updated["servicio"]["desinfeccion"] is True

    got = HANDLERS["fichas_tecnicas_get"]({"id": created["id"]})["item"]
    assert got["cliente"] == "Cliente Demo"

    deleted = HANDLERS["fichas_tecnicas_delete"]({"id": created["id"]})
    assert deleted["deleted_id"] == created["id"]
    assert HANDLERS["fichas_tecnicas_list"]({})["total"] == 0

    HANDLERS["fichas_tecnicas_create"]({})
    cleared = HANDLERS["fichas_tecnicas_clear"]({})
    assert cleared["deleted_count"] == 1
    assert cleared["message"] == "Se eliminaron 1 fichas"
    assert HANDLERS["fichas_tecnicas_list"]({})["total"] == 0


def test_crud_errors_preserve_public_messages() -> None:
    with pytest.raises(ValueError, match="Ficha no encontrada: missing"):
        HANDLERS["fichas_tecnicas_get"]({"id": "missing"})
    with pytest.raises(ValueError, match="Ficha no encontrada: missing"):
        HANDLERS["fichas_tecnicas_update"]({"id": "missing", "ficha": {}})
    with pytest.raises(ValueError, match="Ficha no encontrada: missing"):
        HANDLERS["fichas_tecnicas_delete"]({"id": "missing"})
    with pytest.raises(ValueError, match="id y ficha son requeridos"):
        HANDLERS["fichas_tecnicas_update"]({"id": "missing"})


def test_import_file_handler_imports_csv() -> None:
    csv_body = (
        "os_numero;cliente;fecha;direccion;distrito;servicio_desinfeccion\n"
        "N° 00001;ACME;2026-01-15;Calle 1;Surco;X\n"
    )
    content = base64.b64encode(csv_body.encode("utf-8")).decode("ascii")

    result = HANDLERS["fichas_tecnicas_import_file"](
        {"filename": "fichas.csv", "content_b64": content}
    )

    assert result["imported_count"] == 1
    listed = HANDLERS["fichas_tecnicas_list"]({"summary": True})
    assert listed["items"][0]["id"] == "FT-00001"
    assert listed["items"][0]["cliente"] == "ACME"
    full = HANDLERS["fichas_tecnicas_get"]({"id": "FT-00001"})["item"]
    assert full["servicio"]["desinfeccion"] is True
    assert full["distrito"] == "Surco"


def test_import_csv_semicolon_with_few_columns() -> None:
    csv_body = b"os_numero;cliente;servicio_desinfeccion\nN1;Importado;SI\n;Otro;no\n"
    content = base64.b64encode(csv_body).decode("ascii")
    result = HANDLERS["fichas_tecnicas_import_file"](
        {"filename": "min.csv", "content_b64": content}
    )
    assert result["imported_count"] == 2
    full = HANDLERS["fichas_tecnicas_get"]({"id": "FT-00001"})["item"]
    assert full["cliente"] == "Importado"
    assert full["status"] == "draft"
    assert full["servicio"]["desinfeccion"] is True
    other = HANDLERS["fichas_tecnicas_get"]({"id": "FT-00002"})["item"]
    assert other["cliente"] == "Otro"
    assert other["servicio"]["desinfeccion"] is False


def test_render_html_template_and_inline() -> None:
    template = HANDLERS["fichas_tecnicas_render_html"]({"template": True})
    assert "FICHA TÉCNICA DE EVALUACIÓN DE ACTIVIDADES" in template["html"]
    assert template["filename"] == "plantilla_ficha_tecnica.pdf"
    assert "NOMBRE DEL CLIENTE" in template["html"]
    assert "height: 297mm" in template["html"]
    assert "width: 210mm" in template["html"]
    assert "size: A4 portrait" in template["html"]
    assert "page-break-after: always" in template["html"]
    assert "Segoe UI" in template["html"]
    assert "padding: 8px" in template["html"]
    assert "border: 2px solid #333" in template["html"]

    created = HANDLERS["fichas_tecnicas_create"]({})["item"]
    created["cliente"] = "Cliente Inline"
    created["tratamiento"]["pulverizado"] = True
    rendered = HANDLERS["fichas_tecnicas_render_html"](
        {"id": created["id"], "ficha": created}
    )
    assert "Cliente Inline" in rendered["html"]
    assert 'class="checkbox checked"' in rendered["html"]


def test_render_consolidated_html() -> None:
    a = HANDLERS["fichas_tecnicas_create"]({})["item"]
    b = HANDLERS["fichas_tecnicas_create"]({})["item"]
    a["cliente"] = "Cliente Norte"
    b["cliente"] = "Cliente Sur"
    HANDLERS["fichas_tecnicas_update"]({"id": a["id"], "ficha": a})
    HANDLERS["fichas_tecnicas_update"]({"id": b["id"], "ficha": b})

    render = HANDLERS["fichas_tecnicas_render_consolidated_html"]
    plain = render({})
    assert plain["count"] == 2
    assert plain["html"].count('class="container"') == 2
    assert "Cliente Norte" in plain["html"] and "Cliente Sur" in plain["html"]
    assert "data:image/" not in plain["html"]

    result = render({
        "logo_left": "data:image/png;base64,L",
        "logo_right": "data:image/png;base64,R",
    })
    assert result["count"] == 2
    html = result["html"]
    pages = html.split('class="container"')[1:]
    assert len(pages) == 2
    for page, cliente in zip(pages, ("Cliente Norte", "Cliente Sur"), strict=True):
        assert cliente in page
        assert page.count('src="data:image/png;base64,L"') == 1
        assert page.count('src="data:image/png;base64,R"') == 1
