import pytest

from backend.utils.validators import (
    is_path_like_key,
    is_safe_user_path,
    obtener_codigo_desde_nombre,
    parse_filename_parts,
    sanitizar_nombre,
)


class TestSanitizarNombre:
    @pytest.mark.parametrize(("nombre", "esperado"), [
        (r"a<b>c:d|e*f?g/h\i\j", "a_b_c_d_e_f_g_h_i_j"),
        ("nombre   con   espacios", "nombre con espacios"),
        ("  archivo  ", "archivo"),
        ("", ""),
        ("nombre_valido-123", "nombre_valido-123"),
    ])
    def test_sanitiza_nombre(self, nombre, esperado) -> None:
        assert sanitizar_nombre(nombre) == esperado

    def test_nombres_reservados_windows(self) -> None:
        assert sanitizar_nombre("CON") == "_CON"
        assert sanitizar_nombre("con.txt") == "_con.txt"
        assert sanitizar_nombre("aux.png") == "_aux.png"
        assert sanitizar_nombre("NUL.json") == "_NUL.json"
        assert sanitizar_nombre("prn.pdf") == "_prn.pdf"
        assert sanitizar_nombre("com1.dat") == "_com1.dat"
        assert sanitizar_nombre("lpt9.log") == "_lpt9.log"
        assert sanitizar_nombre("control.txt") == "control.txt"
        assert sanitizar_nombre("auxiliar.png") == "auxiliar.png"


@pytest.mark.parametrize(("ruta", "codigo"), [
    ("123.jpg", "123"),
    ("IMG.001.jpg", "IMG.001"),
    ("C:/carpeta/archivo_01.png", "archivo_01"),
])
def test_obtener_codigo_desde_nombre(ruta, codigo) -> None:
    assert obtener_codigo_desde_nombre(ruta) == codigo


class TestParseFilenameParts:
    @pytest.mark.parametrize(("nombre", "base", "secuencia"), [
        ("69466481-1.jpg", "69466481", "1"),
        ("69466481_2.jpg", "69466481", "2"),
        ("4210502 (3).jpeg", "4210502", "3"),
    ])
    def test_extrae_base_y_secuencia(self, nombre, base, secuencia) -> None:
        assert parse_filename_parts(nombre) == (base, secuencia)

    def test_no_trata_anio_como_secuencia(self) -> None:
        assert parse_filename_parts("photo_2024.jpg") == ("photo_2024", "1")
        assert parse_filename_parts("vacation-2019.png") == ("vacation-2019", "1")


class TestSafeUserPath:
    def test_rechaza_traversal_y_bytes_nulos(self) -> None:
        assert not is_safe_user_path("../secret.txt")
        assert not is_safe_user_path("..\\secret.txt")
        assert not is_safe_user_path("folder/..")
        assert not is_safe_user_path("folder\\..")
        assert not is_safe_user_path("..")
        assert not is_safe_user_path(".")
        assert not is_safe_user_path("safe\x00name")

    def test_rechaza_traversal_codificado(self) -> None:
        assert not is_safe_user_path("%2e%2e/secret.txt")
        assert not is_safe_user_path("%252e%252e/secret.txt")

    def test_acepta_rutas_normales(self) -> None:
        assert is_safe_user_path("C:/Users/demo/file.pdf")
        assert is_safe_user_path("folder/subfolder/file.pdf")


@pytest.mark.parametrize(("keys", "expected"), [
    (("path", "output_path", "input_dir", "image_paths"), True),
    (("excelPath", "outputDir", "filePath", "inputDir"), True),
    (("output_pathFile", "output_path_File", "_pathFile"), True),
    (("rowIndex", "formato", "locale", "max_remaining"), False),
], ids=["snake_case", "camelCase", "mixed", "unrelated"])
def test_is_path_like_key(keys, expected) -> None:
    for key in keys:
        assert is_path_like_key(key) is expected, key
