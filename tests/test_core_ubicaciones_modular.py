from __future__ import annotations

import os
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image
from pypdf import PdfWriter

import backend.handlers.ubicaciones as hub
from backend.core.ubicaciones import cache as u_cache
from backend.core.ubicaciones import client as u_client
from backend.core.ubicaciones import composer as u_composer
from backend.core.ubicaciones import consolidator as u_consolidator
from backend.core.ubicaciones.cache import (
    _clear_ubicaciones_caches,
    _get_cached_map_screenshot,
)
from backend.core.ubicaciones.client import (
    _redact_url_for_log,
    fetch_static_map,
)
from backend.core.ubicaciones.composer import (
    _compose_ubicacion_image,
    _dimensions_for,
    _unique_pdf_filename,
)
from backend.core.ubicaciones.consolidator import (
    _MAX_CONSOLIDATED_PAGE_BYTES,
    _write_consolidated_pdf,
    append_page_to_writer,
    close_consolidated_writer,
    create_consolidated_writer,
)


def _create_dummy_pdf(path: str) -> None:
    img = Image.new("RGB", (100, 100), (200, 50, 50))
    img.save(path, "PDF")
    img.close()


def test_client_redact_url() -> None:
    url = "https://example.com/map?key=secret123&token=tok456&access_token=acc789&apikey=api000&foo=bar"
    redacted = _redact_url_for_log(url)
    assert "secret123" not in redacted
    assert "tok456" not in redacted
    assert "acc789" not in redacted
    assert "api000" not in redacted
    assert "foo=bar" in redacted


def test_composer_unique_pdf_filename() -> None:
    used: dict[str, int] = {}
    f1 = _unique_pdf_filename("COD/01", used)
    f2 = _unique_pdf_filename("COD/01", used)
    f3 = _unique_pdf_filename("COD/01", used)
    assert f1 == "COD_01.pdf"
    assert f2 == "COD_01_2.pdf"
    assert f3 == "COD_01_3.pdf"


def test_composer_pdf_replaces_file_only_after_success(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    output = tmp_path / "report.pdf"
    output.write_bytes(b"previous PDF")
    monkeypatch.setattr(u_composer, "render_imagen_ubicacion", lambda *args, **kwargs: Image.new("RGB", (4, 4)))
    with monkeypatch.context() as scoped:
        def interrupted(_image: Image.Image, target: Path, *args: object, **kwargs: object) -> None:
            Path(target).write_bytes(b"partial PDF")
            raise OSError("interrupted")

        scoped.setattr(Image.Image, "save", interrupted)
        with pytest.raises(OSError, match="interrupted"):
            u_composer.generar_imagen_ubicacion({}, str(output), "vertical")

    assert output.read_bytes() == b"previous PDF"
    assert list(tmp_path.iterdir()) == [output]
    u_composer.generar_imagen_ubicacion({}, str(output), "vertical")
    assert output.read_bytes().startswith(b"%PDF")


def test_cache_clear_empties_all() -> None:
    _clear_ubicaciones_caches()
    assert len(u_cache._map_screenshot_store) == 0
    assert len(u_cache._font_cache) == 0
    assert len(u_cache._footer_cache) == 0
    assert len(u_cache._excel_cache) == 0
    assert len(u_cache._preview_composed_cache) == 0


def test_consolidator_append_page_size_exceeded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    p = str(tmp_path / "page.pdf")
    _create_dummy_pdf(p)
    writer = PdfWriter()
    monkeypatch.setattr(u_consolidator, "_MAX_CONSOLIDATED_PAGE_BYTES", 1)
    with pytest.raises(OSError, match="excede el límite"):
        append_page_to_writer(writer, p)


def test_consolidator_writer_lifecycle(tmp_path: Path) -> None:
    writer = create_consolidated_writer()
    assert writer is not None
    p1 = str(tmp_path / "p1.pdf")
    _create_dummy_pdf(p1)
    append_page_to_writer(writer, p1)
    out_dir = str(tmp_path / "out")
    os.makedirs(out_dir, exist_ok=True)
    out_path = u_consolidator._save_consolidated_writer(writer, out_dir)
    assert os.path.isfile(out_path)
    close_consolidated_writer(writer)


def test_generar_ubicaciones_closes_writer_when_all_pages_fail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class TrackingWriter:
        def __init__(self) -> None:
            self.closed = False

        def close(self) -> None:
            self.closed = True

    writer = TrackingWriter()
    monkeypatch.setattr(hub, "create_consolidated_writer", lambda: writer)

    def fail_render(*args: object, **kwargs: object) -> None:
        raise RuntimeError("render failure")

    monkeypatch.setattr(hub, "generar_imagen_ubicacion", fail_render)
    result = hub.handle_generar_ubicaciones(
        {
            "manualData": {"cod_componente": "TEST-001", "lat": -12.0, "lon": -77.0},
            "outputDir": str(tmp_path),
            "consolidado": True,
        }
    )

    assert result["generados"] == 0
    assert result["fallidos"] == 1
    assert writer.closed


def test_consolidator_unsupported_writer_raises(tmp_path: Path) -> None:
    p = str(tmp_path / "page.pdf")
    _create_dummy_pdf(p)
    with pytest.raises(TypeError, match="Tipo de escritor de PDF no soportado"):
        append_page_to_writer("not-a-writer", p)


def test_write_consolidated_pdf_custom_stem(tmp_path: Path) -> None:
    tmp_file = str(tmp_path / "temp.pdf")
    base_file = str(tmp_path / "mi_reporte.pdf")
    _create_dummy_pdf(tmp_file)

    saved = _write_consolidated_pdf(tmp_file, base_file)
    assert saved == base_file
    assert os.path.isfile(base_file)
    assert not os.path.exists(tmp_file)


def test_write_consolidated_pdf_locked_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tmp_file = str(tmp_path / "temp.pdf")
    base_file = str(tmp_path / "mi_reporte.pdf")
    _create_dummy_pdf(tmp_file)

    attempts: list[str] = []
    real_replace = os.replace

    def mock_replace(src: str, dst: str) -> None:
        attempts.append(dst)
        if len(attempts) < 3:
            raise PermissionError(13, "Permission denied", dst)
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", mock_replace)
    saved = _write_consolidated_pdf(tmp_file, base_file)
    assert saved == str(tmp_path / "ubicaciones_consolidado_3.pdf")
    assert os.path.isfile(saved)


def test_write_consolidated_pdf_all_locked_raises(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tmp_file = str(tmp_path / "temp.pdf")
    base_file = str(tmp_path / "doc.pdf")
    _create_dummy_pdf(tmp_file)

    def always_denied(src: str, dst: str) -> None:
        raise PermissionError(13, "Permission denied", dst)

    monkeypatch.setattr(os, "replace", always_denied)
    with pytest.raises(PermissionError, match="Cierra el archivo"):
        _write_consolidated_pdf(tmp_file, base_file)
    assert not os.path.exists(tmp_file)


def test_module_exports_consistency() -> None:
    assert _MAX_CONSOLIDATED_PAGE_BYTES == 64 * 1024 * 1024
    assert hub.HANDLERS["generar_ubicaciones"] is hub.handle_generar_ubicaciones
    assert hub.HANDLERS["preview_ubicacion"] is hub.handle_preview_ubicacion


def test_compose_and_screenshot(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(u_client, "_http_get", lambda *a, **k: None)
    with pytest.raises(RuntimeError, match="descargar"):
        fetch_static_map(-12.0, -77.0, 100, 100)
    tile = BytesIO()
    Image.new("RGB", (256, 256), (60, 120, 160)).save(tile, format="PNG")
    monkeypatch.setattr(u_client, "_http_get", lambda *a, **k: tile.getvalue())
    screenshot = fetch_static_map(-12.0, -77.0, 100, 100)
    img = _compose_ubicacion_image(
        {"cod_componente": "TEST", "direccion": "D", "localidad": "L", "distrito": "DI"},
        "vertical",
        screenshot,
        preview=True,
    )
    dim = _dimensions_for("vertical", preview=True)
    assert img.size == (dim[0], dim[1])
    shot = _get_cached_map_screenshot(-12.0, -77.0, "vertical", preview=True)
    assert shot is not None


def test_generar_ubicaciones_empty_coords_raises_clean_value_error(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="No hay filas con coordenadas validas"):
        hub.handle_generar_ubicaciones({
            "outputDir": str(tmp_path),
            "manualData": {"cod_componente": "COD1", "lat": "invalid", "lon": "invalid"},
        })
