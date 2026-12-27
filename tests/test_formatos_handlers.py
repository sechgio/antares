import base64
from io import BytesIO

import pytest
from PIL import Image
from pypdf import PdfWriter

from backend.handlers.formatos import (
    formatos_generate,
    formatos_get_template,
    formatos_render_template_page,
    formatos_upload,
)


def test_formatos_upload_rejects_non_pdf_content() -> None:
    with pytest.raises(ValueError, match="no es un PDF válido"):
        formatos_upload(
            {
                "nombre": "malicioso",
                "filename": "malicioso.pdf",
                "content_b64": base64.b64encode(b"not-a-pdf").decode("ascii"),
            }
        )


def test_formatos_upload_rejects_filename_with_path_traversal() -> None:
    with pytest.raises(ValueError):
        formatos_upload(
            {
                "nombre": "malicioso",
                "filename": "../../malware.pdf",
                "content_b64": base64.b64encode(b"%PDF-evil").decode("ascii"),
            }
        )


def test_formatos_generate_writes_to_output_path_without_base64(monkeypatch, tmp_path) -> None:
    def fake_generate_pdf(format_id: str, desde: int, hasta: int) -> tuple[bytes, str]:
        assert format_id == "template-d"
        assert (desde, hasta) == (1, 500)
        return b"%PDF-large", "formato_d_0000001-0000500.pdf"

    monkeypatch.setattr("backend.core.formatos.generate_pdf", fake_generate_pdf)
    output_path = tmp_path / "salida.pdf"

    result = formatos_generate(
        {
            "format_id": "template-d",
            "desde": 1,
            "hasta": 500,
            "output_path": str(output_path),
        }
    )

    assert result == {"filename": "salida.pdf", "saved_path": str(output_path.resolve())}
    assert output_path.read_bytes() == b"%PDF-large"
    assert "pdf_base64" not in result


def test_formatos_generate_large_persists_to_disk(monkeypatch) -> None:
    def fake_generate_pdf(format_id: str, desde: int, hasta: int) -> tuple[bytes, str]:
        return b"%PDF-huge-bytes", "formato_huge.pdf"

    monkeypatch.setattr("backend.core.formatos.generate_pdf", fake_generate_pdf)
    monkeypatch.setattr("backend.handlers.formatos._MAX_INLINE_PDF_BYTES", 10)

    result = formatos_generate(
        {
            "format_id": "template-d",
            "desde": 1,
            "hasta": 10,
        }
    )

    assert "saved_path" in result
    assert "pdf_base64" not in result
    assert result["filename"] == "formato_huge.pdf"
    from pathlib import Path
    out_file = Path(result["saved_path"])
    assert out_file.exists()
    assert out_file.read_bytes() == b"%PDF-huge-bytes"


def test_formatos_generate_large_sanitizes_hostile_filenames(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr("backend.utils.paths.user_data_path", lambda rel: tmp_path / rel)
    hostile = iter(
        [
            "..\\..\\Windows\\Temp\\travesia.pdf",
            "C:\\Windows\\System32\\absoluta.pdf",
        ]
    )

    def fake_generate_pdf(format_id: str, desde: int, hasta: int) -> tuple[bytes, str]:
        return b"%PDF-huge-bytes", next(hostile)

    monkeypatch.setattr("backend.core.formatos.generate_pdf", fake_generate_pdf)
    monkeypatch.setattr("backend.handlers.formatos._MAX_INLINE_PDF_BYTES", 10)

    from pathlib import Path

    from backend.utils.paths import user_data_path

    out_dir = user_data_path("formatos/out")
    written: list[Path] = []
    try:
        for _ in range(2):
            result = formatos_generate({"format_id": "template-d", "desde": 1, "hasta": 10})
            saved = Path(result["saved_path"])
            written.append(saved)
            assert saved.resolve().is_relative_to(out_dir.resolve()), saved
            assert ".." not in saved.name and "\\" not in saved.name and "/" not in saved.name
            assert saved.name.lower().endswith(".pdf")
            assert saved.read_bytes() == b"%PDF-huge-bytes"
    finally:
        import contextlib

        for p in written:
            with contextlib.suppress(OSError):
                p.unlink()


def test_formatos_download_and_preview_use_the_same_template(monkeypatch, tmp_path) -> None:
    template = tmp_path / "template.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=595, height=842)
    writer.write(template)

    def get_format(fmt_id: str) -> dict[str, str]:
        assert fmt_id == "template-d"
        return {"origen": "uploaded", "storage_path": template.name, "nombre": "Formato D"}

    monkeypatch.setattr("backend.core.formatos.get_format", get_format)
    monkeypatch.setattr("backend.core.formatos._UPLOADS_DIR", tmp_path)

    download = formatos_get_template({"format_id": "template-d"})
    assert download["filename"] == "Formato D"
    assert base64.b64decode(download["pdf_base64"]) == template.read_bytes()

    result = formatos_render_template_page({"format_id": "template-d", "page_num": 1})
    assert result["page_width"] == 595.0
    assert result["page_height"] == 842.0
    assert result["mime_type"] == "image/jpeg"
    assert result["render_dpi"] == 145.0
    with Image.open(BytesIO(base64.b64decode(result["image_base64"]))) as image:
        assert image.format == "JPEG"
        assert image.size == (int(result["rendered_width"]), int(result["rendered_height"]))
        assert image.width <= 1200


def test_formatos_render_template_page_rejects_non_positive_page_num() -> None:
    with pytest.raises(ValueError, match="page_num"):
        formatos_render_template_page({"format_id": "template-d", "page_num": 0})


def test_formatos_render_template_page_rejects_non_numeric_page_num() -> None:
    with pytest.raises(ValueError, match="page_num"):
        formatos_render_template_page({"format_id": "template-d", "page_num": "abc"})


def test_formatos_render_template_page_rejects_oversized_max_width() -> None:
    with pytest.raises(ValueError, match="max_width"):
        formatos_render_template_page({"format_id": "template-d", "page_num": 1, "max_width": 99999})


def test_formatos_generate_rejects_non_numeric_desde() -> None:
    with pytest.raises(ValueError, match="desde"):
        formatos_generate({"format_id": "template-d", "desde": None, "hasta": 5})
