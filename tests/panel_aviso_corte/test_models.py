from __future__ import annotations

from dataclasses import FrozenInstanceError

import pytest

from backend.core.panel_aviso_corte.errors import (
    InvalidMatchRuleError,
    InvalidPanelError,
)
from backend.core.panel_aviso_corte.models import (
    MAX_EXCEL_ROWS,
    MAX_IMAGE_BYTES,
    MAX_IMAGES_PER_PANEL,
    MAX_LOGO_BYTES,
    MatchRule,
    Panel,
    PanelImageRef,
)


def _ref(position: int, *, filename: str | None = None, direccion: str = "Calle X") -> PanelImageRef:
    return PanelImageRef(
        filename=filename or f"img_{position}.jpg",
        caption=f"IMAGEN N°{position}: {direccion}",
        position=position,
    )


def test_public_panel_limits() -> None:
    assert MAX_IMAGES_PER_PANEL == 4
    assert MAX_EXCEL_ROWS == 10_000
    assert MAX_LOGO_BYTES == 5 * 1024 * 1024
    assert MAX_IMAGE_BYTES == 15 * 1024 * 1024


class TestPanelImageRefCaption:
    @pytest.mark.parametrize(("filename", "caption", "error"), [
        ("foto.jpg", "Imagen 1: direccion", "caption"),
        ("", "IMAGEN N°1: direccion", "filename"),
    ])
    def test_invalid_image_metadata_raises(self, filename: str, caption: str, error: str) -> None:
        with pytest.raises(InvalidPanelError, match=error):
            PanelImageRef(filename=filename, caption=caption, position=1)

    def test_caption_number_can_exceed_panel_capacity_and_differ_from_position(self) -> None:
        ref = PanelImageRef(
            filename="foto.jpg",
            caption="IMAGEN N°42: direccion",
            position=3,
        )
        assert ref.position == 3
        assert ref.caption == "IMAGEN N°42: direccion"

    @pytest.mark.parametrize("bad_pos", [0, 5, -1, 42])
    def test_position_out_of_1_to_4_raises(self, bad_pos: int) -> None:
        with pytest.raises(InvalidPanelError, match="position"):
            PanelImageRef(
                filename="foto.jpg",
                caption="IMAGEN N°1: direccion",
                position=bad_pos,
            )


class TestPanelCapacityAndPositions:
    @pytest.mark.parametrize(("images", "error"), [
        ((*(_ref(p) for p in range(1, 5)), _ref(4, filename="extra.jpg")), "imagenes: máximo 4"),
        ((_ref(1), _ref(2), _ref(2, filename="dup.jpg")), "posiciones"),
        ([_ref(1), _ref(2)], "imagenes: debe ser tuple"),
        (({"filename": "x.jpg"},), r"imagenes\[0\]"),
    ], ids=["capacidad", "posicion-repetida", "lista", "referencia-invalida"])
    def test_invalid_panel_images_raise(self, images, error: str) -> None:
        with pytest.raises(InvalidPanelError, match=error):
            Panel(cuadrante="CUAD-1", fecha_corte="2024-01-15", motivo="Trabajos", imagenes=images)

    def test_panel_with_0_to_4_images_is_valid(self) -> None:
        for count in range(5):
            refs = tuple(_ref(p) for p in range(1, count + 1))
            panel = Panel(
                cuadrante="CUAD-1",
                fecha_corte="2024-01-15",
                motivo="Trabajos",
                imagenes=refs,
            )
            assert len(panel.imagenes) == count


class TestPanelFechaCorte:
    @pytest.mark.parametrize(
        "bad_date",
        [
            "31-12-2024",
            "2024/12/31",
            "2024-1-1",
            "2024-13-01 ",
            "2024-12-31T00:00:00",
            "abcd-ef-gh",
            "2024",
        ],
    )
    def test_non_iso_fecha_raises(self, bad_date: str) -> None:
        with pytest.raises(InvalidPanelError, match="fecha_corte"):
            Panel(
                cuadrante="CUAD-1",
                fecha_corte=bad_date,
                motivo="Trabajos",
            )


class TestPanelSourceRowIndex:
    def test_negative_raises(self) -> None:
        with pytest.raises(InvalidPanelError, match="source_row_index"):
            Panel(
                cuadrante="CUAD-1",
                fecha_corte="",
                motivo="Trabajos",
                source_row_index=-1,
            )


class TestMatchRule:
    @pytest.mark.parametrize(("key", "strategy", "pattern", "error"), [
        ("CODIGO", "regex", r"^img_(\d+)", "clave"),
        ("CODIGO", "regex", r"^img_(?P<otro>\d+)", "clave"),
        ("CODIGO", "regex", r"(?P<clave>[", "expresión regular inválida"),
        ("CODIGO", "regex", None, "regex_pattern: debe ser una cadena"),
        ("", "prefix", None, "key_column"),
        ("CODIGO", "fuzzy", None, "strategy"),
    ], ids=["sin-grupo", "otro-grupo", "sintaxis", "sin-patron", "sin-columna", "estrategia"])
    def test_invalid_rule_raises(self, key, strategy, pattern, error) -> None:
        with pytest.raises(InvalidMatchRuleError, match=error):
            MatchRule(key_column=key, strategy=strategy, regex_pattern=pattern)


def test_panel_image_and_match_rule_are_frozen() -> None:
    ref = _ref(1)
    panel = Panel(cuadrante="CUAD-1", fecha_corte="", motivo="Trabajos", imagenes=(ref,))
    rule = MatchRule(key_column="CODIGO", strategy="prefix")
    with pytest.raises(FrozenInstanceError):
        panel.cuadrante = "otro"
    with pytest.raises(FrozenInstanceError):
        ref.position = 2
    with pytest.raises(FrozenInstanceError):
        rule.strategy = "contains"
