from __future__ import annotations

import pytest

from backend.core import database as db
from backend.core.excel_table import write_table


def _write_mapping_excel(path, rows, headers=("ID", "RENOMBRE")) -> None:
    write_table(path, headers, rows)


class TestParseIdRenameMapping:
    def test_detects_case_insensitive_headers_and_ignores_unmapped_columns(self, tmp_path) -> None:
        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(excel, [
            ("  IMG_0001.jpg  ", "  fachada_norte.jpg  ", "primera"),
            ("IMG_0002.jpg", "fachada_sur", "segunda"),
        ], headers=("id", "Renombre", "Notas"))
        result = db.parse_id_rename_mapping(str(excel))
        assert result == {
            "IMG_0001.jpg": "fachada_norte.jpg",
            "IMG_0002.jpg": "fachada_sur",
        }

    def test_extra_column_missing_rename_raises(self, tmp_path) -> None:
        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(excel, [("A.jpg", "nuevo", "nota")], headers=("ID", "Nombre", "Notas"))
        with pytest.raises(ValueError, match="No se detectó una columna de nuevo nombre"):
            db.parse_id_rename_mapping(str(excel))

    def test_empty_id_raises_with_row(self, tmp_path) -> None:
        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(excel, [("", "nuevo"), ("B.jpg", "b")])
        with pytest.raises(ValueError, match="fila 2"):
            db.parse_id_rename_mapping(str(excel))

    def test_duplicate_id_keeps_excel_row(self, tmp_path) -> None:
        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(excel, [("A.jpg", "uno"), ("A.jpg", "dos")])
        with pytest.raises(ValueError, match=r"ID duplicado 'A\.jpg' en la fila 3"):
            db.parse_id_rename_mapping(str(excel))

    @pytest.mark.parametrize("alias", ["Rename", "new_name", "nuevo_nombre"])
    def test_rename_header_alias(self, tmp_path, alias: str) -> None:
        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(excel, [("A.jpg", "nuevo")], headers=("ID", alias))
        assert db.parse_id_rename_mapping(str(excel)) == {"A.jpg": "nuevo"}

    def test_auto_detect_custom_columns(self, tmp_path) -> None:
        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(
            excel,
            [("A.jpg", "desc_a", "nuevo_a")],
            headers=("Codigo", "Descripcion", "NuevoNombre"),
        )
        result = db.parse_id_rename_mapping(str(excel))
        assert result == {"A.jpg": "nuevo_a"}

    def test_single_column_raises(self, tmp_path) -> None:
        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(excel, [("A.jpg",)], headers=("ID",))
        with pytest.raises(ValueError, match="al menos 2 columnas"):
            db.parse_id_rename_mapping(str(excel))


class TestDbParseMappingHandler:

    def test_auto_detect_response_includes_columns(self, tmp_path) -> None:
        from backend.handlers.database import db_parse_mapping

        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(
            excel,
            [("IMG_0001.jpg", "fachada", "categoria1", "fachada_norte")],
            headers=("ID", "TIPO", "CATEGORIA", "RENOMBRE"),
        )
        result = db_parse_mapping({"path": str(excel), "files": []})
        assert result["mapping"] == {"IMG_0001.jpg": "fachada_norte"}
        assert result["id_column"] == "id"
        assert result["rename_column"] == "renombre"
        assert result["columns"] == ["id", "tipo", "categoria", "renombre"]
        assert db.parse_id_rename_mapping(str(excel)) == result["mapping"]

    def test_explicit_columns_echoed_in_response(self, tmp_path) -> None:
        from backend.handlers.database import db_parse_mapping

        excel = tmp_path / "map.xlsx"
        _write_mapping_excel(
            excel,
            [("A.jpg", "desc", "nuevo_a", "B.jpg", "otro")],
            headers=("Archivo", "Descripcion", "NuevoNombre", "ID", "RENOMBRE"),
        )
        columns = {"id_column": "archivo", "rename_column": "nuevonombre"}
        result = db_parse_mapping({"path": str(excel), "files": [], **columns})
        assert result["mapping"] == {"A.jpg": "nuevo_a"}
        assert result["id_column"] == "archivo"
        assert result["rename_column"] == "nuevonombre"
        assert result["columns"] == ["archivo", "descripcion", "nuevonombre", "id", "renombre"]
        assert db.parse_id_rename_mapping(str(excel), **columns) == result["mapping"]
