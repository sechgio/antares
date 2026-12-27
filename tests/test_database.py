import pytest

from backend.core import database as db
from backend.core.config_fields import load_fields, save_fields
from backend.core.excel_table import write_table


def _write_excel(path, records) -> None:
    write_table(path, list(records[0]), [list(record.values()) for record in records])


@pytest.fixture
def db_path(tmp_path, monkeypatch):
    db_file = tmp_path / "test_catalogo.db"
    monkeypatch.setattr(db, "get_db_path", lambda: db_file)
    return db_file


@pytest.fixture
def config_path(tmp_path, monkeypatch):
    path = tmp_path / "fields_config.json"
    monkeypatch.setattr("backend.core.config_fields._config_file", lambda: path)
    return path


@pytest.fixture
def catalog(db_path, config_path):
    save_fields([
        {"name": "codigo", "type": "TEXT", "required": True},
        {"name": "nombre", "type": "TEXT"},
    ])
    db.init_db()
    return db_path


class TestInitDb:
    def test_crea_tabla_si_no_existe(self, db_path, monkeypatch, tmp_path) -> None:
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: tmp_path / "fields_config.json",
        )
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True, "unique": True},
            {"name": "nombre", "type": "TEXT"},
        ])
        db.init_db()
        assert db_path.exists()

    def test_init_db_tolera_campo_id_en_config_antigua(self, db_path, monkeypatch, tmp_path) -> None:
        import json
        import sqlite3

        config_path = tmp_path / "fields_config.json"
        config_path.write_text(
            json.dumps({
                "fields": [
                    {"name": "id", "type": "TEXT"},
                    {"name": "nombre", "type": "TEXT"},
                ],
            }),
            encoding="utf-8",
        )
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        from backend.core.config_fields import _invalidate_fields_cache

        _invalidate_fields_cache()

        db.init_db()

        conn = sqlite3.connect(str(db_path))
        try:
            cols = [row[1] for row in conn.execute("PRAGMA table_info(imagenes)").fetchall()]
        finally:
            conn.close()
        assert cols == ["id", "nombre"]

    def test_migra_datos_cuando_cambia_esquema(self, db_path, catalog) -> None:
        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("1", "Test"))
        conn.commit()
        conn.close()

        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
            {"name": "marca", "type": "TEXT"},
        ])
        db.init_db()

        lote = db.buscar_lote_por_codigos(["1"])
        assert "1" in lote
        assert lote["1"]["codigo"] == "1"
        assert lote["1"]["nombre"] == "Test"

    def test_aborta_migracion_si_vaciaria_catalogo(self, db_path, monkeypatch, tmp_path) -> None:
        from backend.core.exceptions import DatabaseError

        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
        ])
        db.init_db()
        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("KEEP", "Intact"))
        conn.commit()
        conn.close()

        save_fields([
            {"name": "archivo", "type": "TEXT", "required": True},
            {"name": "cliente", "type": "TEXT"},
        ])
        with pytest.raises(DatabaseError, match=r"vacía|vaciar|abortada|catálogo"):
            db.init_db()

        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
        ])
        rows = db.obtener_todos()
        assert rows == [{"codigo": "KEEP", "nombre": "Intact"}]


class TestBuscarLotePorCodigos:
    def test_encuentra_registro(self, db_path, catalog) -> None:

        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("ABC", "Producto"))
        conn.commit()
        conn.close()

        resultado = db.buscar_lote_por_codigos(["ABC"])
        assert "ABC" in resultado
        assert resultado["ABC"]["codigo"] == "ABC"
        assert resultado["ABC"]["nombre"] == "Producto"
        assert set(resultado["ABC"].keys()) == {"codigo", "nombre"}

    def test_busca_case_insensitive(self, db_path, catalog) -> None:
        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("ABC", "Producto"))
        conn.commit()
        conn.close()

        lote = db.buscar_lote_por_codigos(["abc"])
        assert "abc" in lote
        assert lote["abc"]["codigo"] == "ABC"

        por_col = db.buscar_por_columna(["abc"], "codigo")
        assert "abc" in por_col
        assert por_col["abc"]["nombre"] == "Producto"
        assert db.contar_por_columna(["abc", "ABC"], "codigo") == 1

    def test_no_encuentra_retorna_vacio(self, db_path, config_path) -> None:
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
        ])
        db.init_db()

        assert db.buscar_lote_por_codigos(["NO_EXISTE"]) == {}

    def test_strip_en_busqueda(self, db_path, config_path) -> None:
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
        ])
        db.init_db()

        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo) VALUES (?)", ("XYZ",))
        conn.commit()
        conn.close()

        resultado = db.buscar_lote_por_codigos(["  XYZ  "])
        assert "XYZ" in resultado
        assert resultado["XYZ"]["codigo"] == "XYZ"

    def test_busca_por_cualquier_campo_texto_si_codigo_no_coincide(self, db_path, config_path) -> None:
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
            {"name": "modelo", "type": "TEXT"},
        ])
        db.init_db()

        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute(
            "INSERT INTO imagenes (codigo, nombre, modelo) VALUES (?, ?, ?)",
            ("1", "69466481", "Modelo 2024"),
        )
        conn.commit()
        conn.close()

        resultado = db.buscar_lote_por_codigos(["69466481"])

        assert "69466481" in resultado
        assert resultado["69466481"]["codigo"] == "1"
        assert resultado["69466481"]["nombre"] == "69466481"

    def test_buscar_por_columna_obsoleta_retorna_vacio(self, db_path, config_path) -> None:
        save_fields([
            {"name": "archivo", "type": "TEXT", "required": True},
            {"name": "cliente", "type": "TEXT"},
        ])
        db.init_db()

        assert db.buscar_por_columna(["IMG-001"], "codigo") == {}

    def test_buscar_por_columna_duplicado_conserva_primero_y_avisa(self, db_path, caplog, catalog) -> None:

        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("DUP", "primero"))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("DUP", "segundo"))
        conn.commit()
        conn.close()

        import logging
        with caplog.at_level(logging.WARNING, logger="backend.core.database"):
            resultado = db.buscar_por_columna(["DUP"], "codigo")

        assert "DUP" in resultado
        assert resultado["DUP"]["nombre"] == "primero"
        assert any("DUP" in rec.message for rec in caplog.records)

    def test_buscar_lote_por_codigos_duplicado_conserva_primero_y_avisa(self, db_path, caplog, catalog) -> None:

        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("DUP", "primero"))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("DUP", "segundo"))
        conn.commit()
        conn.close()

        import logging
        with caplog.at_level(logging.WARNING, logger="backend.core.database"):
            resultado = db.buscar_lote_por_codigos(["DUP"])

        assert resultado["DUP"]["nombre"] == "primero"
        assert any("DUP" in rec.message for rec in caplog.records)

    def test_buscar_lote_por_codigos_mismo_registro_varios_campos_no_es_colision(
        self, db_path, caplog, config_path,
    ) -> None:
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "alias", "type": "TEXT"},
        ])
        db.init_db()

        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, alias) VALUES (?, ?)", ("X1", "X1"))
        conn.commit()
        conn.close()

        import logging
        with caplog.at_level(logging.WARNING, logger="backend.core.database"):
            resultado = db.buscar_lote_por_codigos(["X1"])

        assert resultado["X1"]["codigo"] == "X1"
        assert not caplog.records


class TestImportarExcel:
    def test_fallo_de_migracion_no_deja_la_configuracion_adelantada(
        self, db_path, monkeypatch, tmp_path, config_path,
    ) -> None:
        old_fields = [
            {"name": "codigo", "type": "TEXT", "required": True, "unique": True},
            {"name": "nombre", "type": "TEXT", "required": False, "unique": False},
        ]
        save_fields(old_fields)

        excel_path = tmp_path / "migration-error.xlsx"
        _write_excel(excel_path, [{"codigo": "C-1", "nuevo": "valor"}])

        def fail_init(**_kwargs):
            raise RuntimeError("schema migration failed")

        monkeypatch.setattr(db, "init_db", fail_init)

        with pytest.raises(RuntimeError, match="schema migration failed"):
            db.importar_excel(str(excel_path))

        assert load_fields() == old_fields

    def test_importacion_no_desplaza_valores_con_columna_id_reservada(self, db_path, tmp_path, config_path) -> None:
        excel_path = tmp_path / "with_id.xlsx"
        _write_excel(excel_path, [
            {"id": "external-1", "codigo": "C-1", "nombre": "Nombre 1"},
        ])

        imported = db.importar_excel(str(excel_path))

        assert imported == {"inserted": 1, "skipped": 0}
        assert db.obtener_todos() == [{"codigo": "C-1", "nombre": "Nombre 1"}]

    def test_importa_columnas_nuevas_del_excel_al_esquema(self, db_path, tmp_path, config_path) -> None:
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "marca", "type": "TEXT"},
        ])

        excel_path = tmp_path / "gio.xlsx"
        _write_excel(excel_path, [
            {"codigo": "1", "nombre": "69466481", "marca": "Marca X", "modelo": "Modelo 2024"},
        ])

        imported = db.importar_excel(str(excel_path))
        rows = db.obtener_todos()

        assert imported == {"inserted": 1, "skipped": 0}
        assert rows == [{
            "codigo": "1",
            "marca": "Marca X",
            "nombre": "69466481",
            "modelo": "Modelo 2024",
        }]

    def test_importacion_reporta_skipped_en_filas_invalidas(self, db_path, tmp_path, config_path) -> None:
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
        ])

        excel_path = tmp_path / "mixed.xlsx"
        _write_excel(excel_path, [
            {"codigo": "OK1", "nombre": "Valido"},
            {"codigo": "", "nombre": "Sin codigo"},
            {"codigo": None, "nombre": "Nulo"},
            {"codigo": "OK2", "nombre": "Otro"},
        ])

        db.init_db()
        import sqlite3
        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("OLD", "viejo"))
        conn.commit()
        conn.close()

        result = db.importar_excel(str(excel_path))
        assert result == {"inserted": 2, "skipped": 2}
        rows = db.obtener_todos()
        assert len(rows) == 2
        assert {r["codigo"] for r in rows} == {"OK1", "OK2"}
        assert all(r["codigo"] != "OLD" for r in rows)

    def test_importacion_sincroniza_esquema_con_columnas_del_excel(self, db_path, tmp_path, config_path) -> None:
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
            {"name": "columna_obsoleta", "type": "TEXT"},
        ])

        excel_path = tmp_path / "nueva_base.xlsx"
        _write_excel(excel_path, [
            {"archivo": "IMG-001.jpg", "cliente": "Cliente Norte"},
        ])

        imported = db.importar_excel(str(excel_path))

        assert imported == {"inserted": 1, "skipped": 0}
        assert [f["name"] for f in load_fields()] == ["archivo", "cliente"]
        assert db.obtener_todos() == [{"archivo": "IMG-001.jpg", "cliente": "Cliente Norte"}]


class TestExportarExcel:
    def test_exportar_conserva_nombre_sin_extension(self, db_path, catalog, tmp_path) -> None:
        dest = tmp_path / "salida"

        assert db.exportar_excel(str(dest)) == 0

        assert dest.is_file()
        assert not (tmp_path / "salida.xlsx").exists()

    def test_exportar_sobrescribe_destino_y_no_deja_temporal(self, db_path, catalog, tmp_path) -> None:
        import sqlite3

        conn = sqlite3.connect(str(db_path))
        conn.execute("INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)", ("ABC", "Producto"))
        conn.commit()
        conn.close()
        dest = tmp_path / "salida.xlsx"
        dest.write_bytes(b"old")

        assert db.exportar_excel(str(dest)) == 1

        assert dest.read_bytes() != b"old"
        assert not list(tmp_path.glob("salida.xlsx.*.tmp"))

    def test_fallo_de_escritura_conserva_destino_existente(self, db_path, catalog, tmp_path, monkeypatch) -> None:
        dest = tmp_path / "salida.xlsx"
        dest.write_bytes(b"old")

        def fail_write(*_args, **_kwargs) -> None:
            raise RuntimeError("write boom")

        monkeypatch.setattr(db, "write_table", fail_write)
        with pytest.raises(RuntimeError, match="write boom"):
            db.exportar_excel(str(dest))

        assert dest.read_bytes() == b"old"
        assert not list(tmp_path.glob("salida.xlsx.*.tmp"))


class TestGenerarPlantillaExcel:
    def test_generar_sobrescribe_destino_y_no_deja_temporal(self, catalog, tmp_path) -> None:
        dest = tmp_path / "plantilla.xlsx"
        dest.write_bytes(b"old")

        assert db.generar_plantilla_excel(str(dest)) == 1

        assert dest.read_bytes() != b"old"
        assert not list(tmp_path.glob("plantilla.xlsx.*.tmp"))


class TestObtenerTodos:
    def test_retorna_lista_vacia(self, db_path, config_path) -> None:
        save_fields([{"name": "codigo", "type": "TEXT"}])
        db.init_db()
        assert db.obtener_todos() == []


class TestLowerExpressionIndexes:

    def _setup_fields(self, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True, "unique": True},
            {"name": "nombre", "type": "TEXT"},
        ])

    def test_init_db_crea_indices_lower(self, db_path, monkeypatch, tmp_path) -> None:
        self._setup_fields(monkeypatch, tmp_path)
        db.init_db()

        import sqlite3

        conn = sqlite3.connect(str(db_path))
        try:
            names = {
                row[1]
                for row in conn.execute("PRAGMA index_list(imagenes)").fetchall()
            }
        finally:
            conn.close()

        assert "idx_imagenes_codigo" in names
        assert "idx_imagenes_nombre" not in names
        assert "idx_imagenes_lower_codigo" in names
        assert "idx_imagenes_lower_nombre" in names

    def test_segundo_init_db_no_ejecuta_ddl_en_estado_estable(self, db_path, monkeypatch, tmp_path) -> None:
        self._setup_fields(monkeypatch, tmp_path)
        db.init_db()

        from backend.core.repository import get_connection

        conn = get_connection(db_path)
        statements: list[str] = []
        conn.set_trace_callback(statements.append)
        try:
            db.init_db()
        finally:
            conn.set_trace_callback(None)

        ddl = [
            stmt for stmt in statements
            if stmt.lstrip().upper().startswith(("CREATE", "DROP", "ALTER"))
        ]
        assert ddl == [], f"init_db en estado estable no debe emitir DDL: {ddl}"
        assert statements, "el trace debe capturar las lecturas del init para ser una prueba válida"

    def test_init_db_reconcilia_indices_en_delta(self, db_path, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True, "unique": True},
            {"name": "nombre", "type": "TEXT"},
        ])
        db.init_db()

        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
            {"name": "marca", "type": "TEXT"},
        ])
        db.init_db()

        import sqlite3

        conn = sqlite3.connect(str(db_path))
        try:
            names = {
                row[1]
                for row in conn.execute("PRAGMA index_list(imagenes)").fetchall()
            }
        finally:
            conn.close()

        assert "idx_imagenes_codigo" not in names
        assert "idx_imagenes_lower_codigo" in names
        assert "idx_imagenes_lower_nombre" in names
        assert "idx_imagenes_lower_marca" in names

    def test_init_db_crea_indice_unique_al_hacerse_unique_el_campo(self, db_path, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
        ])
        db.init_db()

        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True, "unique": True},
            {"name": "nombre", "type": "TEXT"},
        ])
        db.init_db()

        import sqlite3

        conn = sqlite3.connect(str(db_path))
        try:
            indexes = {
                row[1]: row[2]
                for row in conn.execute("PRAGMA index_list(imagenes)").fetchall()
            }
        finally:
            conn.close()

        assert "idx_imagenes_codigo" in indexes
        assert indexes["idx_imagenes_codigo"] == 1

    def test_buscar_casefold_con_datos_mixtos(self, db_path, monkeypatch, tmp_path) -> None:
        self._setup_fields(monkeypatch, tmp_path)
        db.init_db()

        import sqlite3

        conn = sqlite3.connect(str(db_path))
        try:
            conn.executemany(
                "INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)",
                [
                    ("AbC-001", "Producto Uno"),
                    ("xyz-002", "Producto Dos"),
                    ("MiXeD", "Producto Tres"),
                ],
            )
            conn.commit()
        finally:
            conn.close()

        lote = db.buscar_lote_por_codigos(["abc-001", "XYZ-002", "mixed", "ausente"])
        assert lote == {
            "abc-001": {"codigo": "AbC-001", "nombre": "Producto Uno"},
            "XYZ-002": {"codigo": "xyz-002", "nombre": "Producto Dos"},
            "mixed": {"codigo": "MiXeD", "nombre": "Producto Tres"},
        }

        por_col = db.buscar_por_columna(["ABC-001", "Mixed"], "codigo")
        assert set(por_col) == {"ABC-001", "Mixed"}
        assert por_col["ABC-001"]["nombre"] == "Producto Uno"
        assert por_col["Mixed"]["nombre"] == "Producto Tres"

    def test_explain_puede_usar_indice_lower(self, db_path, monkeypatch, tmp_path) -> None:
        self._setup_fields(monkeypatch, tmp_path)
        db.init_db()

        import sqlite3

        conn = sqlite3.connect(str(db_path))
        try:
            conn.executemany(
                "INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)",
                [(f"CODE-{i:04d}", f"Name {i}") for i in range(10_000)],
            )
            conn.commit()
            conn.execute("ANALYZE")
            plan_rows = conn.execute(
                "EXPLAIN QUERY PLAN SELECT codigo, nombre FROM imagenes "
                "WHERE lower(codigo) IN (?, ?, ?)",
                ("code-0001", "code-0050", "code-0199"),
            ).fetchall()
        finally:
            conn.close()

        plan_text = " ".join(str(cell) for row in plan_rows for cell in row).upper()
        assert "INDEX" in plan_text, f"el planner no usa el índice LOWER: {plan_rows}"
        assert "LOWER" in plan_text or "IDX_IMAGENES_LOWER_CODIGO" in plan_text


class TestMigrationStreaming:

    def _seed(self, db_path: object, n: int) -> None:
        import sqlite3
        conn = sqlite3.connect(str(db_path))
        try:
            conn.executemany(
                "INSERT INTO imagenes (codigo, nombre) VALUES (?, ?)",
                [(f"CODE-{i:04d}", f"Name {i}") for i in range(n)],
            )
            conn.commit()
        finally:
            conn.close()

    def test_migracion_preserva_miles_de_filas(self, db_path, catalog) -> None:
        self._seed(db_path, 1500)

        save_fields([
            {"name": "codigo", "type": "TEXT", "required": True},
            {"name": "nombre", "type": "TEXT"},
            {"name": "marca", "type": "TEXT"},
        ])
        db.init_db()

        rows = db.obtener_todos()
        assert len(rows) == 1500
        assert rows[0]["codigo"] == "CODE-0000"
        assert rows[1499]["codigo"] == "CODE-1499"
        assert all(r["nombre"] == f"Name {i}" for i, r in enumerate(rows))

    def test_migracion_wipe_con_muchas_filas(self, db_path, catalog) -> None:
        self._seed(db_path, 1200)

        save_fields([
            {"name": "archivo", "type": "TEXT", "required": True},
            {"name": "cliente", "type": "TEXT"},
        ])
        db.init_db(allow_catalog_wipe=True)

        assert db.obtener_todos() == []


@pytest.mark.parametrize("rows", [[], [[None, "sin código"]], [["A", "uno"], ["A", "dos"]]])
def test_importacion_fallida_conserva_catalogo_tras_reabrir(db_path, config_path, tmp_path, rows):
    from backend.core.config_fields import _invalidate_fields_cache
    from backend.core.exceptions import DatabaseError
    from backend.core.repository import close_connection

    save_fields([{"name": "codigo", "type": "TEXT", "required": True, "unique": True},
                 {"name": "detalle", "type": "TEXT"}])
    original = load_fields()
    path = tmp_path / "catalogo.xlsx"
    write_table(path, ["codigo", "detalle"], [["A", "original"]])
    db.importar_excel(str(path))
    write_table(path, ["codigo", "nuevo"], rows)
    with pytest.raises((ValueError, DatabaseError)):
        db.importar_excel(str(path))
    close_connection()
    _invalidate_fields_cache()
    db.init_db()
    assert load_fields() == original
    assert db.obtener_todos() == [{"codigo": "A", "detalle": "original"}]


def test_failed_migration_read_preserves_rows(catalog):
    import sqlite3

    from backend.core.exceptions import DatabaseError
    from backend.core.repository import get_connection

    conn = get_connection(catalog)
    conn.execute("INSERT INTO imagenes(codigo,nombre) VALUES ('A','original')")
    old = load_fields()
    save_fields(old[:1])

    def deny_count(action, _arg, name, *_rest):
        return sqlite3.SQLITE_DENY if action == sqlite3.SQLITE_FUNCTION and name == "count" else sqlite3.SQLITE_OK

    conn.set_authorizer(deny_count)
    try:
        with pytest.raises(DatabaseError):
            db.init_db()
    finally:
        conn.set_authorizer(None)
    save_fields(old)
    db.init_db()
    assert db.obtener_todos() == [{"codigo": "A", "nombre": "original"}]


def test_toggle_required_and_unique_preserves_rows(catalog):
    import sqlite3

    from backend.core.repository import get_connection

    conn = get_connection(catalog)
    conn.execute("INSERT INTO imagenes(codigo,nombre) VALUES ('A','original')")
    original = load_fields()
    save_fields([original[0], dict(original[1], required=True, unique=True)])
    db.init_db()
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO imagenes(codigo) VALUES ('B')")
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO imagenes(codigo,nombre) VALUES ('B','original')")
    save_fields(original)
    db.init_db()
    conn.execute("INSERT INTO imagenes(codigo) VALUES ('B')")
    conn.execute("INSERT INTO imagenes(codigo,nombre) VALUES ('C','original')")
    assert len(db.obtener_todos()) == 3


def test_required_migration_fills_null_values(catalog):
    from backend.core.repository import get_connection

    conn = get_connection(catalog)
    conn.execute("INSERT INTO imagenes(codigo,nombre) VALUES ('A', NULL)")
    original = load_fields()
    save_fields([original[0], dict(original[1], required=True)])
    db.init_db()
    assert db.obtener_todos() == [{"codigo": "A", "nombre": ""}]
    save_fields(original)
    db.init_db()
    assert db.obtener_todos() == [{"codigo": "A", "nombre": ""}]


def test_column_suffix_collision_preserves_all_values(tmp_path, db_path, config_path):
    path = tmp_path / "headers.xlsx"
    write_table(path, ["dato", "dato", "dato_2"], [["a", "b", "c"]])
    db.importar_excel(str(path))
    assert list(db.obtener_todos()[0].values()) == ["a", "b", "c"]


def test_catalog_total_exceeds_preview_size(catalog, tmp_path):
    from backend.handlers.database import db_columns

    path = tmp_path / "many.xlsx"
    write_table(path, ["codigo"], [[str(i)] for i in range(110)])
    db.importar_excel(str(path))
    result = db_columns({})
    assert len(result["records"]) == 100
    assert result["total"] == 110


def test_interrupted_excel_publication_restores_matching_config(catalog, tmp_path):
    import json

    from backend.core.repository import close_connection, get_connection

    conn = get_connection(catalog)
    conn.execute("INSERT INTO imagenes(codigo,nombre) VALUES ('A','original')")
    conn.execute("CREATE TABLE catalog_import_rollback AS SELECT ? AS fields", (json.dumps(load_fields()),))
    save_fields([{"name": "codigo", "type": "TEXT"}, {"name": "otro", "type": "TEXT"}])
    close_connection()
    db.init_db()
    assert db.obtener_todos() == [{"codigo": "A", "nombre": "original"}]
    path = tmp_path / "next.xlsx"
    write_table(path, ["codigo", "nuevo"], [["B", "nuevo"]])
    db.importar_excel(str(path))
    close_connection()
    db.init_db()
    assert db.obtener_todos() == [{"codigo": "B", "nuevo": "nuevo"}]


def test_only_ignored_values_do_not_replace_catalog(catalog, tmp_path):
    from backend.core.repository import get_connection

    get_connection(catalog).execute("INSERT INTO imagenes(codigo,nombre) VALUES ('A','original')")
    path = tmp_path / "ignored.xlsx"
    write_table(path, ["id", "nota"], [[7, None]])
    with pytest.raises(ValueError, match="registros válidos"):
        db.importar_excel(str(path))
    assert db.obtener_todos() == [{"codigo": "A", "nombre": "original"}]


def test_stream_error_after_first_batch_preserves_catalog(catalog, tmp_path, monkeypatch):
    from openpyxl.worksheet._read_only import ReadOnlyWorksheet

    from backend.core.repository import close_connection, get_connection

    path = tmp_path / "stream.xlsx"
    write_table(path, ["codigo", "nota"], [[str(i), "nuevo"] for i in range(500)])
    get_connection(catalog).execute("INSERT INTO imagenes(codigo,nombre) VALUES ('A','original')")
    original = ReadOnlyWorksheet.iter_rows

    def interrupted(*args, **kwargs):
        yield from original(*args, **kwargs)
        raise OSError("lectura interrumpida")

    with monkeypatch.context() as patch:
        patch.setattr(ReadOnlyWorksheet, "iter_rows", interrupted)
        with pytest.raises(OSError, match="interrumpida"):
            db.importar_excel(str(path))
    close_connection()
    db.init_db()
    assert db.obtener_todos() == [{"codigo": "A", "nombre": "original"}]
    assert db.importar_excel(str(path))["inserted"] == 500
