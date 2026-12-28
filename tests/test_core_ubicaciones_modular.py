from __future__ import annotations

import os
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image, ImageFont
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
from backend.core.ubicaciones.client import fetch_static_map
from backend.core.ubicaciones.composer import (
    _compose_ubicacion_image,
    _dimensions_for,
)
from backend.core.ubicaciones.consolidator import (
    _MAX_CONSOLIDATED_PAGE_BYTES,
    _write_consolidated_pdf,
    append_page_to_writer,
)


def _create_dummy_pdf(path: str) -> None:
    img = Image.new("RGB", (100, 100), (200, 50, 50))
    img.save(path, "PDF")
    img.close()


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


def test_cache_clear_empties_all(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(u_cache._map_screenshot_store, ("map",), b"map")
    monkeypatch.setitem(u_cache._font_cache, ("test", 10), ImageFont.load_default())
    monkeypatch.setitem(u_cache._footer_cache, (1, 2, 3), None)
    monkeypatch.setitem(u_cache._excel_cache, "book.xlsx", ((1, 2, 3), None, (), 1))
    monkeypatch.setitem(u_cache._preview_composed_cache, ("preview",), {"image": "preview"})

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
