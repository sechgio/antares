from __future__ import annotations

from typing import Any

from backend.handlers.common import require_b64_file_payload, with_locale


@with_locale
def report_import_preview(params: dict[str, Any]) -> dict[str, int]:
    filename, content = require_b64_file_payload(params)
    counts: dict[str, int] = {}
    kind = params.get("kind")
    if kind == "technical_reports":
        from backend.core.technical_reports.importer import import_reports_from_bytes
        from backend.handlers import technical_reports

        import_reports_from_bytes(filename, content, counts=counts)
        store = technical_reports._db()
    elif kind == "informes_v2":
        from backend.core.informes_v2.importer import import_reports_from_bytes as import_v2
        from backend.handlers import informes_v2

        import_v2(filename, content, str(params.get("plantilla") or "").strip(), counts=counts)
        store = informes_v2._db()
    elif kind == "fichas_tecnicas":
        from backend.core.fichas_tecnicas.importer import import_fichas_from_bytes
        from backend.handlers import fichas_tecnicas

        import_fichas_from_bytes(filename, content, counts=counts)
        store = fichas_tecnicas._db()
    else:
        raise ValueError("Tipo de informe no admitido")
    return {**counts, "existing": store.count()}


HANDLERS = {"report_import_preview": report_import_preview}
