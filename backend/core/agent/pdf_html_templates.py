from __future__ import annotations

import hashlib
import json
import re
import time
from datetime import date
from pathlib import Path

from backend.core.integrations.types import JsonObject

_TECHNICAL = "technical_reports/informe_tecnico.html"
_REPORTS_V2 = {"informes_v2/informe_v2.html", "informes_v2/reservorios_2.html"}
_SHEETS = "fichas_tecnicas/ficha_tecnica.html"


def _nested_report_data(template_name: str, data: JsonObject) -> JsonObject:
    nested: JsonObject = {}
    for field, value in data.items():
        nested_target = nested
        parts = field.split(".")
        for part in parts[:-1]:
            nested_target = nested_target.setdefault(part, {})
        if template_name == _SHEETS and field in {"productos", "personal_tecnico"} and value:
            try:
                value = json.loads(value) if isinstance(value, str) else value
            except json.JSONDecodeError as exc:
                raise ValueError(f"Revisa el contenido JSON del campo {field}") from exc
            if not isinstance(value, list):
                raise ValueError(f"El campo {field} debe contener una lista JSON")
        nested_target[parts[-1]] = value
    if template_name == _SHEETS:
        nested.setdefault("os_numero", data["OT"])
        nested.setdefault("fecha", data["FECHA_TRABAJO"])
    else:
        header = nested.setdefault("header", {})
        header.setdefault("sgio", data["OT"])
        if template_name.startswith("informes_v2/"):
            header.setdefault("fecha_ejecucion", data["FECHA_TRABAJO"])
        elif data.get("FECHA_TRABAJO"):
            work_date = date.fromisoformat(data["FECHA_TRABAJO"])
            metadata = nested.setdefault("metadata", {})
            metadata.setdefault("dia", work_date.day)
            metadata.setdefault("anio", work_date.year)
            metadata.setdefault("mes", ("ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO",
                                        "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE")[work_date.month - 1])
    return nested


def _prepare_html_reports(
    params: JsonObject, template_name: str, contexts: list[JsonObject], consolidated: bool,
) -> list[JsonObject] | JsonObject:
    from backend.utils.image_data import build_image_uris

    paths = params.get("localImagePaths") or {}
    if not isinstance(paths, dict) or sum(Path(p).stat().st_size for p in paths.values()) > 100 * 1024 * 1024:
        raise ValueError("Las imágenes del lote exceden el máximo de 100 MiB")
    if consolidated:
        digests = params.get("photo_digests") or {}
        if any(hashlib.sha256(Path(p).read_bytes()).hexdigest() != digests.get(ref) for ref, p in paths.items()):
            return {"ready": False, "reason": "Las fotos cambiaron; vuelve a preparar el lote"}
    uris = build_image_uris({}, paths)
    reports: list[JsonObject] = []
    for item in contexts:
        images = item.get("images") or []
        if any(ref not in uris for ref in images):
            return {"ready": False, "reason": "Esperando imágenes válidas para la plantilla"}
        data = item.get("data") or {}
        if consolidated and template_name.startswith(("technical_reports/", "informes_v2/", "fichas_tecnicas/")):
            data = _nested_report_data(template_name, data)
        reports.append({"data": data, "images": [
            {"path": uris[ref], "name": ref.removeprefix("flow-image:"), "coords": "",
             "date": time.strftime("%d/%m/%Y %H:%M:%S", time.localtime(Path(paths[ref]).stat().st_mtime))}
            for ref in images
        ]})
    return reports



def _evidence_pages(reports: list[JsonObject]) -> list[JsonObject]:
    pages: list[JsonObject] = []
    for report in reports:
        images = report["images"]
        for start in range(0, max(1, len(images)), 6):
            slots = [{"filename": image["name"], "uri": image["path"]} for image in images[start:start + 6]]
            pages.append({
                "cuadrante": report["data"].get("cuadrante", "—"),
                "slots": [*slots, *([None] * (6 - len(slots)))],
            })
    return pages


def _notice_panel(report: JsonObject) -> JsonObject:
    images = report["images"]
    return {
        **report["data"],
        "imagenes": [
            {"position": index, "filename": image["name"], "caption": image["name"]}
            for index, image in enumerate(images, start=1)
        ],
        "image_uris": {image["name"]: image["path"] for image in images},
    }


def _populate_context(name: str, context: JsonObject, reports: list[JsonObject]) -> str | None:
    context.setdefault("title", Path(name).stem)
    for logo in ("logo_left", "logo_right", "logo_center"):
        context.setdefault(logo, None)
    if name == _TECHNICAL or name in _REPORTS_V2:
        context.setdefault("reports", [r["data"] for r in reports])
    else:
        context.setdefault("reports", reports)
    if name == _SHEETS:
        context.setdefault("fichas", [r["data"] for r in reports])
    elif name == "evidencia-volanteo.html":
        from backend.core.evidencia_volanteo.layout import layout_context

        context.setdefault("pages", _evidence_pages(reports))
        for key, value in layout_context().items():
            context.setdefault(key, value)
    elif name == "panel-aviso-corte.html":
        required = ("cuadrante", "fecha_corte", "motivo")
        if any(r["data"].get(key) in (None, "") for r in reports for key in required):
            return "Completa cuadrante, fecha_corte y motivo de los avisos"
        context.setdefault("panels", [_notice_panel(r) for r in reports])
    return None


def _render_v2(name: str, context: JsonObject, prepared: list[JsonObject]) -> str | JsonObject:
    from backend.core.informes_v2.rendering import render_consolidated_html

    if not context.get("reports"):
        return {"ready": False, "reason": "Esperando informes v2"}
    template = "reservorios2" if name.endswith("reservorios_2.html") else "clasica"
    reports = [
        {**report, "id": str(report.get("id") or index), "plantilla": template}
        for index, report in enumerate(context["reports"])
    ]
    images_by_id = context.get("images_by_id") or {}
    if prepared and not images_by_id:
        images_by_id = {
            report["id"]: [{"path": image["path"], "name": image["name"]} for image in item["images"]]
            for report, item in zip(reports, prepared, strict=True)
        }
    return render_consolidated_html(reports, context.get("logo_left"), context.get("logo_right"), images_by_id)


def render_html_template(params: JsonObject, template_name: str, consolidated: bool) -> str | JsonObject:
    from jinja2 import StrictUndefined, UndefinedError
    from jinja2.sandbox import SandboxedEnvironment

    from backend.handlers.templates import template_get, templates_list

    if template_name not in {t["name"] for t in templates_list({"recursive": True})["templates"]}:
        raise ValueError("Selecciona una plantilla HTML de Antares")
    content = template_get({"name": template_name})["content"]
    if consolidated:
        content = re.sub(r"(?i)@import\s+(?:url\([^)]*\)|[\"'][^\"']*[\"'])[^;]*;", "", content)
    raw = params.get("context") or {}
    if not isinstance(raw, dict):
        raise ValueError("Los datos de la plantilla deben ser un objeto")
    context = dict(raw)
    contexts = params.get("contexts")
    prepared: list[JsonObject] = []
    if contexts is not None:
        if not isinstance(contexts, list) or not contexts:
            return {"ready": False, "reason": "Esperando datos e imágenes de los paneles"}
        result = _prepare_html_reports(params, template_name, contexts, consolidated)
        if isinstance(result, dict):
            return result
        prepared = result
        reason = _populate_context(template_name, context, prepared)
        if reason:
            return {"ready": False, "reason": reason}
    if template_name == _TECHNICAL:
        from backend.core.technical_reports.rendering import render_consolidated_html as render_technical

        if not context.get("reports"):
            return {"ready": False, "reason": "Esperando informes técnicos"}
        return render_technical(context["reports"], context.get("logo_left"), context.get("logo_right"))
    if template_name in _REPORTS_V2:
        return _render_v2(template_name, context, prepared)
    if template_name == _SHEETS:
        from backend.core.fichas_tecnicas.rendering import render_consolidated_html as render_sheets

        if not context.get("fichas"):
            return {"ready": False, "reason": "Esperando fichas técnicas"}
        return render_sheets(context["fichas"], context.get("logo_left"), context.get("logo_right"))
    try:
        return SandboxedEnvironment(autoescape=True, undefined=StrictUndefined).from_string(content).render(context)
    except UndefinedError as exc:
        return {"ready": False, "reason": f"Faltan datos de la plantilla: {exc}"}
