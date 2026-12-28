from __future__ import annotations

import base64
from pathlib import Path

import pytest

from backend.core.excel_table import read_table
from backend.handlers import panel_aviso_corte as handler_module


def _panel_payload() -> dict[str, object]:
    return {
        "cuadrante": "C001",
        "fecha_corte": "2025-06-15",
        "motivo": "Mantenimiento",
        "imagenes": [
            {"filename": "img1.png", "caption": "IMAGEN N°1: Calle 1", "position": 1},
        ],
        "source_row_index": 0,
    }


def test_compute_match_rejects_over_max_excel_rows(monkeypatch) -> None:
    monkeypatch.setattr(handler_module, "MAX_EXCEL_ROWS", 2)
    with pytest.raises(ValueError, match="máximo de 2 filas"):
        handler_module.panel_aviso_corte_compute_match(
            {
                "rows": [{"ID": "1"}, {"ID": "2"}, {"ID": "3"}],
                "key_column": "ID",
                "strategy": "exact",
                "image_names": ["1.jpg"],
            },
        )


@pytest.mark.parametrize("with_images", [False, True], ids=["null", "disk-and-base64"])
def test_render_pdf_forwards_images_and_normalizes_nulls(monkeypatch, tmp_path, with_images) -> None:
    image_path = tmp_path / "img1.png"
    image_path.write_bytes(b"disk-image")
    fallback = base64.b64encode(b"fallback-image").decode("ascii")
    captured = {}

    def fake_render_pdf(*, panels, logos, images, image_paths, export_mode, template_id=None):
        captured.update(images=images, image_paths=image_paths, logos=logos)
        return b"%PDF", "panel.pdf"

    monkeypatch.setattr(handler_module, "render_pdf", fake_render_pdf)
    result = handler_module.panel_aviso_corte_render_pdf({
        "panels": [_panel_payload()],
        "logos": {} if with_images else None,
        "images": {"img1.png": fallback} if with_images else None,
        "image_paths": {"img1.png": str(image_path)} if with_images else None,
        "format": "pdf",
    })

    assert captured["images"] == ({"img1.png": fallback} if with_images else {})
    assert captured["image_paths"] == ({"img1.png": str(image_path)} if with_images else {})
    assert captured["logos"] == {"left": None, "right": None}
    assert result["format"] == "pdf"
    assert result["mime_type"] == "application/pdf"
    assert base64.b64decode(result["content_base64"]) == b"%PDF"


@pytest.mark.parametrize(("raw_format", "fmt", "destination", "mode", "expected_mode"), [
    ("pdf", "pdf", "memory", "include_empty", "include_empty"),
    ("docx", "docx", "memory", "include_empty", "include_empty"),
    ("other", "pdf", "memory", None, "skip_empty"),
    ("PDF", "pdf", "path", "skip_empty", "skip_empty"),
    ("DOCX", "docx", "path", "desconocido", "skip_empty"),
    ("pdf", "pdf", "token", None, "skip_empty"),
    ("docx", "docx", "token", None, "skip_empty"),
])
def test_render_forwards_options_and_preserves_response(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, raw_format: str, fmt: str, destination: str,
    mode: str | None, expected_mode: str,
) -> None:
    content = b"PK\x03\x04docx-content" if fmt == "docx" else b"%PDF-1.4content"
    filename = f"panel.{fmt}"
    captured = []

    def fake_render(*, panels, logos, images, image_paths, export_mode, template_id):
        captured.append((export_mode, template_id))
        return content, filename

    monkeypatch.setattr(handler_module, f"render_{fmt}", fake_render)
    output = tmp_path / f"salida.{fmt}"
    params = {"panels": [_panel_payload()], "format": raw_format}
    if destination != "token":
        params.update(export_mode=mode, template_id="aviso-corte-ad")
    if destination == "path":
        params["output_path"] = str(output)
    elif destination == "token":
        params.update(output_path="antares-write_token", _resolved_output_path=str(output))
    response = handler_module.panel_aviso_corte_render_pdf(params)
    assert captured == [(expected_mode, None if destination == "token" else "aviso-corte-ad")]
    save_to_disk = destination != "memory"
    expected = {
        "content_base64": "" if save_to_disk else base64.b64encode(content).decode("ascii"),
        **({"saved_path": str(output)} if save_to_disk else {}),
        "filename": output.name if save_to_disk else filename,
        "format": fmt,
        "mime_type": "application/pdf" if fmt == "pdf" else
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }
    assert response == expected
    assert list(response) == list(expected)
    if save_to_disk:
        assert output.read_bytes() == content


@pytest.mark.parametrize("invalid_path", ["", "   "])
def test_template_rejects_empty_path(invalid_path: str) -> None:
    with pytest.raises(ValueError, match=r"path|Invalid path"):
        handler_module.panel_aviso_corte_template({"path": invalid_path})


def test_template_writes_excel_and_requires_explicit_overwrite(tmp_path) -> None:
    output_file = tmp_path / "plantilla"

    result = handler_module.panel_aviso_corte_template({"path": str(output_file)})

    saved = tmp_path / "plantilla.xlsx"
    assert result["path"] == str(saved)
    assert saved.is_file()

    table = read_table(saved)
    assert table.columns == [
        "ID",
        "DIRECCION",
        "FECHA DE CORTE",
        "CUADRANTE AFECTADO",
        "MOTIVO",
    ]
    assert len(table) == 4

    original = b"archivo existente"
    saved.write_bytes(original)

    with pytest.raises(FileExistsError, match="ya existe"):
        handler_module.panel_aviso_corte_template({"path": str(saved)})

    assert saved.read_bytes() == original

    result = handler_module.panel_aviso_corte_template({"path": str(saved), "overwrite": True})

    assert result["path"] == str(saved)
    assert saved.read_bytes() != original
    assert read_table(saved).columns == table.columns
