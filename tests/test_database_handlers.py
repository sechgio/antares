from __future__ import annotations

import pytest

import backend.handlers.database as h


def test_db_import_mapea_stats(monkeypatch) -> None:
    monkeypatch.setattr(h, "importar_excel", lambda _p: {"inserted": 7, "skipped": 2})
    assert h.db_import({"path": "x.xlsx"}) == {"imported": 7, "inserted": 7, "skipped": 2}


def test_db_import_sin_path_falla_validacion() -> None:
    with pytest.raises(ValueError):
        h.db_import({})


@pytest.mark.parametrize(("params", "expected_path", "count"), [
    ({"path": "out.xlsx"}, "out.xlsx", 11),
    ({"path": "antares-write_token", "_resolved_output_path": r"C:\destino\out.xlsx"}, r"C:\destino\out.xlsx", 3),
    ({"path": r"C:\destino\out.xlsx"}, r"C:\destino\out.xlsx", 1),
])
def test_db_export_usa_ruta_correcta_y_devuelve_total(monkeypatch, params, expected_path, count) -> None:
    calls: list[str] = []
    monkeypatch.setattr(h, "exportar_excel", lambda p: calls.append(p) or count)
    assert h.db_export(params) == {"exported": count}
    assert calls == [expected_path]


@pytest.mark.parametrize(("handler", "writer", "path"), [
    (h.db_export, "exportar_excel", r"C:\destino\out.xlsx:secret"),
    (h.db_template, "generar_plantilla_excel", "plantilla.xlsx:secret"),
])
def test_db_rechaza_ads_antes_de_escribir(monkeypatch, handler, writer, path) -> None:
    calls: list[str] = []
    monkeypatch.setattr(h, writer, calls.append)
    with pytest.raises(ValueError, match="Alternate Data Stream"):
        handler({"path": path})
    assert calls == []


def test_db_clear_devuelve_cleared(monkeypatch) -> None:
    monkeypatch.setattr(h, "limpiar_base_datos", lambda: 4)
    assert h.db_clear({}) == {"cleared": 4}


@pytest.mark.parametrize(("params", "returned", "written"), [
    ({"path": "salida"}, "salida.xlsx", "salida.xlsx"),
    ({"path": "ya.xlsx"}, "ya.xlsx", "ya.xlsx"),
    (
        {"path": "antares-write_token", "_resolved_output_path": r"C:\destino\plantilla.xlsx"},
        "antares-write_token.xlsx",
        r"C:\destino\plantilla.xlsx",
    ),
])
def test_db_template_devuelve_ruta_publica_y_escribe_en_destino(monkeypatch, params, returned, written) -> None:
    calls: list[str] = []
    monkeypatch.setattr(h, "generar_plantilla_excel", calls.append)
    assert h.db_template(params) == {"path": returned}
    assert calls == [written]


def test_db_fields_devuelve_campos(monkeypatch) -> None:
    monkeypatch.setattr(h, "load_fields", lambda: [{"name": "a"}])
    assert h.db_fields({}) == {"fields": [{"name": "a"}]}


@pytest.mark.parametrize(("handler", "params", "expected"), [
    (h.db_fields_update, {"fields": [{"name": "new"}]}, [[{"name": "new"}], [{"name": "old"}]]),
    (h.db_fields_reset, {}, [[{"name": "old"}]]),
])
def test_db_fields_rollback_cuando_init_db_falla(monkeypatch, handler, params, expected) -> None:
    monkeypatch.setattr("backend.core.config_fields.validate_field_defs", lambda f: f)
    monkeypatch.setattr("backend.core.database.validate_fields_migration", lambda _f: None)
    monkeypatch.setattr("backend.core.config_fields.load_fields", lambda: [{"name": "old"}])
    if handler is h.db_fields_reset:
        monkeypatch.setattr("backend.core.config_fields.reset_to_defaults", lambda: [{"name": "def"}])
    saved: list[list[dict]] = []
    monkeypatch.setattr("backend.core.config_fields.save_fields", saved.append)

    def _boom() -> None:
        raise RuntimeError("init falló")

    monkeypatch.setattr("backend.core.database.init_db", _boom)
    with pytest.raises(RuntimeError, match="init falló"):
        handler(params)
    assert saved == expected


def test_db_validate_mapping_rechaza_no_dict() -> None:
    with pytest.raises(ValueError, match="diccionario"):
        h.db_validate_mapping({"mapping": [1, 2]})


def test_db_columns_devuelve_campos_y_registros(monkeypatch) -> None:
    monkeypatch.setattr(h, "get_field_names", lambda: ["a", "b"])
    monkeypatch.setattr("backend.core.database.obtener_todos", lambda limit=100: [{"a": 1}])
    monkeypatch.setattr("backend.core.database.count_catalog_rows", lambda: 101)
    out = h.db_columns({})
    assert out == {"columns": ["a", "b"], "records": [{"a": 1}], "total": 101}


def test_rename_patterns_handlers(monkeypatch) -> None:
    monkeypatch.setattr(h, "load_patterns", lambda: [{"p": 1}])
    monkeypatch.setattr(h, "save_patterns", lambda p: p)
    monkeypatch.setattr(h, "reset_patterns_defaults", lambda: [{"d": 1}])
    assert h.rename_patterns_get({}) == {"patterns": [{"p": 1}]}
    assert h.rename_patterns_update({"patterns": [{"x": 2}]}) == {"patterns": [{"x": 2}]}
    assert h.rename_patterns_reset({}) == {"patterns": [{"d": 1}]}
