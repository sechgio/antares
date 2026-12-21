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


@pytest.mark.parametrize(("fmt", "mode", "expected"), [
    ("pdf", "include_empty", "include_empty"),
    ("docx", "include_empty", "include_empty"),
    ("pdf", "skip_empty", "skip_empty"),
    ("docx", "desconocido", "skip_empty"),
    ("pdf", None, "skip_empty"),
])
def test_render_forwards_export_options(monkeypatch, fmt, mode, expected) -> None:
    captured = []

    def fake_render(*, panels, logos, images, image_paths, export_mode, template_id):
        captured.append((export_mode, template_id))
        return b"content", f"panel.{fmt}"

    monkeypatch.setattr(handler_module, f"render_{fmt}", fake_render)
    handler_module.panel_aviso_corte_render_pdf({
        "panels": [_panel_payload()],
        "format": fmt,
        "export_mode": mode,
        "template_id": "aviso-corte-ad",
    })

    assert captured == [(expected, "aviso-corte-ad")]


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


def test_render_pdf_prefers_disk_backed_images(
    monkeypatch,
    tmp_path,
) -> None:
    image_path = tmp_path / "img1.png"
    image_path.write_bytes(b"disk-image")
    fallback_b64 = base64.b64encode(b"fallback-image").decode("ascii")
    captured: dict[str, object] = {}

    def fake_render_pdf(*, panels, logos, images, image_paths, export_mode, template_id=None):
        captured["images"] = images
        captured["image_paths"] = image_paths
        return b"%PDF", "panel.pdf"

    monkeypatch.setattr(handler_module, "render_pdf", fake_render_pdf)

    handler_module.panel_aviso_corte_render_pdf(
        {
            "panels": [_panel_payload()],
            "logos": {},
            "images": {"img1.png": fallback_b64},
            "image_paths": {"img1.png": str(image_path)},
            "format": "pdf",
        },
    )

    assert captured["images"] == {"img1.png": fallback_b64}
    assert captured["image_paths"] == {"img1.png": str(image_path)}


def test_render_pdf_handles_null_images_and_logos(monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_render_pdf(*, panels, logos, images, image_paths, export_mode, template_id=None):
        captured["images"] = images
        captured["image_paths"] = image_paths
        captured["logos"] = logos
        return b"%PDF", "panel.pdf"

    monkeypatch.setattr(handler_module, "render_pdf", fake_render_pdf)

    result = handler_module.panel_aviso_corte_render_pdf(
        {
            "panels": [_panel_payload()],
            "logos": None,
            "images": None,
            "image_paths": None,
            "format": "pdf",
        },
    )

    assert captured["images"] == {}
    assert captured["image_paths"] == {}
    assert captured["logos"] == {"left": None, "right": None}
    assert result["format"] == "pdf"
    assert result["mime_type"] == "application/pdf"
    assert base64.b64decode(result["content_base64"]) == b"%PDF"


@pytest.mark.parametrize(("raw_format", "fmt", "destination"), [
    ("pdf", "pdf", "memory"),
    ("docx", "docx", "memory"),
    ("other", "pdf", "memory"),
    ("PDF", "pdf", "path"),
    ("DOCX", "docx", "path"),
    ("pdf", "pdf", "token"),
    ("docx", "docx", "token"),
])
def test_render_preserves_export_response(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, raw_format: str, fmt: str, destination: str,
) -> None:
    content = b"PK\x03\x04docx-content" if fmt == "docx" else b"%PDF-1.4content"
    filename = f"panel.{fmt}"
    monkeypatch.setattr(handler_module, f"render_{fmt}", lambda **kwargs: (content, filename))
    output = tmp_path / f"salida.{fmt}"
    params = {"panels": [_panel_payload()], "format": raw_format}
    if destination == "path":
        params["output_path"] = str(output)
    elif destination == "token":
        params.update(output_path="antares-write_token", _resolved_output_path=str(output))
    response = handler_module.panel_aviso_corte_render_pdf(params)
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


def test_template_writes_excel_with_expected_columns(tmp_path) -> None:
    output_file = tmp_path / "plantilla"

    result = handler_module.panel_aviso_corte_template({"path": str(output_file)})

    saved = tmp_path / "plantilla.xlsx"
    assert result["path"] == str(saved)
    assert saved.is_file()
    assert saved.stat().st_size > 0

    table = read_table(saved)
    assert table.columns == [
        "ID",
        "DIRECCION",
        "FECHA DE CORTE",
        "CUADRANTE AFECTADO",
        "MOTIVO",
    ]
    assert len(table) == 4


def test_template_rejects_existing_destination_without_overwrite(tmp_path) -> None:
    saved = tmp_path / "plantilla.xlsx"
    original = b"archivo existente"
    saved.write_bytes(original)

    with pytest.raises(FileExistsError, match="ya existe"):
        handler_module.panel_aviso_corte_template({"path": str(saved)})

    assert saved.read_bytes() == original


def test_template_overwrites_existing_destination_explicitly(tmp_path) -> None:
    saved = tmp_path / "plantilla.xlsx"
    saved.write_bytes(b"archivo existente")

    result = handler_module.panel_aviso_corte_template({"path": str(saved), "overwrite": True})

    assert result["path"] == str(saved)
    assert saved.read_bytes() != b"archivo existente"
    assert saved.stat().st_size > 0
