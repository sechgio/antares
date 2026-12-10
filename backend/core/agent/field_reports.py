from __future__ import annotations

import hashlib
import unicodedata
from pathlib import Path

import pymupdf

from backend.core.integrations.types import JsonObject

_MAX_BYTES = 20 * 1024 * 1024


def _label(text: str) -> str:
    return "".join(
        char for char in unicodedata.normalize("NFKD", text.strip().casefold()) if not unicodedata.combining(char)
    )


def review(path: Path, page: int, fields: list[str]) -> JsonObject:
    try:
        with path.open("rb") as handle:
            data = handle.read(_MAX_BYTES + 1)
        if len(data) > _MAX_BYTES:
            return {"status": "unreadable", "reason": "El PDF excede 20 MiB."}
        with pymupdf.open(stream=data, filetype="pdf") as document:
            if not document.is_pdf or document.needs_pass or document.is_repaired or document.page_count < page:
                return {"status": "unreadable", "reason": "El PDF está dañado, protegido o no tiene la página requerida."}
            text = document[page - 1].get_text()
    except (OSError, RuntimeError, ValueError):
        return {"status": "unreadable", "reason": "No se pudo leer el PDF."}
    if not text.strip() or not any(char.isalnum() for char in text):
        return {"status": "unreadable", "reason": f"La página {page} no tiene texto extraíble."}
    values = {
        _label(key) for line in text.splitlines()
        for key, separator, value in [line.partition(":")] if separator and value.strip(" \t-\u2013\u2014")
    }
    checked = [{"field": field, "page": page} for field in fields if _label(field) in values]
    findings = [
        {"field": field, "page": page, "reason": f"Falta {field} o su valor está vacío."}
        for field in fields if _label(field) not in values
    ]
    return {
        "status": "findings" if findings else "clean",
        "checked": checked,
        "findings": findings,
        "source_sha256": hashlib.sha256(data).hexdigest(),
    }
