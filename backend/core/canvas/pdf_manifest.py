from __future__ import annotations

import base64
import json
import os
import re
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, cast

if TYPE_CHECKING:
    import pymupdf

_FILENAME = "antares-canvas-manifest.json"
_MAX_BYTES = 2 * 1024 * 1024
_MAX_B64_CHARS = ((_MAX_BYTES + 2) // 3) * 4


def _decode(value: object) -> bytes:
    if not isinstance(value, str):
        raise ValueError("canvas_manifest_b64 must be a base64 string")
    if len(value) > _MAX_B64_CHARS:
        raise ValueError("Canvas manifest exceeds the 2 MiB limit")
    try:
        raw = base64.b64decode(value, validate=True)
    except ValueError as exc:
        raise ValueError("canvas_manifest_b64 is not valid base64") from exc
    if not raw or len(raw) > _MAX_BYTES:
        raise ValueError("Canvas manifest exceeds the 2 MiB limit")
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError) as exc:
        raise ValueError("Canvas manifest is not valid UTF-8 JSON") from exc
    if (
        not isinstance(payload, dict)
        or payload.get("schema") != "antares.canvas.pdf"
        or payload.get("version") != 1
        or not isinstance(payload.get("document"), dict)
    ):
        raise ValueError("Canvas manifest schema is invalid")
    return raw


def attach_canvas_manifest(pdf: pymupdf.Document, value: object) -> None:
    # @external(PyMuPDF) PyMuPDF devuelve el xref del adjunto aunque la anotación de embfile_add diga None.
    add_attachment = cast("Callable[..., int]", pdf.embfile_add)
    stream_xref = add_attachment(
        _FILENAME,
        _decode(value),
        filename=_FILENAME,
        ufilename=_FILENAME,
        desc="Antares Canvas document manifest",
    )
    pdf.xref_set_key(stream_xref, "Subtype", "/application#2Fjson")


def _staged_pdf_source(job: object) -> Path:
    if not isinstance(job, str) or not re.fullmatch(r"antares-pdf-[A-Za-z0-9]{6}", job):
        raise ValueError("Trabajo temporal PDF inválido")
    temp_root = Path(os.environ.get("ANTARES_CANVAS_PDF_TEMP_DIR") or tempfile.gettempdir()).resolve()
    source = temp_root / job / "source.pdf"
    if source.resolve() != source or not source.is_file():
        raise ValueError("PDF temporal inválido")
    return source


def embed_staged_canvas_pdf(job: object, manifest: object) -> None:
    import pymupdf

    source = _staged_pdf_source(job)
    with pymupdf.open(source) as pdf:
        if not pdf.is_pdf:
            raise ValueError("El contenido no es un PDF válido")
        attach_canvas_manifest(pdf, manifest)
        pdf_bytes = pdf.tobytes(clean=True, deflate=True)
    with source.with_name("embedded.pdf").open("xb") as output:
        output.write(pdf_bytes)
