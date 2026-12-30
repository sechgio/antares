from __future__ import annotations

import base64
import csv
import hashlib
import json
import re
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, cast

from backend.core.agent import path_grants
from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import atomic_output_file
from backend.utils.validators import sanitizar_nombre


def _digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _flatten(value: JsonObject, prefix: str = "") -> JsonObject:
    result: JsonObject = {}
    for key, item in value.items():
        field = f"{prefix}.{key}" if prefix else key
        if isinstance(item, dict):
            result.update(_flatten(item, field))
        else:
            result[field] = json.dumps(item, ensure_ascii=False) if isinstance(item, list) else str("" if item is None else item)
    return result


def _batch_template_profile(name: str) -> JsonObject:
    from jinja2 import Environment, nodes

    from backend.handlers.templates import template_get, templates_list

    if name not in {t["name"] for t in templates_list({"recursive": True})["templates"]}:
        raise ValueError("Selecciona una plantilla HTML de Antares")
    ast = Environment().parse(template_get({"name": name})["content"])
    fields = ["OT", "FECHA_TRABAJO"]
    if name == "report.html":
        fields = ["CENTRO", "NIS", "OT", "FECHA_TRABAJO", "DIRECCION", "LOCALIDAD", "DISTRITO",
                  "ESTADO", "TIPO RED", "SECTOR", "ACTIVIDAD", "CONTRATA", "SUBACTIVIDAD",
                  "CUADRILLA", "OBSERVACION SEDAPAL", "OBSERVACION CONTRATA"]
    else:
        for call in ast.find_all(nodes.Call):
            if (isinstance(call.node, nodes.Getattr) and call.node.attr == "get" and call.args
                    and isinstance(call.args[0], nodes.Const) and isinstance(call.args[0].value, str)
                    and ((isinstance(call.node.node, nodes.Getattr) and call.node.node.attr == "data")
                         or (isinstance(call.node.node, nodes.Name) and call.node.node.name in {"row", "data"}))):
                fields.append(call.args[0].value)
    defaults: JsonObject = {}
    if name == "technical_reports/informe_tecnico.html":
        from backend.core.technical_reports.models import create_empty_report

        defaults = create_empty_report(1)
    elif name.startswith("informes_v2/"):
        from backend.core.informes_v2.models import create_empty_report as empty_informe

        defaults = empty_informe(1)
        sections = {"header", "reservorios2"} if name.endswith("reservorios_2.html") else {"header", "valvulas", "linea", "medidas"}
        defaults = {key: value for key, value in defaults.items() if key in sections}
    elif name == "fichas_tecnicas/ficha_tecnica.html":
        from backend.core.fichas_tecnicas.models import create_empty_ficha

        defaults = create_empty_ficha(1)

    def add_fields(value: JsonObject, prefix: str = "") -> None:
        for key, item in value.items():
            if not prefix and key in {"id", "status", "last_modified", "plantilla"}:
                continue
            field = f"{prefix}.{key}" if prefix else key
            if isinstance(item, dict):
                add_fields(item, field)
            else:
                fields.append(field)

    add_fields(defaults)
    required = ["cuadrante", "fecha_corte", "motivo"] if name == "panel-aviso-corte.html" else []
    if name == "evidencia-volanteo.html":
        fields.append("cuadrante")
    fields.extend(required)
    photos = any(n.attr in {"images", "_photos", "image_uris"} for n in ast.find_all(nodes.Getattr))
    photos = photos or name == "evidencia-volanteo.html"
    limits = [n.arg.stop.value for n in ast.find_all(nodes.Getitem)
              if isinstance(n.node, nodes.Getattr) and n.node.attr == "images" and isinstance(n.arg, nodes.Slice)
              and isinstance(n.arg.stop, nodes.Const) and isinstance(n.arg.stop.value, int)]
    labels = {"header": "Encabezado", "metadata": "Datos del informe", "inspeccion": "Inspección",
              "valvulas": "Válvulas", "canastillas": "Canastillas", "medidas": "Medidas",
              "reservorios2": "Reservorio", "linea": "Línea", "obs_rec": "Observaciones",
              "cs": "Centro de servicios", "estacion": "Estación", "sgio": "OT"}
    return {"fields": list(dict.fromkeys(fields)), "required_fields": required,
            "field_labels": {field: " · ".join(labels.get(part, part.replace("_", " ")) for part in field.split("."))
                             for field in fields},
            "image_limit": min(6, max(limits, default=6)) if photos else 0}


def _batch_rows_ready(params: JsonObject, template_name: object, expected_pages: object) -> bool:
    if not template_name or not isinstance(expected_pages, int) or isinstance(expected_pages, bool) or expected_pages < 1:
        raise ValueError("Revisa la cantidad de filas del reporte consolidado")
    limit = _batch_template_profile(str(template_name))["image_limit"]
    contexts = params.get("contexts")
    if not isinstance(contexts, list) or len(contexts) != expected_pages:
        return False
    guided = params.get("_guided_contexts")
    minimum = 1 if limit and not guided else 0
    for item in contexts:
        if not isinstance(item, dict) or not minimum <= len(item.get("images") or []) <= limit:
            return False
        if not guided and any(not (item.get("data") or {}).get(key) for key in ("OT", "FECHA_TRABAJO")):
            return False
    return True


def _nested_report_data(template_name: str, data: JsonObject) -> JsonObject:
    nested: JsonObject = {}
    for field, value in data.items():
        nested_target = nested
        parts = field.split(".")
        for part in parts[:-1]:
            nested_target = nested_target.setdefault(part, {})
        if template_name == "fichas_tecnicas/ficha_tecnica.html" and field in {"productos", "personal_tecnico"} and value:
            try:
                value = json.loads(value) if isinstance(value, str) else value
            except json.JSONDecodeError as exc:
                raise ValueError(f"Revisa el contenido JSON del campo {field}") from exc
            if not isinstance(value, list):
                raise ValueError(f"El campo {field} debe contener una lista JSON")
        nested_target[parts[-1]] = value
    if template_name == "fichas_tecnicas/ficha_tecnica.html":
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
) -> tuple[list[JsonObject], dict[str, str]] | JsonObject:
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
    return reports, uris


def _render_html_pdf(params: JsonObject) -> JsonObject:
    html = params.get("html")
    template_name = params.get("template_name")
    expected_pages = params.get("expected_pages")
    if expected_pages is not None and not _batch_rows_ready(params, template_name, expected_pages):
        return {"ready": False, "reason": "Resuelve todas las filas antes de exportar"}
    if template_name:
        from jinja2 import StrictUndefined, UndefinedError
        from jinja2.sandbox import SandboxedEnvironment

        from backend.handlers.templates import template_get, templates_list

        if not isinstance(template_name, str) or template_name not in {t["name"] for t in templates_list({"recursive": True})["templates"]}:
            raise ValueError("Selecciona una plantilla HTML de Antares")
        content = template_get({"name": template_name})["content"]
        if expected_pages is not None:
            content = re.sub(r"(?i)@import\s+(?:url\([^)]*\)|[\"'][^\"']*[\"'])[^;]*;", "", content)
        context = params.get("context") or {}
        if not isinstance(context, dict):
            raise ValueError("Los datos de la plantilla deben ser un objeto")
        context = dict(context)
        contexts = params.get("contexts")
        if contexts is not None:
            if not isinstance(contexts, list) or not contexts:
                return {"ready": False, "reason": "Esperando datos e imágenes de los paneles"}
            prepared = _prepare_html_reports(params, template_name, contexts, expected_pages is not None)
            if isinstance(prepared, dict):
                return prepared
            reports, uris = prepared
            context = {"title": Path(template_name).stem, "logo_left": None, "logo_right": None,
                       "logo_center": None, "reports": reports, **context}
            if template_name == "evidencia-volanteo.html":
                from backend.core.evidencia_volanteo.layout import layout_context

                pages = [{"cuadrante": r["data"].get("cuadrante", "—"), "slots": [
                    {"filename": i["name"], "uri": i["path"]} for i in r["images"][start:start + 6]
                ] + [None] * (6 - len(r["images"][start:start + 6]))}
                    for r in reports for start in range(0, max(1, len(r["images"])), 6)]
                context = {**layout_context(), "pages": pages, **context}
            elif template_name == "panel-aviso-corte.html":
                if any(any(r["data"].get(k) in (None, "") for k in ("cuadrante", "fecha_corte", "motivo")) for r in reports):
                    return {"ready": False, "reason": "Completa cuadrante, fecha_corte y motivo de los avisos"}
                context.setdefault("panels", [{**r["data"], "imagenes": [
                    {"position": index + 1, "filename": i["name"], "caption": i["name"]}
                    for index, i in enumerate(r["images"])
                ], "image_uris": {i["name"]: i["path"] for i in r["images"]}} for r in reports])
            elif template_name in {"technical_reports/informe_tecnico.html", "informes_v2/informe_v2.html",
                                   "informes_v2/reservorios_2.html", "fichas_tecnicas/ficha_tecnica.html"}:
                key = "fichas" if template_name.startswith("fichas_tecnicas/") else "reports"
                context[key] = (params.get("context") or {}).get(key, [r["data"] for r in reports])
        if template_name == "technical_reports/informe_tecnico.html":
            from backend.core.technical_reports.rendering import render_consolidated_html as render_technical_reports

            if not context.get("reports"):
                return {"ready": False, "reason": "Esperando informes técnicos"}
            html = render_technical_reports(context["reports"], context.get("logo_left"), context.get("logo_right"))
        elif template_name in {"informes_v2/informe_v2.html", "informes_v2/reservorios_2.html"}:
            from backend.core.informes_v2.rendering import render_consolidated_html as render_informes_v2

            if not context.get("reports"):
                return {"ready": False, "reason": "Esperando informes v2"}
            reports = [{**r, "id": str(r.get("id") or index),
                        "plantilla": "reservorios2" if template_name.endswith("reservorios_2.html") else "clasica"}
                       for index, r in enumerate(context["reports"])]
            images_by_id = context.get("images_by_id") or {}
            if contexts and not context.get("images_by_id"):
                images_by_id = {r["id"]: [{"path": uris[ref], "name": ref.removeprefix("flow-image:")}
                                         for ref in item.get("images") or []] for r, item in zip(reports, contexts, strict=True)}
            html = render_informes_v2(reports, context.get("logo_left"), context.get("logo_right"), images_by_id)
        elif template_name == "fichas_tecnicas/ficha_tecnica.html":
            from backend.core.fichas_tecnicas.rendering import render_consolidated_html as render_fichas

            if not context.get("fichas"):
                return {"ready": False, "reason": "Esperando fichas técnicas"}
            html = render_fichas(context["fichas"], context.get("logo_left"), context.get("logo_right"))
        else:
            try:
                html = SandboxedEnvironment(autoescape=True, undefined=StrictUndefined).from_string(content).render(context)
            except UndefinedError as exc:
                return {"ready": False, "reason": f"Faltan datos de la plantilla: {exc}"}
    if not isinstance(html, str) or not html.strip():
        return {"ready": False, "reason": "Esperando el contenido del documento"}
    if params.get("_html_only"):
        return {"html": html}
    from backend.utils.pdf_html import write_pdf_sanitized

    return {"pdf_base64": base64.b64encode(write_pdf_sanitized(html)).decode("ascii")}


def template_profile(kind: str, template_id: str) -> JsonObject:
    if kind == "html":
        from jinja2 import Environment, nodes

        from backend.handlers.templates import template_get

        profile = _batch_template_profile(template_id)
        content = template_get({"name": template_id})["content"]
        ast = Environment().parse(content)
        roots = {node.name for output in ast.find_all(nodes.Output) for node in output.find_all(nodes.Name) if node.ctx == "load"}
        roots.difference_update(Environment().globals)
        roots.difference_update({"loop", "self", "super"})
        roots.difference_update(node.name for node in ast.find_all(nodes.Name) if node.ctx != "load")
        roots.difference_update(node.name for node in ast.find_all(nodes.Macro))
        optional = {node.node.name for node in ast.find_all(nodes.Filter) if node.name in {"default", "d"} and isinstance(node.node, nodes.Name)}
        roots.difference_update({"reports", "fichas", "panels", "pages", "data", "row", "title", "logo_left", "logo_right", "logo_center"})
        if template_id == "evidencia-volanteo.html":
            from backend.core.evidencia_volanteo.layout import layout_context

            roots.difference_update(layout_context())
        if template_id in {"technical_reports/informe_tecnico.html", "informes_v2/informe_v2.html", "informes_v2/reservorios_2.html", "fichas_tecnicas/ficha_tecnica.html"}:
            roots.clear()
        profile["root_fields"] = sorted(roots)
        profile["fields"] = list(dict.fromkeys([*profile["fields"], *sorted(roots)]))
        profile["required_fields"] = list(dict.fromkeys([*profile["required_fields"], *sorted(roots - optional)]))
        profile["version"] = _digest(content)
        return profile
    if kind == "canvas":
        from backend.handlers.canvas import canvas_get

        document = canvas_get({"id": template_id})["document"]
        fields: set[str] = set()
        images = 0
        for layer in document.get("layers") or []:
            meta = layer.get("meta") or {}
            if layer.get("type") == "field" and meta.get("key"):
                fields.add(str(meta["key"]))
            if layer.get("type") in {"field", "text"}:
                fields.update(re.findall(r"\{\{\s*([\w]+)\s*\}\}", str(layer.get("value") or "")))
            if layer.get("type") in {"image", "imageSlot"} and "index" in meta:
                images = max(images, int(meta["index"]) + 1)
        if not document.get("layers"):
            raise ValueError("La plantilla de Canvas no contiene elementos")
        return {"fields": sorted(fields), "required_fields": sorted(fields), "image_limit": images,
                "field_labels": {}, "version": _digest(document), "document": document}
    if kind == "formato":
        from backend.core.formatos import get_template_pdf

        content, _ = get_template_pdf(template_id)
        return {"fields": ["NUMERO"], "required_fields": ["NUMERO"], "image_limit": 0,
                "field_labels": {"NUMERO": "Número del documento"}, "version": hashlib.sha256(content).hexdigest()}
    raise ValueError("Selecciona una plantilla HTML, de Canvas o un formato PDF")


def _folder(value: object, grants: JsonObject, mode: str) -> Path | None:
    if not value:
        return None
    if not isinstance(value, str) or value not in grants.get(mode, []):
        raise ValueError("Selecciona las carpetas con los diálogos de Antares")
    path = Path(value)
    if not path.is_absolute() or path.is_symlink() or any(p.is_symlink() for p in path.parents):
        raise ValueError("La carpeta debe ser absoluta y no contener enlaces simbólicos")
    return path


def _filename(pattern: str, data: JsonObject, fingerprint: str, index: int | None) -> str:
    if not pattern.strip() or any(c in pattern for c in ("/", "\\", "..")):
        raise ValueError("El nombre debe ser un archivo PDF, sin rutas ni '..'")

    def replace(match: re.Match[str]) -> str:
        field = match.group(1)
        if field not in data or not str(data[field]).strip():
            raise ValueError(f"Completa el campo {field} utilizado en el nombre del PDF")
        return str(data[field])

    name = re.sub(r"\{([^{}]+)\}", replace, pattern)
    if "{" in name or "}" in name:
        raise ValueError("Revisa las llaves del nombre del PDF")
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    stem = name[:-4] if name.lower().endswith(".pdf") else name
    stem = stem[:110].strip(" .") or "Documento"
    if re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])", stem.split(".")[0]):
        stem = f"_{stem}"
    suffix = f"-{index + 1}" if index is not None else ""
    return sanitizar_nombre(f"{stem}{suffix}-{fingerprint[:12]}.pdf")


def output_paths(params: JsonObject) -> list[str]:
    contexts = params["contexts"]
    individual = params.get("output_mode") == "individual"
    root = Path(params["output_path"]).parent
    pattern = str(params.get("filename_pattern") or "Documento.pdf")
    rows = contexts if individual else contexts[:1]
    return [str(root / _filename(pattern, item["data"], params["fingerprint"], i if individual else None))
            for i, item in enumerate(rows)]


def _column_key(text: str) -> str:
    return re.sub(r"[\W_]", "", unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().casefold())


def _suggested_mappings(profile: JsonObject, headers: list[str]) -> JsonObject:
    suggested: JsonObject = {}
    for field in profile["fields"]:
        label = field.rsplit(".", 1)[-1]
        suggested[field] = next(
            (header for header in headers if _column_key(header) in {_column_key(field), _column_key(label)}),
            "",
        )
    return suggested


def _default_match_key(headers: list[str]) -> str:
    return next(
        (
            header
            for key in ("ot", "nis", "headersgio", "osnumero", "id")
            for header in headers
            if _column_key(header) == key
        ),
        "",
    )


def _rows_from_spreadsheet(
    sheet_value: Any,
    grants: JsonObject,
    parse_excel_bytes: Callable[[bytes, str], Any],
) -> JsonObject | list[JsonObject]:
    sheet = Path(sheet_value)
    if (
        str(sheet) not in grants.get("read", [])
        or sheet.is_symlink()
        or any(parent.is_symlink() for parent in sheet.parents)
    ):
        raise ValueError("Selecciona el Excel con el diálogo de Antares")
    if not sheet.is_file() or time.time() - sheet.stat().st_mtime < 15:
        return {"ready": False, "reason": "Esperando que termine la copia del Excel"}
    if sheet.stat().st_size > 100 * 1024 * 1024:
        raise ValueError("El Excel excede el máximo de 100 MiB")
    if sheet.suffix.lower() == ".csv":
        from backend.utils.text_decoding import sniff_csv

        encoding, delimiter = sniff_csv(sheet)
        parsed_rows: list[JsonObject] = []
        with sheet.open("r", encoding=encoding, newline="") as handle:
            for row in csv.DictReader(handle, delimiter=delimiter):
                if None in row:
                    raise ValueError("El CSV tiene filas con más valores que columnas")
                if any(value for value in row.values()):
                    parsed_rows.append(cast(JsonObject, row))
                if len(parsed_rows) > 200:
                    break
        return parsed_rows
    parsed = parse_excel_bytes(sheet.read_bytes(), sheet.name)
    return [cast(JsonObject, dict(row)) for row in parsed.rows]


def _load_prepare_rows(
    params: JsonObject,
    grants: JsonObject,
    kind: str,
    parse_excel_bytes: Callable[[bytes, str], Any],
    handlers_get: Callable[[str], Any],
) -> JsonObject | list[JsonObject]:
    rows: Any = params.get("rows")
    records_source = params.get("records_source")
    if records_source:
        if records_source not in {"technical_reports", "informes_v2", "fichas_tecnicas"}:
            raise ValueError("Selecciona una herramienta de datos disponible")
        handler = handlers_get(f"{records_source}_list")
        if handler is None:
            raise ValueError("La herramienta de datos no está disponible")
        rows = [_flatten(row) for row in handler({"summary": False})["items"]]
    sheet_value = params.get("spreadsheet_path")
    if sheet_value:
        sheet_rows = _rows_from_spreadsheet(sheet_value, grants, parse_excel_bytes)
        if isinstance(sheet_rows, dict):
            return sheet_rows
        rows = sheet_rows
    if kind == "formato":
        start, end = params.get("number_from", 1), params.get("number_to", 1)
        if (
            any(not isinstance(number, int) or isinstance(number, bool) for number in (start, end))
            or not 0 <= start <= end
            or end - start >= 200
        ):
            raise ValueError("Elige un rango de hasta 200 números, con final mayor o igual al inicial")
        rows = [{"NUMERO": str(number)} for number in range(start, end + 1)]
    if rows is None:
        rows = [{}]
    if not isinstance(rows, list) or not rows or len(rows) > 200 or any(not isinstance(row, dict) for row in rows):
        raise ValueError("Selecciona entre uno y 200 registros para el lote")
    return cast(list[JsonObject], rows)


@dataclass(frozen=True)
class _PrepareInput:
    params: JsonObject
    output: Path
    source: Path | None
    kind: str
    template_id: str
    profile: JsonObject
    rows: list[JsonObject]
    headers: list[str]
    mappings: JsonObject
    values: JsonObject
    selections: JsonObject
    overrides: JsonObject
    suggested: JsonObject
    key_column: str
    date_column: str
    required: list[Any]
    expected: int
    normalize_date: Callable[[str], str]


@dataclass(frozen=True)
class _PrepareAssets:
    prepared: _PrepareInput
    files: list[Path]
    names: list[str]
    contexts: list[JsonObject]
    previews: list[JsonObject]
    pending: list[str]
    used: set[str]


def _normalize_prepare_input(params: JsonObject) -> JsonObject | _PrepareInput:
    from backend.core.panel_aviso_corte import parse_excel_bytes
    from backend.core.panel_aviso_corte.matcher import _normalize_date_str
    from backend.handlers import HANDLERS

    grants = params.get("_flow_file_grants") or {}
    if not path_grants.verify_paths(grants):
        raise ValueError("Vuelve a seleccionar las carpetas y archivos del flujo")
    output = _folder(params.get("output_folder"), grants, "write")
    source = _folder(params.get("source_folder"), grants, "folders")
    if output is None or not output.is_dir() or (source is not None and not source.is_dir()):
        return {"ready": False, "reason": "Selecciona carpetas de origen y salida disponibles"}
    kind = str(params.get("template_kind") or "html")
    template_id = str(params.get("template_id") or "")
    if not template_id:
        return {"ready": False, "reason": "Selecciona una plantilla para el PDF"}
    profile = template_profile(kind, template_id)
    loaded = _load_prepare_rows(params, grants, kind, parse_excel_bytes, HANDLERS.get)
    if isinstance(loaded, dict):
        return loaded
    headers = list(dict.fromkeys(key for row in loaded for key in row))
    mappings = params.get("field_mappings") or {}
    values = params.get("field_values") or {}
    selections = params.get("photo_selections") or {}
    overrides = params.get("row_values") or {}
    if any(not isinstance(value, dict) for value in (mappings, values, selections, overrides)):
        raise ValueError("Revisa los campos y las fotos del lote")
    if any(not isinstance(key, str) or not isinstance(value, str) for key, value in mappings.items()):
        raise ValueError("El mapeo debe contener campos y nombres de columnas")
    if any(not isinstance(value, dict) for value in overrides.values()):
        raise ValueError("Las correcciones deben contener los campos de cada registro")
    suggested = _suggested_mappings(profile, headers)
    key_column = "" if kind == "formato" else str(params.get("match_key") or _default_match_key(headers))
    date_column = "" if kind == "formato" else str(params.get("match_date") or "")
    required = list(dict.fromkeys([*profile["required_fields"], *(params.get("required_fields") or [])]))
    expected = params.get("images_per_panel", min(1, profile["image_limit"]))
    if not isinstance(expected, int) or isinstance(expected, bool) or not 0 <= expected <= profile["image_limit"]:
        raise ValueError("Revisa la cantidad de fotos obligatorias para la plantilla")
    return _PrepareInput(
        params=params,
        output=output,
        source=source,
        kind=kind,
        template_id=template_id,
        profile=profile,
        rows=loaded,
        headers=headers,
        mappings=cast(JsonObject, mappings),
        values=cast(JsonObject, values),
        selections=cast(JsonObject, selections),
        overrides=cast(JsonObject, overrides),
        suggested=suggested,
        key_column=key_column,
        date_column=date_column,
        required=required,
        expected=expected,
        normalize_date=_normalize_date_str,
    )


def _merged_row_data(
    row: JsonObject,
    mappings: JsonObject,
    values: JsonObject,
    overrides: JsonObject,
    record_key: str,
    key: str,
    day: str,
) -> JsonObject:
    data: JsonObject = {
        **_flatten(row),
        **{field: str("" if row.get(column) is None else row[column]) for field, column in mappings.items() if column},
        **values,
        **cast(JsonObject, overrides.get(record_key, {})),
    }
    data.setdefault("OT", key)
    data.setdefault("FECHA_TRABAJO", day)
    return data


def _prepare_row_errors(
    state: _PrepareInput,
    chosen: object,
    names: list[str],
    key: str,
    day: str,
    record_key: str,
    identities: list[tuple[str, str]],
    row_index: int,
    candidates: dict[str, list[int]],
    used: set[str],
    data: JsonObject,
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    image_limit = state.profile["image_limit"]
    if (
        not isinstance(chosen, list)
        or any(name not in names for name in chosen)
        or len(set(chosen)) != len(chosen)
        or len(chosen) > image_limit
    ):
        picked: list[str] = []
        errors.append("Revisa las fotos seleccionadas")
    else:
        picked = cast(list[str], chosen)
    if len(picked) < state.expected:
        errors.append(f"Esperando {state.expected} fotos; hay {len(picked)} seleccionadas")
    if state.key_column and not key:
        errors.append("Falta la clave del registro")
    if state.expected and not state.key_column and record_key not in state.selections:
        errors.append("Selecciona la columna que identifica las fotos")
    if state.date_column:
        try:
            date.fromisoformat(day)
        except ValueError:
            errors.append("Falta una fecha válida para asociar las fotos")
    if identities.count((key, day)) > 1 and key:
        errors.append("La clave se repite; elige una fecha o una clave única")
    if record_key not in state.selections and any(
        row_index in indexes and len(indexes) > 1 for indexes in candidates.values()
    ):
        errors.append("Hay fotos ambiguas: asígnalas en la vista previa")
    if used.intersection(picked):
        errors.append("Una foto está asignada a más de un registro")
    errors.extend(
        f"Falta {field}" for field in state.required if data.get(field) is None or not str(data.get(field)).strip()
    )
    errors.extend(
        f"La columna {column} ya no existe"
        for column in state.mappings.values()
        if column and column not in state.headers
    )
    return picked, errors


def _resolve_prepare_assets(state: _PrepareInput) -> JsonObject | _PrepareAssets:
    source = state.source
    files: list[Path] = []
    if source is not None and state.profile["image_limit"]:
        files = sorted(
            (
                path
                for path in source.rglob("*")
                if path.is_file()
                and path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff"}
                and not path.is_symlink()
                and not any(parent.is_symlink() for parent in path.parents)
            ),
            key=lambda path: path.as_posix(),
        )
    if len(files) > 1000:
        raise ValueError("La carpeta excede el máximo de 1000 imágenes")
    if any(path.stat().st_size == 0 or time.time() - path.stat().st_mtime < 15 for path in files):
        return {"ready": False, "reason": "Esperando que termine la copia de las imágenes"}
    names = [path.relative_to(source).as_posix() for path in files] if source is not None else []
    identities = [
        (
            str("" if row.get(state.key_column) is None else row[state.key_column]).strip(),
            state.normalize_date(str(row.get(state.date_column) or "")) if state.date_column else "",
        )
        for row in state.rows
    ]
    candidates: dict[str, list[int]] = {}
    for name in names:
        matches = [
            index
            for index, (key, day) in enumerate(identities)
            if key
            and re.search(rf"(?<![A-Za-z0-9]){re.escape(key)}(?![A-Za-z0-9])", name, re.IGNORECASE)
            and (
                not state.date_column
                or any(
                    day == state.normalize_date(found.replace("_", "-"))
                    for found in re.findall(r"\d{4}[-_]\d{2}[-_]\d{2}|\d{2}[-_]\d{2}[-_]\d{4}", name)
                )
            )
        ]
        candidates[name] = matches
    contexts: list[JsonObject] = []
    previews: list[JsonObject] = []
    pending: list[str] = []
    used: set[str] = set()
    for row_index, (row, (key, day)) in enumerate(zip(state.rows, identities, strict=True)):
        record_key = _digest([key, day])[:16] if key else str(row_index)
        data = _merged_row_data(row, state.mappings, state.values, state.overrides, record_key, key, day)
        automatic = [name for name in names if candidates[name] == [row_index]][: state.profile["image_limit"]]
        chosen, errors = _prepare_row_errors(
            state,
            state.selections.get(record_key, automatic),
            names,
            key,
            day,
            record_key,
            identities,
            row_index,
            candidates,
            used,
            data,
        )
        used.update(chosen)
        contexts.append({"data": data, "images": [f"flow-image:{name}" for name in chosen]})
        previews.append(
            {
                "row_index": row_index,
                "record_key": record_key,
                "ot": key,
                "date": day,
                "data": data,
                "images": chosen,
                "candidates": names,
                "errors": errors,
            }
        )
        pending.extend(f"Registro {row_index + 1}: {error}" for error in errors)
    return _PrepareAssets(state, files, names, contexts, previews, pending, used)


def _render_prepare_batch(assets: _PrepareAssets) -> JsonObject:
    state = assets.prepared
    params = state.params
    selected = {f"flow-image:{name}": str(assets.files[assets.names.index(name)]) for name in assets.used}
    if sum(Path(path).stat().st_size for path in selected.values()) > 100 * 1024 * 1024:
        raise ValueError("Las imágenes seleccionadas exceden 100 MiB")
    digests = {ref: hashlib.sha256(Path(path).read_bytes()).hexdigest() for ref, path in selected.items()}
    stamps = {ref: Path(path).stat().st_mtime_ns for ref, path in selected.items()}
    mode = params.get("output_mode", "consolidado")
    if mode not in {"consolidado", "individual"}:
        raise ValueError("Selecciona salida consolidada o individual")
    if (
        state.kind == "canvas"
        and mode == "consolidado"
        and (
            len(assets.contexts) > 50
            or len(assets.contexts) * len(state.profile["document"].get("pages") or [1]) > 200
            or len(selected) > 64
        )
    ):
        assets.pending.append(
            "El consolidado de Canvas admite hasta 50 registros, 200 páginas y 64 imágenes; usa salida individual o reduce el lote"
        )
    fingerprint = _digest(
        [
            state.kind,
            state.template_id,
            state.profile["version"],
            assets.contexts,
            digests,
            stamps,
            mode,
            params.get("filename_pattern"),
        ]
    )
    pdf_args: JsonObject = {
        "guided_pdf": True,
        "template_kind": state.kind,
        "template_id": state.template_id,
        "template_version": state.profile["version"],
        "contexts": assets.contexts,
        "localImagePaths": selected,
        "photo_digests": digests,
        "photo_stamps": stamps,
        "output_mode": mode,
        "filename_pattern": params.get("filename_pattern") or "Documento.pdf",
        "fingerprint": fingerprint,
        "required_image_count": state.expected,
        "output_path": str(state.output / "Documento.pdf"),
    }
    try:
        planned = output_paths(pdf_args)
    except ValueError as exc:
        planned = []
        assets.pending.append(str(exc))
    result: JsonObject = {
        "ready": not assets.pending,
        "reason": assets.pending[0] if assets.pending else "Lote completo",
        "guided_pdf": True,
        "fingerprint": fingerprint,
        "files": list(selected.values()),
        "contexts": assets.contexts,
        "localImagePaths": selected,
        "output_folder": str(state.output),
        "output_path": planned[0] if planned else str(state.output / "Documento.pdf"),
        "planned_paths": planned,
        "output_names": [Path(path).name for path in planned],
        "pdf_args": pdf_args,
        "headers": state.headers,
        "match_key": state.key_column,
        "suggested_mappings": state.suggested,
        "image_limit": state.profile["image_limit"],
        "field_labels": state.profile["field_labels"],
        "required_fields": state.required,
        "preview": assets.previews,
        "pending": assets.pending,
    }
    if not assets.pending and params.get("preview_pdf") is True:
        index = params.get("preview_index", 0)
        if not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < len(assets.contexts):
            raise ValueError("Selecciona un registro disponible para la vista previa")
        preview_params: JsonObject = {**pdf_args, "contexts": [assets.contexts[index]]}
        pdf = _render(preview_params)
        if len(pdf) > 40 * 1024 * 1024:
            raise ValueError("La vista previa supera 40 MiB; reduce las imágenes del registro")
        result["pdf_base64"] = base64.b64encode(pdf).decode("ascii")
        import pymupdf

        with pymupdf.open(stream=pdf, filetype="pdf") as document:
            result["preview_pages"] = len(document)
    return result


def prepare(params: JsonObject) -> JsonObject:
    normalized = _normalize_prepare_input(params)
    if isinstance(normalized, dict):
        return normalized
    resolved = _resolve_prepare_assets(normalized)
    if isinstance(resolved, dict):
        return resolved
    return _render_prepare_batch(resolved)


def _render(params: JsonObject) -> bytes:
    kind = params["template_kind"]
    contexts = params["contexts"]
    refs = {ref for item in contexts for ref in item.get("images") or []}
    paths = {ref: path for ref, path in params["localImagePaths"].items() if ref in refs}
    if kind == "html":
        root_fields = template_profile("html", params["template_id"])["root_fields"]
        if root_fields and len(contexts) > 1 and not params.get("_html_only"):
            import pymupdf

            with pymupdf.open() as merged:
                total_bytes = 0
                for item in contexts:
                    content = _render({**params, "contexts": [item]})
                    total_bytes += len(content)
                    if total_bytes > 100 * 1024 * 1024:
                        raise ValueError("El lote de PDFs supera 100 MiB; divide los registros en lotes más pequeños")
                    with pymupdf.open(stream=content, filetype="pdf") as part:
                        merged.insert_pdf(part)
                return bytes(merged.tobytes())
        data = contexts[0]["data"]
        result = _render_html_pdf({"template_name": params["template_id"], "contexts": contexts,
                              "context": {"data": data, "row": data, **{field: data[field] for field in root_fields if field in data}},
                              "localImagePaths": paths, "photo_digests": params["photo_digests"], "_preview_pdf": True,
                              "_guided_contexts": True, "expected_pages": len(contexts),
                              "_html_only": bool(params.get("_html_only"))})
        if params.get("_html_only"):
            if not result.get("html"):
                raise ValueError(result.get("reason") or "No se pudo preparar el documento")
            return str(result["html"]).encode("utf-8")
        if not result.get("pdf_base64"):
            raise ValueError(result.get("reason") or "No se pudo preparar el PDF")
        return base64.b64decode(result["pdf_base64"])
    if kind == "canvas":
        from backend.handlers.canvas import canvas_export_cmyk_pdf, canvas_get

        result = canvas_export_cmyk_pdf({"document": canvas_get({"id": params["template_id"]})["document"],
                                        "contexts": contexts, "localImagePaths": paths, "_inline_only": True})
        if not result.get("pdf_base64"):
            raise ValueError("El PDF de Canvas excede el límite de tamaño para este lote")
        return base64.b64decode(result["pdf_base64"])
    if kind == "formato":
        from backend.core.formatos import generate_pdf

        numbers = [int(item["data"]["NUMERO"]) for item in contexts]
        return generate_pdf(params["template_id"], min(numbers), max(numbers))[0]
    raise ValueError("Selecciona una plantilla válida")


def export_pdf(params: JsonObject) -> JsonObject:
    contexts = params.get("contexts")
    if not isinstance(contexts, list) or not contexts or len(contexts) > 200:
        return {"ready": False, "reason": "Espera a que el lote esté completo"}
    profile = template_profile(params["template_kind"], params["template_id"])
    if profile["version"] != params.get("template_version"):
        return {"ready": False, "reason": "La plantilla cambió; vuelve a revisar el lote"}
    if any(any(item["data"].get(field) is None or not str(item["data"].get(field)).strip() for field in profile["required_fields"]) for item in contexts):
        return {"ready": False, "reason": "Completa los campos obligatorios antes de generar"}
    if any(len(item.get("images") or []) < params.get("required_image_count", 0) for item in contexts):
        return {"ready": False, "reason": "Espera todas las fotos obligatorias antes de generar"}
    paths = params.get("localImagePaths") or {}
    if any(hashlib.sha256(Path(path).read_bytes()).hexdigest() != params.get("photo_digests", {}).get(ref)
           or Path(path).stat().st_mtime_ns != params.get("photo_stamps", {}).get(ref) for ref, path in paths.items()):
        return {"ready": False, "reason": "Las fotos cambiaron; vuelve a revisar el lote"}
    planned = output_paths(params)
    individual = params.get("output_mode") == "individual"
    payloads = [{**params, "contexts": [item]} for item in contexts] if individual else [params]
    rendered: list[tuple[str, bytes]] = []
    total_bytes = 0
    for path, payload in zip(planned, payloads, strict=True):
        pdf = _render(payload)
        total_bytes += len(pdf)
        if total_bytes > 100 * 1024 * 1024:
            raise ValueError("El lote de PDFs supera 100 MiB; divide los registros en lotes más pequeños")
        rendered.append((path, pdf))
    if template_profile(params["template_kind"], params["template_id"])["version"] != params.get("template_version"):
        return {"ready": False, "reason": "La plantilla cambió; vuelve a revisar el lote"}
    for path, pdf in rendered:
        destination = Path(path)
        if destination.is_symlink() or any(parent.is_symlink() for parent in destination.parents):
            raise ValueError("El archivo de salida no puede contener enlaces simbólicos")
        if destination.exists():
            if destination.read_bytes() == pdf:
                continue
            raise ValueError(f"El archivo {destination.name} ya existe con otro contenido; cambia el nombre del PDF")
    created: list[tuple[Path, bytes]] = []
    try:
        for path, pdf in rendered:
            if not Path(path).exists():
                with atomic_output_file(path, extension=".pdf") as target:
                    target.tmp_path.write_bytes(pdf)
                created.append((Path(path), pdf))
    except Exception:
        for destination, content in created:
            if destination.is_file() and destination.read_bytes() == content:
                destination.unlink()
        raise
    return {"ready": True, "saved_path": planned[0], "saved_paths": planned,
            "filename": Path(planned[0]).name, "count": len(planned)}
