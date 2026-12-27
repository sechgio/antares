import pytest

from backend.core.renamer import RenamerEngine
from tests.conftest import patch_field_names


class TestRenamerMapping:
    @pytest.mark.parametrize(
        ("mapping", "expected"),
        [
            pytest.param({"IMG_0001": "fachada"}, "fachada.jpg", id="sin-extension"),
            pytest.param({"img_0001.jpg": "fachada"}, "fachada.jpg", id="ignora-mayusculas"),
            pytest.param({"OTHER.jpg": "otro"}, "manual.jpg", id="sin-coincidencia"),
            pytest.param({}, "manual.jpg", id="mapeo-vacio"),
        ],
    )
    def test_mapping_or_pattern(self, monkeypatch, tmp_path, mapping, expected) -> None:
        patch_field_names(monkeypatch, "codigo")
        engine = RenamerEngine("{codigo}{ext}")
        archivo = tmp_path / "IMG_0001.jpg"
        archivo.write_text("x")
        assert engine.aplicar(archivo, codigo_manual="manual", file_mapping=mapping) == expected

    def test_mixed_mapping_and_pattern_keeps_secuencia(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo")
        engine = RenamerEngine("img_{seq}{ext}", secuencia_inicial=1)
        mapping = {f"mapped_{i}.jpg": f"fachada_{i}" for i in range(1, 6)}
        results: list[str] = []

        for i in range(1, 6):
            archivo = tmp_path / f"mapped_{i}.jpg"
            archivo.write_text("x")
            results.append(engine.aplicar(archivo, file_mapping=mapping))
            assert engine.secuencia == 1

        for i in range(1, 6):
            archivo = tmp_path / f"pattern_{i}.jpg"
            archivo.write_text("x")
            results.append(engine.aplicar(archivo))

        assert results[:5] == [f"fachada_{i}.jpg" for i in range(1, 6)]
        assert results[5:] == [f"img_{i:03d}.jpg" for i in range(1, 6)]

    def test_preview_lote_unmapped_preserves_original(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo")
        engine = RenamerEngine("img_{seq}{ext}", secuencia_inicial=1)
        mapped = tmp_path / "mapped.jpg"
        orphan = tmp_path / "orphan_1.jpg"
        mapped.write_text("x")
        orphan.write_text("x")

        preview = engine.preview_lote(
            [mapped, orphan],
            file_mapping={"mapped.jpg": "fachada"},
        )

        assert preview[0][1] == "fachada.jpg"
        assert preview[0][2] is True
        assert preview[1][1] == "orphan_1.jpg"
        assert preview[1][2] is False

    def test_preview_lote_empty_patron_unmapped_not_extension_only(
        self, monkeypatch, tmp_path
    ) -> None:
        patch_field_names(monkeypatch, "codigo")
        engine = RenamerEngine("")
        orphan = tmp_path / "orphan.jpg"
        orphan.write_text("x")

        preview = engine.preview_lote(
            [orphan],
            file_mapping={"other.jpg": "renamed"},
        )

        assert preview == [(str(orphan), "orphan.jpg", False)]
