from __future__ import annotations

from io import BytesIO
from typing import TYPE_CHECKING, Any

import openpyxl
import pytest

from backend.core.panel_aviso_corte.errors import InvalidExcelError
from backend.core.panel_aviso_corte.importer import parse_excel_bytes
from backend.core.panel_aviso_corte.models import ExcelSource

if TYPE_CHECKING:
    from collections.abc import Sequence


def _build_xlsx(rows: Sequence[Sequence[Any]]) -> bytes:
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    for row in rows:
        sheet.append(list(row))
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()
    return buffer.getvalue()


@pytest.fixture(scope="module")
def valid_xlsx_bytes() -> bytes:
    return _build_xlsx(
        [
            ["CUADRANTE AFECTADO", "FECHA DE CORTE", "MOTIVO", "DIRECCIÓN"],
            ["CUAD-01", "2024-01-15", "Mantenimiento", "Av. Principal 100"],
            ["CUAD-02", "2024-01-16", "Reparación", "Av. Secundaria 200"],
            ["CUAD-03", "2024-01-17", "Limpieza", "Pasaje Ñandú 50"],
        ],
    )


class TestParseValidXlsx:
    def test_preserves_columns_and_rows_from_valid_workbook(self, valid_xlsx_bytes: bytes) -> None:
        result = parse_excel_bytes(valid_xlsx_bytes, "DATOS.XLSX")
        assert isinstance(result, ExcelSource)
        assert result.filename == "DATOS.XLSX"
        assert result.columns == (
            "CUADRANTE AFECTADO",
            "FECHA DE CORTE",
            "MOTIVO",
            "DIRECCIÓN",
        )

        assert result.normalized_columns == (
            "cuadrante afectado",
            "fecha de corte",
            "motivo",
            "direccion",
        )
        assert result.rows == (
            dict(zip(result.columns, ("CUAD-01", "2024-01-15", "Mantenimiento", "Av. Principal 100"), strict=True)),
            dict(zip(result.columns, ("CUAD-02", "2024-01-16", "Reparación", "Av. Secundaria 200"), strict=True)),
            dict(zip(result.columns, ("CUAD-03", "2024-01-17", "Limpieza", "Pasaje Ñandú 50"), strict=True)),
        )
        assert result.warnings == ()

    def test_normalizes_columns_stripping_symbols(self) -> None:
        content = _build_xlsx(
            [
                ["Motivo (principal):", "Número N°", "Fecha / Hora"],
                ["A", "1", "2024-01-15"],
            ],
        )
        result = parse_excel_bytes(content, "datos.xlsx")
        assert result.filename == "datos.xlsx"
        assert result.normalized_columns == (
            "motivo principal",
            "numero n",
            "fecha hora",
        )

    def test_coerces_values_and_warns_only_for_completely_empty_rows(self) -> None:
        content = _build_xlsx([
            ["A", "B", "C", "CODIGO", "VALOR"],
            ["v1", None, "v3", 123, 4.5],
            [None] * 5,
            [None, None, "v3b", None, None],
            ["v3", "v4", None, 456, 7],
            [None] * 5,
        ])

        result = parse_excel_bytes(content, "x.xlsx")

        assert result.rows == (
            {"A": "v1", "B": "", "C": "v3", "CODIGO": "123", "VALOR": "4.5"},
            {"A": "", "B": "", "C": "v3b", "CODIGO": "", "VALOR": ""},
            {"A": "v3", "B": "v4", "C": "", "CODIGO": "456", "VALOR": "7"},
        )
        assert result.warnings == ("Se omitieron 2 filas totalmente vacías",)


class TestInvalidExtension:
    @pytest.mark.parametrize(
        "bad_name",
        [
            "datos.csv",
            "datos.xls",
            "datos.txt",
            "datos",
            "datos.xlsx.bak",
        ],
    )
    def test_rejects_non_xlsx_extension(
        self, valid_xlsx_bytes: bytes, bad_name: str,
    ) -> None:
        with pytest.raises(
            InvalidExcelError, match=r"^Solo se admiten archivos \.xlsx$",
        ):
            parse_excel_bytes(valid_xlsx_bytes, bad_name)


class TestNoDataRows:
    @pytest.mark.parametrize("empty_rows", [0, 2], ids=["header-only", "empty-rows"])
    def test_rejects_workbook_without_data(self, empty_rows: int) -> None:
        content = _build_xlsx([["A", "B"], *([[None, None]] * empty_rows)])
        with pytest.raises(InvalidExcelError, match=r"^El Excel no contiene filas de datos$"):
            parse_excel_bytes(content, "vacio.xlsx")


class TestRowLimit:
    def test_accepts_max_rows_but_rejects_one_more(self, monkeypatch: pytest.MonkeyPatch) -> None:
        import backend.core.panel_aviso_corte.importer as imp

        monkeypatch.setattr(imp, "MAX_EXCEL_ROWS", 20)
        rows = [["A"], *[[f"v{i}"] for i in range(20)]]
        result = parse_excel_bytes(_build_xlsx(rows), "big.xlsx")
        assert len(result.rows) == 20

        rows.append(["v20"])
        with pytest.raises(InvalidExcelError, match="El Excel excede el límite"):
            parse_excel_bytes(_build_xlsx(rows), "huge.xlsx")


class TestUnreadableFile:
    @pytest.mark.parametrize("content", [
        b"not-a-real-xlsx-just-plain-text",
        b"",
        b"PK\x03\x04" + b"\x00" * 20,
        "not bytes",
    ], ids=["text", "empty", "truncated-zip", "non-bytes"])
    def test_unreadable_content_is_rejected(self, content) -> None:
        with pytest.raises(InvalidExcelError, match=r"^No se pudo leer el archivo Excel:"):
            parse_excel_bytes(content, "datos.xlsx")


class TestInvalidHeader:
    @pytest.mark.parametrize("header", [None, "   "], ids=["missing", "whitespace"])
    def test_rejects_empty_header_cell(self, header: str | None) -> None:
        content = _build_xlsx([["A", header, "C"], ["v1", "v2", "v3"]])
        with pytest.raises(
            InvalidExcelError, match=r"^No se pudo leer el archivo Excel: la cabecera contiene celdas vacías",
        ):
            parse_excel_bytes(content, "datos.xlsx")

    def test_columns_colliding_after_normalization_rejected(self) -> None:
        content = _build_xlsx(
            [
                ["Dirección", "DIRECCION"],
                ["calle 1", "calle 2"],
            ],
        )
        with pytest.raises(
            InvalidExcelError,
            match=r"columnas duplicadas tras normalizar",
        ):
            parse_excel_bytes(content, "datos.xlsx")
