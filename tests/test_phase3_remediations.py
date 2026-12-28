from __future__ import annotations

import base64
import os
from pathlib import Path

import pytest

from backend import main as backend_main
from backend.core.exceptions import ValidationError
from backend.core.sellador_io import MAX_PDF_BYTES, read_user_file, resolve_stamp_bytes
from backend.handlers.history import history_list
from backend.handlers.sellador import _estimate_b64_decoded_size, sellador_apply, sellador_inspect_pdf
from backend.utils.html_sanitizer import sanitize_html_for_pdf


def test_read_user_file_rejects_oversized_pdf(tmp_path: Path) -> None:
    pdf_path = tmp_path / "big.pdf"
    pdf_path.write_bytes(b"%PDF" + b"x" * (MAX_PDF_BYTES + 1))
    with pytest.raises(ValueError, match="demasiado grande"):
        read_user_file(str(pdf_path), "PDF", max_bytes=MAX_PDF_BYTES)


@pytest.mark.parametrize("in_parent", [False, True], ids=["file", "parent"])
def test_read_user_file_rejects_symlinks_before_resolving(tmp_path: Path, in_parent: bool) -> None:
    real = tmp_path / "real"
    real.mkdir()
    target = real / "doc.pdf"
    target.write_bytes(b"%PDF doc")
    link = tmp_path / ("linkdir" if in_parent else "link.pdf")
    try:
        os.symlink(real if in_parent else target, link, target_is_directory=in_parent)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks no disponibles en este entorno (Windows sin developer mode)")

    path = link / "doc.pdf" if in_parent else link
    with pytest.raises(ValueError, match="symlink"):
        read_user_file(str(path), "PDF", max_bytes=MAX_PDF_BYTES)


def test_resolve_stamp_bytes_falls_back_to_b64_when_path_missing(tmp_path: Path) -> None:
    png = (
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\x0f\x00"
        b"\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    missing = tmp_path / "gone.png"
    raw = base64.b64encode(png).decode("ascii")
    out = resolve_stamp_bytes({"stamp_path": str(missing), "stamp_b64": raw})
    assert out == png


def test_sellador_apply_checks_decoded_size_including_padding() -> None:
    assert _estimate_b64_decoded_size("eA==") == 1
    assert _estimate_b64_decoded_size("eHg=") == 2
    huge = base64.b64encode(b"x" * (MAX_PDF_BYTES + 1)).decode("ascii")
    assert _estimate_b64_decoded_size(huge) == MAX_PDF_BYTES + 1
    stamp = base64.b64encode(b"stamp").decode("ascii")
    with pytest.raises(ValueError, match="PDF demasiado grande"):
        sellador_apply({
            "pdf_b64": huge,
            "stamp_b64": stamp,
            "stamp_count": 1,
            "x": 1,
            "y": 1,
            "width": 10,
            "height": 10,
        })


def test_sanitize_strips_unsafe_data_uri_in_src() -> None:
    html = '<img src="data:text/html,<script>alert(1)</script>"/>'
    out = sanitize_html_for_pdf(html)
    assert "data:text/html" not in out
    assert 'src=""' in out or "src=''" in out


def test_sellador_inspect_pdf_rejects_path_traversal() -> None:
    with pytest.raises(ValueError, match="Path traversal"):
        sellador_inspect_pdf({"pdf_path": "../../etc/passwd"})


@pytest.mark.parametrize(("params", "error"), [
    ({"limit": 1000}, "limit"),
    ({"offset": -1}, "offset"),
])
def test_history_list_rejects_invalid_pagination(params, error) -> None:
    with pytest.raises(ValueError, match=error):
        history_list(params)


@pytest.mark.parametrize(("error_type", "message", "request_id"), [
    (ValueError, "Parámetro inválido", "42"),
    (ValidationError, "Ruta no permitida", "99"),
])
def test_dispatch_preserves_validation_messages(monkeypatch, error_type, message, request_id) -> None:
    sent: list[dict] = []
    monkeypatch.setattr(backend_main, "send_response", lambda *args, **kwargs: sent.append({"args": args, **kwargs}))

    def boom(_params):
        raise error_type(message)

    backend_main._dispatch(boom, {}, request_id, "test_method")
    response, = sent
    error = response["error"].to_dict()
    assert error["message"] == message
    assert error["category"] == "VALIDATION_ERROR"
