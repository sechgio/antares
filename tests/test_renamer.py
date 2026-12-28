import pytest

from backend.core.renamer import RenamerEngine
from tests.conftest import patch_field_names


class TestRenamerEngine:

    def test_patron_por_defecto_usa_los_dos_primeros_campos(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo", "nombre", "categoria")
        engine = RenamerEngine(patron=None)
        assert engine.patron == "{codigo}_{nombre}{ext}"
        datos = {"codigo": "1", "nombre": "2454514245"}
        assert engine.aplicar(tmp_path / "1.jpg", codigo_manual="1", datos_bd=datos) == "1_2454514245.jpg"

    @pytest.mark.parametrize(("patron", "archivo", "datos"), [
        ("{codigo}_{nombre}{ext}", "1.jpg", {"codigo": "1"}),
        ("{codigo}_{nombre}{ext}", "1_1.jpg", None),
        ("{codigo} - {nombre} - {categoria}{ext}", "1.jpg", {"codigo": "1"}),
    ], ids=["sin-nombre", "sin-propagar-stem", "sin-separadores"])
    def test_aplicar_omite_campos_ausentes_y_separadores(self, monkeypatch, tmp_path, patron, archivo, datos) -> None:
        patch_field_names(monkeypatch, "codigo", "nombre", "categoria")
        engine = RenamerEngine(patron)
        assert engine.aplicar(tmp_path / archivo, codigo_manual="1", datos_bd=datos) == "1.jpg"

    def test_ext_mantiene_extension_original(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo")

        engine = RenamerEngine("{codigo}{ext}", secuencia_inicial=1)

        jpg = tmp_path / "a.jpg"
        png = tmp_path / "b.png"
        jpg.write_text("dummy")
        png.write_text("dummy")

        assert engine.aplicar(jpg, codigo_manual="X") == "X.jpg"
        assert engine.aplicar(png, codigo_manual="Y") == "Y.png"

    def test_sanitiza_nombre(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo", "nombre")

        engine = RenamerEngine("{nombre}{ext}", secuencia_inicial=1)
        archivo = tmp_path / "a.jpg"
        archivo.write_text("dummy")

        resultado = engine.aplicar(archivo, codigo_manual="A", datos_bd={"codigo": "A", "nombre": "prod<1>"})

        assert resultado == "prod_1_.jpg"

    def test_preview_lote_restaura_secuencia_autoincremental(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo")
        engine = RenamerEngine("img_{seq}{ext}", secuencia_inicial=8)
        a = tmp_path / "a.jpg"
        b = tmp_path / "b.jpg"

        previews = engine.preview_lote([a, b], lookup_fn=lambda c: None)

        assert [item[1] for item in previews] == ["img_008.jpg", "img_009.jpg"]
        assert engine.secuencia == 8
        assert engine.aplicar(a) == "img_008.jpg"
        assert engine.aplicar(a) == "img_009.jpg"
        assert engine.aplicar(a) == "img_010.jpg"

    def test_patron_por_defecto_sin_campos_usa_secuencia(self, monkeypatch, tmp_path) -> None:
        monkeypatch.setattr(
            "backend.core.renamer.get_field_names",
            list,
        )

        engine = RenamerEngine(patron=None, secuencia_inicial=1)
        archivo = tmp_path / "a.jpg"
        archivo.write_text("dummy")

        assert engine.patron == "img_{seq}{ext}"
        assert engine.aplicar(archivo) == "img_001.jpg"

    def test_secuencia_por_fila_es_independiente_e_ignora_el_sufijo(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "nis", "sgio")
        engine = RenamerEngine("{sgio}_{seq}{ext}", sequence_mode="record")
        archivo = tmp_path / "foto.jpg"
        archivo.write_text("x")

        fila_a = {"nis": "4210502", "sgio": "69841274"}
        fila_b = {"nis": "4210544", "sgio": "69841278"}

        assert engine.aplicar(archivo, datos_bd=fila_a, file_seq="7", sequence_group="4210502") == "69841274_001.jpg"
        assert engine.aplicar(archivo, datos_bd=fila_b, file_seq="9", sequence_group="4210544") == "69841278_001.jpg"
        assert engine.aplicar(archivo, datos_bd=fila_a, file_seq="1", sequence_group="4210502") == "69841274_002.jpg"

    def test_preview_lote_record_sin_match_sanitiza_nombre(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo")
        engine = RenamerEngine("{codigo}{ext}", sequence_mode="record")
        archivo = tmp_path / "  spaced name  .jpg"
        archivo.write_text("x")

        preview = engine.preview_lote([archivo], lookup_fn=lambda _code: None)

        assert preview == [(str(archivo), "spaced name.jpg", False)]

    def test_preview_lote_mapeo_parcial_no_consume_contador_por_fila(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "nis", "sgio")
        engine = RenamerEngine("{sgio}_{seq}{ext}", sequence_mode="record")
        mapped = tmp_path / "mapped.jpg"
        con_datos = tmp_path / "a.jpg"
        sin_datos = tmp_path / "unmapped.jpg"
        for archivo in (mapped, con_datos, sin_datos):
            archivo.write_text("x")
        fila = {"nis": "4210502", "sgio": "69841274"}

        preview = engine.preview_lote(
            [mapped, con_datos, sin_datos],
            lookup_fn=lambda code: fila if code != "unmapped" else None,
            codigos_manuales={
                "mapped.jpg": "mapped",
                "a.jpg": "a",
                "unmapped.jpg": "unmapped",
            },
            file_mapping={"mapped.jpg": "custom_name"},
            sequence_groups={"a.jpg": "4210502"},
        )

        assert [item[1] for item in preview] == [
            "custom_name.jpg",
            "a.jpg",
            "unmapped.jpg",
        ]
        assert [item[2] for item in preview] == [True, False, False]
        assert engine.aplicar(con_datos, datos_bd=fila, sequence_group="4210502") == "69841274_001.jpg"

    def test_preview_lote_restaura_contador_por_fila(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "nis", "sgio")
        engine = RenamerEngine("{sgio}_{seq}{ext}", sequence_mode="record")
        a = tmp_path / "a.jpg"
        b = tmp_path / "b.jpg"
        a.write_text("x")
        b.write_text("x")
        fila = {"nis": "4210502", "sgio": "69841274"}

        preview = engine.preview_lote(
            [a, b],
            lookup_fn=lambda _code: fila,
            sequence_groups={"a.jpg": "4210502", "b.jpg": "4210502"},
        )

        assert [item[1] for item in preview] == ["69841274_001.jpg", "69841274_002.jpg"]
        assert engine.aplicar(a, datos_bd=fila, sequence_group="4210502") == "69841274_001.jpg"

    def test_aplicar_tokens_repetidos_y_solapados_no_reinterpreta_datos(self, monkeypatch, tmp_path) -> None:
        patch_field_names(monkeypatch, "codigo", "codigo_nombre", "nombre")
        engine = RenamerEngine("{codigo}_{codigo_nombre}_{codigo}_{nombre}{ext}")
        datos = {"codigo": "A", "codigo_nombre": "B", "nombre": "{seq}"}

        assert engine.aplicar(tmp_path / "f.jpg", datos_bd=datos) == "A_B_A_{seq}.jpg"
