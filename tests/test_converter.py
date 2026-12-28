import os
from pathlib import Path

import pytest
from PIL import Image

from backend.core.converter import (
    _build_save_kwargs,
    convertir_imagen,
    copiar_archivo,
)
from backend.core.format_registry import get_registry


@pytest.fixture
def imagen_rgb(tmp_path):
    ruta = tmp_path / "origen_rgb.png"
    img = Image.new("RGB", (100, 100), color=(255, 0, 0))
    img.save(ruta)
    return ruta


@pytest.fixture
def imagen_rgba(tmp_path):
    ruta = tmp_path / "origen_rgba.png"
    img = Image.new("RGBA", (100, 100), color=(0, 255, 0, 128))
    img.save(ruta)
    return ruta


class TestBuildSaveKwargs:
    def test_quality_and_jpeg_optimization(self) -> None:
        img = Image.new("RGB", (10, 10))
        assert _build_save_kwargs("JPEG", 95, False, img) == {"quality": 95}
        assert _build_save_kwargs("JPEG", 95, False, img, optimize=True) == {"quality": 95, "optimize": True}
        assert _build_save_kwargs("WEBP", 95, False, img) == {"quality": 95}


class TestObtenerFormatos:
    def test_retorna_lista_no_vacia(self) -> None:
        formatos = get_registry().list_formats()
        assert isinstance(formatos, list)
        assert "JPEG" in formatos
        assert "PNG" in formatos


class TestConvertirImagen:
    def test_convierte_rgba_a_jpeg_con_fondo_blanco(self, imagen_rgba, tmp_path) -> None:
        salida = tmp_path / "salida.jpg"
        convertir_imagen(imagen_rgba, salida, "JPEG")
        with Image.open(salida) as img:
            assert img.mode == "RGB"
            assert img.getpixel((50, 50)) == pytest.approx((127, 255, 127), abs=2)

    def test_redimensiona(self, imagen_rgb, tmp_path) -> None:
        salida = tmp_path / "salida.jpg"
        convertir_imagen(imagen_rgb, salida, "JPEG", resize=(50, 50))
        with Image.open(salida) as img:
            assert img.size == (50, 50)

    def test_mantiene_exif(self, tmp_path) -> None:
        origen = tmp_path / "con_exif.jpg"
        img = Image.new("RGB", (10, 10))
        exif_bytes = b"Exif\x00\x00II\x2a\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00"
        img.save(origen, exif=exif_bytes)

        salida = tmp_path / "salida_exif.jpg"
        convertir_imagen(origen, salida, "JPEG", keep_exif=True)
        with Image.open(salida) as img:
            assert "exif" in img.info

    def test_aplica_exif_transpose_when_oriented(self, tmp_path, monkeypatch) -> None:
        from PIL import ImageOps

        from backend.core import converter

        origen = tmp_path / "oriented.jpg"
        img = Image.new("RGB", (20, 10), color=(255, 0, 0))
        exif = img.getexif()
        exif[0x0112] = 6
        img.save(origen, "JPEG", exif=exif)
        salida = tmp_path / "out.jpg"

        calls: list[bool] = []
        original = ImageOps.exif_transpose

        def spy(source: Image.Image) -> Image.Image | None:
            calls.append(True)
            return original(source)

        monkeypatch.setattr(converter.ImageOps, "exif_transpose", spy)
        save_calls = _spy_on_save(monkeypatch)
        convertir_imagen(origen, salida, "JPEG")
        assert calls, "exif_transpose must run when Orientation requires transpose"
        assert save_calls, "oriented source must re-encode (bake pixels)"
        with Image.open(salida) as out:
            assert out.size == (10, 20)

    def test_calidad_limitada_rango(self, imagen_rgb, tmp_path, monkeypatch) -> None:
        salida = tmp_path / "salida.jpg"
        calls = _spy_on_save(monkeypatch)
        convertir_imagen(imagen_rgb, salida, "JPEG", calidad=150)
        assert salida.exists()
        assert calls[0]["quality"] == 100

    def test_archivo_no_existe(self, tmp_path) -> None:
        with pytest.raises(FileNotFoundError):
            convertir_imagen(tmp_path / "no_existe.jpg", tmp_path / "out.jpg", "JPEG")

    def test_formato_no_soportado(self, imagen_rgb, tmp_path) -> None:
        with pytest.raises(ValueError, match="Formato no soportado"):
            convertir_imagen(imagen_rgb, tmp_path / "out.xyz", "XYZ")

    def test_usa_encoder_registrado_por_plugin(self, imagen_rgb, tmp_path, monkeypatch) -> None:
        from backend.core import converter
        from backend.core.format_registry import FormatRegistry

        registry = FormatRegistry()

        def encoder(img, destino, formato, save_kwargs) -> None:
            Path(destino).write_text(
                f"{formato}:{img.mode}:{img.size[0]}x{img.size[1]}:{save_kwargs['quality']}",
                encoding="utf-8",
            )

        registry.add_format("TXTIMG", ".txt", ("RGB",), encoder=encoder)
        monkeypatch.setattr(converter, "_registry", registry)
        monkeypatch.setattr(converter, "FORMATOS_SOPORTADOS", registry)

        salida = tmp_path / "salida.txt"
        resultado = convertir_imagen(imagen_rgb, salida, "TXTIMG", calidad=77)

        assert resultado == salida
        assert salida.read_text(encoding="utf-8") == "TXTIMG:RGB:100x100:77"

    def test_escribe_via_tmp_y_replace(self, imagen_rgb, tmp_path, monkeypatch) -> None:
        import backend.core.converter as conv

        replace_calls: list[tuple[str, str]] = []
        real_replace = os.replace

        def tracking_replace(src, dst):
            replace_calls.append((str(src), str(dst)))
            return real_replace(src, dst)

        monkeypatch.setattr(conv.os, "replace", tracking_replace)

        salida = tmp_path / "atomic.jpg"
        resultado = convertir_imagen(imagen_rgb, salida, "JPEG", calidad=90)
        assert resultado == salida
        assert salida.exists()
        with Image.open(salida) as img:
            assert img.format == "JPEG"
        assert not list(tmp_path.glob("*.antares-tmp"))
        assert len(replace_calls) == 1
        src, dst = replace_calls[0]
        src_path = Path(src)
        assert src_path.parent == tmp_path
        assert src_path.name.endswith(".antares-tmp")
        assert src_path.name != salida.name
        assert Path(dst) == salida

    def test_animated_gif_converts_only_first_frame(self, tmp_path) -> None:
        f0 = Image.new("RGB", (8, 8), (255, 0, 0))
        f1 = Image.new("RGB", (8, 8), (0, 255, 0))
        f2 = Image.new("RGB", (8, 8), (0, 0, 255))
        gif_path = tmp_path / "anim.gif"
        f0.save(
            gif_path,
            save_all=True,
            append_images=[f1, f2],
            duration=50,
            loop=0,
            format="GIF",
        )
        with Image.open(gif_path) as src:
            assert getattr(src, "n_frames", 1) >= 2

        out = tmp_path / "out.png"
        convertir_imagen(gif_path, out, "PNG")
        with Image.open(out) as img:
            assert getattr(img, "n_frames", 1) == 1
            px = img.convert("RGB").getpixel((0, 0))
            assert px[0] > 200 and px[1] < 80 and px[2] < 80


def _spy_on_save(monkeypatch) -> list:
    save_calls: list = []
    real_save = Image.Image.save

    def spy_save(self, *args, **kwargs):
        save_calls.append(kwargs)
        return real_save(self, *args, **kwargs)

    monkeypatch.setattr(Image.Image, "save", spy_save)
    return save_calls


class TestFastCopy:

    def _make_jpeg(self, tmp_path, name="src.jpg", quality=95):
        ruta = tmp_path / name
        img = Image.new("RGB", (64, 48), color=(10, 200, 30))
        img.save(ruta, "JPEG", quality=quality)
        return ruta

    @pytest.mark.parametrize("formato", ["JPEG", "JPG"])
    def test_copia_jpeg_sin_rotar_ni_recodificar(self, tmp_path, monkeypatch, formato) -> None:
        from PIL import ImageOps

        origen = self._make_jpeg(tmp_path)
        salida = tmp_path / "out.jpg"

        def unexpected_transpose(*args, **kwargs):
            pytest.fail("Una imagen sin orientación EXIF no requiere transposición")

        monkeypatch.setattr(ImageOps, "exif_transpose", unexpected_transpose)
        save_calls = _spy_on_save(monkeypatch)
        convertir_imagen(origen, salida, formato, calidad=95)
        assert not save_calls
        assert salida.read_bytes() == origen.read_bytes()

    @pytest.mark.parametrize(("options", "size"), [
        ({"calidad": 80}, (64, 48)),
        ({"calidad": 95, "resize": (32, 24)}, (32, 24)),
        ({"calidad": 95, "optimize": True}, (64, 48)),
    ], ids=["quality", "resize", "optimize"])
    def test_jpeg_options_require_reencoding(self, tmp_path, monkeypatch, options, size) -> None:
        origen = self._make_jpeg(tmp_path)
        salida = tmp_path / "out.jpg"
        save_calls = _spy_on_save(monkeypatch)
        convertir_imagen(origen, salida, "JPEG", **options)
        assert save_calls
        assert salida.read_bytes() != origen.read_bytes()
        with Image.open(salida) as out:
            assert out.size == size

    def test_keep_exif_controls_lossless_copy(self, tmp_path, monkeypatch) -> None:
        origen = tmp_path / "con_exif.jpg"
        img = Image.new("RGB", (10, 10))
        exif = img.getexif()
        exif[0x010F] = "TestMake"
        img.save(origen, "JPEG", exif=exif)
        with Image.open(origen) as src:
            assert src.getexif()[0x010F] == "TestMake"

        save_calls = _spy_on_save(monkeypatch)
        kept = tmp_path / "kept.jpg"
        convertir_imagen(origen, kept, "JPEG", calidad=95, keep_exif=True)
        assert not save_calls
        assert kept.read_bytes() == origen.read_bytes()
        with Image.open(kept) as out:
            assert out.getexif()[0x010F] == "TestMake"

        stripped = tmp_path / "stripped.jpg"
        convertir_imagen(origen, stripped, "JPEG", calidad=95, keep_exif=False)
        assert save_calls
        with Image.open(stripped) as out:
            assert "exif" not in out.info

    def test_png_copy_requires_matching_format(self, imagen_rgb, tmp_path, monkeypatch) -> None:
        save_calls = _spy_on_save(monkeypatch)
        png = tmp_path / "out.png"
        convertir_imagen(imagen_rgb, png, "PNG", calidad=95)
        assert not save_calls
        assert png.read_bytes() == imagen_rgb.read_bytes()

        convertir_imagen(imagen_rgb, tmp_path / "out.jpg", "JPEG", calidad=95)
        assert save_calls


@pytest.mark.parametrize(("operation", "name", "args"), [
    (convertir_imagen, "out.jpg", ("JPEG",)),
    (copiar_archivo, "copied.png", ()),
])
def test_ensure_dir_false_skips_mkdir(imagen_rgb, tmp_path, monkeypatch, operation, name, args) -> None:
    destino = tmp_path / "existing" / name
    destino.parent.mkdir()
    mkdir_calls: list[Path] = []
    real_mkdir = Path.mkdir

    def tracking_mkdir(self, *args, **kwargs):
        mkdir_calls.append(self)
        return real_mkdir(self, *args, **kwargs)

    monkeypatch.setattr(Path, "mkdir", tracking_mkdir)
    assert operation(imagen_rgb, destino, *args, ensure_dir=False) == destino
    assert destino.is_file()
    assert destino.parent not in mkdir_calls
