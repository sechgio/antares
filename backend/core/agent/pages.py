from __future__ import annotations

import csv
import hashlib
import html
import json
import uuid
from typing import TYPE_CHECKING

from backend.core.agent import artifact_versions, computer_files, drafts
from backend.core.integrations.types import JsonObject

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore

MIME = "application/vnd.antares.page+json"
MAX_BYTES = 5 * 1024 * 1024
_LEGACY_DESIGN_SCRIPTS = frozenset({
    "2b6e9a3aa3fa8f3edb5f3ccafca87ba9c98ce7a23c8a29ce3f56e722559a723c",
    "28e1550b676022f84e02dcc20e2c8387543e5fdafde7d74711c62a733c1dda78",
})
TOOL_SPECS: list[JsonObject] = [{
    "name": "page_create", "module": "documents", "gated": False,
    "description": (
        "Crea una página interactiva como borrador de esta conversación, con tarjeta para abrirla. "
        "Para documentos editables usa markdown en lugar de html y script. "
        "html contiene marcado/estilos y script JavaScript con addEventListener; no hay red, imports, Node ni bridge. "
        "AntaresPage.data contiene data; AntaresPage.rows/columns contienen TODAS las filas/columnas de spreadsheet_path "
        "(Excel/CSV autorizado), no la muestra de file_read. Calcula indicadores, gráficos y tabla desde las mismas filas filtradas. "
        "Usa AntaresPage.chart(elemento, {type:bar|line|pie,title,labels,series}) o AntaresPage.diagram(elemento, fuente); "
        "Vuelve a llamar chart en el mismo elemento al filtrar. diagram admite update(fuente) y <pre class=\"pele-diagram\"> automático. "
        "En cada page-section usa page-section-head, page-chart-grid con un div.page-chart por gráfico y altura automática. "
        "Para el resumen usa .page-metrics con un hijo .page-metric por indicador, etiqueta breve y valor en strong. "
        "Conserva la cuadrícula adaptable sin imponer anchos mínimos a las tarjetas. "
        "Pon una sola leyenda por gráfico y las tablas en div.page-table con td.num. Emplea page-segmented con aria-pressed. "
        "Si un filtro deja cero filas, muestra un mensaje donde irían el gráfico y la tabla y permite restablecerlo. "
        "Usa grid/flex para el contenido, sin absolute/fixed ni alturas fijas en gráficos o filas. Usa variables --page-* del tema. "
        "Para modificar una página usa artifact_id y expected_revision de artifacts_list; conserva su identidad."
    ),
    "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
        "title": {"type": "string", "minLength": 1, "maxLength": 160},
        "markdown": {"type": "string", "maxLength": 80000},
        "summary": {"type": "string", "maxLength": 220, "description": "Una línea con el resultado de la página"},
        "html": {"type": "string", "minLength": 1, "maxLength": 500000},
        "script": {"type": "string", "maxLength": 500000},
        "data": {"type": "object"},
        "spreadsheet_path": {"type": "string"},
        "artifact_id": {"type": "string"},
        "expected_revision": {"type": "string"},
    }, "required": ["title"]},
}, {
    "name": "living_ui_render", "module": "documents", "gated": False,
    "description": (
        "Tarjeta interactiva bajo la respuesta, máximo dos por turno. HTML y script separados, sin red ni imports. "
        "Usa controles con label y addEventListener. Lee AntaresPage.state al iniciar y llama AntaresPage.setState(objeto) "
        "con todo el estado JSON tras cada cambio (16 KiB). AntaresPage.data contiene data y rows/columns la hoja autorizada. "
        "Usa AntaresPage.chart(elemento,{type,title,labels,series}), canvas o WebGL. Máximo 256 KiB o 1 MiB con hoja. "
        "Marca demo para datos de ejemplo. allow_send habilita el envío manual confirmado del estado (8 KiB)."
    ),
    "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
        "title": {"type": "string", "minLength": 1, "maxLength": 160},
        "html": {"type": "string", "minLength": 1, "maxLength": 500000},
        "script": {"type": "string", "minLength": 1, "maxLength": 500000},
        "data": {"type": "object"},
        "spreadsheet_path": {"type": "string", "minLength": 1},
        "demo": {"type": "boolean"},
        "allow_send": {"type": "boolean"},
    }, "required": ["title", "html", "script"]},
}]


def is_design(page: JsonObject) -> bool:
    from backend.core.agent.design_canvas import _SCRIPT

    data = page.get("data")
    canvas = data.get("design_canvas") if isinstance(data, dict) else None
    script = page.get("script")
    return isinstance(canvas, dict) and canvas.get("version") == 1 and isinstance(script, str) and (
        script == _SCRIPT or hashlib.sha256(script.encode()).hexdigest() in _LEGACY_DESIGN_SCRIPTS
    )


def artifact_response(page: JsonObject, name: str, digest: str, *, current: bool) -> JsonObject:
    from backend.core.agent.design_canvas import _SCRIPT

    response: JsonObject = {"page": page, "name": name, "sha256": digest}
    if is_design(page):
        response.update(page={**page, "script": _SCRIPT}, design_current=current)
    return response


def save_design_adjustments(store: AgentStore, session_id: str, params: JsonObject, page: JsonObject) -> JsonObject:
    from backend.core.agent.design_canvas import MAX_BOARDS, write

    if not is_design(page):
        raise ValueError("Solo puedes guardar ajustes en un lienzo de diseño")
    changes = params.get("adjustments")
    if not isinstance(changes, dict) or not 0 < len(changes) <= MAX_BOARDS:
        raise ValueError("Indica los ajustes de al menos un artboard")
    boards = {board["id"]: board for board in page["data"]["design_canvas"]["boards"]}
    updates = []
    for board_id, values in changes.items():
        props = boards.get(board_id, {}).get("props", {})
        if not isinstance(values, dict) or not values or values.keys() - props.keys():
            raise ValueError(f"El artboard {board_id} contiene ajustes desconocidos")
        updated = {name: {**prop, "default": values.get(name, prop["default"])} for name, prop in props.items()}
        if any(value != props[name]["default"] or type(value) is not type(props[name]["default"]) for name, value in values.items()):
            updates.append({"id": board_id, "props": updated})
    if not updates:
        return {"sha256": params["sha256"]}
    result = write({"artifact_id": params["artifact_id"], "expected_revision": params["sha256"], "boards": updates},
                   store, session_id)
    return {"sha256": result["artifact"]["template_revision"]}


def _page_input(params: JsonObject, living: bool) -> JsonObject:
    if "markdown" in params:
        body = params["markdown"]
        if living or not isinstance(body, str) or not body.strip() or len(body) > 80000:
            raise ValueError("El documento necesita Markdown de hasta 80 000 caracteres")
        params = dict(params, html=f'<pre style="white-space:pre-wrap">{html.escape(body)}</pre>', script="")
    for key, limit in (("title", 160), ("html", 500000), ("script", 500000)):
        value = params.get(key)
        if not isinstance(value, str) or len(value) > limit or (key != "script" and not value.strip()):
            raise ValueError(f"La página necesita {key} válido (máximo {limit} caracteres)")
    if not isinstance(params.get("data", {}), dict):
        raise ValueError("Los datos de la página deben ser un objeto JSON")
    if living:
        _validate_card(params)
    return params


def create(params: JsonObject, store: AgentStore, session_id: str, *, living: bool = False) -> JsonObject:
    params = _page_input(params, living)
    existing = None
    if params.get("artifact_id") is not None:
        existing = next((item for item in store.artifacts_for(session_id)
                         if item["id"] == params["artifact_id"] and item.get("kind") == "page"), None)
        if existing is None:
            raise ValueError("La página no pertenece a esta conversación")
        if params.get("expected_revision") != existing["template_revision"]:
            raise ValueError("La página cambió; lee artifacts_list antes de actualizarla")
    elif params.get("expected_revision") is not None:
        raise ValueError("Indica artifact_id para actualizar una página")
    previous: JsonObject = {}
    if existing:
        from backend.core.agent import artifacts

        previous = artifacts.action(store, session_id, {"artifact_id": existing["id"], "action": "file"})["page"]
    rows: list[JsonObject] = previous.get("rows", [])
    if params.get("spreadsheet_path") is not None:
        source = computer_files.resolve(params["spreadsheet_path"], store.grants_for(session_id),
                                        store.workspace_dir(session_id))
        if not source.is_file() or source.stat().st_size > 100 * 1024 * 1024:
            raise ValueError("La hoja no está disponible o supera 100 MiB")
        if source.suffix.lower() == ".csv":
            from backend.utils.text_decoding import sniff_csv

            encoding, delimiter = sniff_csv(source)
            with source.open(encoding=encoding, newline="") as stream:
                rows = [dict(row) for row in csv.DictReader(stream, delimiter=delimiter) if any(row.values())]
        elif source.suffix.lower() in {".xlsx", ".xlsm", ".xls"}:
            from backend.core.panel_aviso_corte import parse_excel_bytes

            rows = [dict(row) for row in parse_excel_bytes(source.read_bytes(), source.name).rows]
        else:
            raise ValueError("La página admite datos de Excel o CSV")
    columns = list(dict.fromkeys(key for row in rows for key in row))
    payload = {"version": 1, "title": params["title"].strip(), "html": params["html"],
               "script": params["script"], "data": params.get("data", previous.get("data", {})),
               "rows": rows, "columns": columns}
    if "markdown" in params:
        payload["markdown"] = params["markdown"]
    if isinstance(params.get("summary"), str):
        payload["summary"] = " ".join(params["summary"].split())[:220]
    if living:
        payload["living_ui"] = _card_options(params, payload)
    return _write(payload, store, session_id, existing)


def _validate_card(params: JsonObject) -> None:
    if params.keys() - TOOL_SPECS[1]["inputSchema"]["properties"].keys() or not params["script"].strip():
        raise ValueError("La tarjeta necesita un script y parámetros válidos")
    for flag in ("demo", "allow_send"):
        if not isinstance(params.get(flag, False), bool):
            raise ValueError(f"{flag} debe ser booleano")
    if "spreadsheet_path" in params and (not isinstance(params["spreadsheet_path"], str)
                                         or not params["spreadsheet_path"].strip()):
        raise ValueError("Indica una hoja autorizada")


def _card_options(params: JsonObject, payload: JsonObject) -> JsonObject:
    sheet = params.get("spreadsheet_path") is not None
    data = {"data": payload["data"], "rows": payload["rows"], "columns": payload["columns"]} if sheet else payload["data"]
    size = len(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
    size += len(params["html"].encode()) + len(params["script"].encode())
    if size > (1024 if sheet else 256) * 1024:
        budget = "1 MiB" if sheet else "256 KiB"
        raise ValueError(f"La tarjeta supera {budget} de HTML, script y datos")
    return {flag: params.get(flag, False) for flag in ("demo", "allow_send")}


def open_card_or_page(store: AgentStore, session_id: str, params: JsonObject, page: JsonObject, file: JsonObject) -> JsonObject:
    if params["action"] == "save_living_ui" or "panel_id" in params:
        page = living_state(store, session_id, params, page, file["sha256"])
        if params["action"] == "save_living_ui":
            return save_snapshot(store, session_id, page)
    return {**artifact_response(page, file["name"], file["sha256"], current=True), "size": file.get("size")}


def living_state(store: AgentStore, session_id: str, params: JsonObject, page: JsonObject, digest: str) -> JsonObject:
    panel = next((p for p in store.panels_for(session_id) if p["id"] == params.get("panel_id")), None)
    props = panel["props"] if panel and panel["type"] == "page" else {}
    if (not page.get("living_ui") or page["living_ui"] != props.get("living_ui")
            or props.get("artifact_id") != params["artifact_id"] or props.get("sha256") != digest
            or params.get("sha256") != digest):
        raise ValueError("La tarjeta no pertenece a esta conversación o cambió de versión")
    raw = params.get("state_json", "{}")
    if not isinstance(raw, str) or len(raw.encode()) > 16384:
        raise ValueError("El estado de la tarjeta supera 16 KiB")
    state = json.loads(raw)
    if not isinstance(state, dict):
        raise ValueError("El estado de la tarjeta debe ser un objeto JSON")
    json.dumps(state, allow_nan=False)
    return {**page, "initial_state": state}


def save_snapshot(store: AgentStore, session_id: str, page: JsonObject) -> JsonObject:
    snapshot = {**page, "title": f"{page['title']} (copia)", "living_ui": {**page["living_ui"], "allow_send": False}}
    return {"artifact": _write(snapshot, store, session_id)["artifact"]}


def _write(payload: JsonObject, store: AgentStore, session_id: str, existing: JsonObject | None = None) -> JsonObject:
    content = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
    if len(content) > MAX_BYTES:
        raise ValueError("La página supera 5 MiB; reduce los datos o el código, sin omitir filas silenciosamente")
    digest = hashlib.sha256(content).hexdigest()
    root = store.drafts_dir(session_id)
    root.mkdir(parents=True, exist_ok=True)
    target = root / f"{uuid.uuid4().hex}.page.json"
    if drafts.inside(root, str(target)) is None:
        raise ValueError("El destino de la página no es seguro")
    artifact = {"id": existing["id"] if existing else uuid.uuid4().hex, "kind": "page", "family": "page",
                "title": payload["title"], "template_id": "page", "template_revision": digest,
                "files": [{"path": str(target), "name": f"{payload['title']}.html", "sha256": digest,
                           "mime": MIME, "size": len(content)}]}
    if "initial_state" in payload:
        artifact["living_snapshot"] = True
    output_stream = target.open("xb")
    with artifact_versions.pending_files([target]):
        with output_stream:
            output_stream.write(content)
        saved = store.add_artifact(session_id, artifact,
                                   expected_revision=existing["template_revision"] if existing else None)
    props = {"artifact_id": saved["id"], "sha256": digest, "title": payload["title"]}
    if "living_ui" in payload:
        props["living_ui"] = payload["living_ui"]
    return {"artifact": saved, "row_count": len(payload["rows"]), "columns": payload["columns"],
            "panel": {"type": "page", "props": props}}
