from __future__ import annotations

import json
import math
from typing import TYPE_CHECKING

from backend.core.integrations.types import JsonObject

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore

TYPES = frozenset({"choice", "form", "table", "page"})
MAX_PROPS_BYTES = 200 * 1024
TOOL_SPECS: list[JsonObject] = [{
    "name": "panel_show", "module": "documents", "gated": False,
    "description": (
        "Muestra un panel dentro del chat. Para choice o form termina el turno y espera el mensaje del usuario con [panel:<id>]. "
        "type=choice: props {prompt, options:[string]}. type=form: props {title?, submit_label?, "
        "fields:[{name, label, type: text|number|textarea|select|checkbox, options?, required?}]}. type=table: props "
        "{title?, columns:[string|{name,type,unit?}], rows:[[string|number|null]], source?, footnote?, totals?, sample?}. "
        "En vez de rows usa spreadsheet_path o result_call_id de file_read. chart:{type,label,value} usa índices desde 0. "
        "En form usa nombres únicos, required solo si es necesario y submit_label para indicar el siguiente paso. "
        "Actualiza con panel_id y expected_revision. "
        "Para páginas usa page_create. Ejemplo: type=choice, props={prompt: \"¿Formato?\", options: [\"PDF\", \"DOCX\"]}."
    ),
    "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
        "type": {"type": "string", "enum": ["choice", "form", "table"], "description": "Tipo de panel"},
        "panel_id": {"type": "string", "description": "ID del panel a actualizar"},
        "expected_revision": {"type": "integer", "minimum": 1, "description": "Revisión leída antes del cambio"},
        "props": {"type": "object", "description": "Contenido según type, hasta 200 KiB de JSON",
                  "additionalProperties": False, "properties": {
            "prompt": {"type": "string", "description": "Pregunta de elección"},
            "options": {"type": "array", "items": {"type": "string"}, "description": "Opciones de elección"},
            "title": {"type": "string", "description": "Título del panel"},
            "submit_label": {"type": "string", "description": "Texto del botón de envío"},
            "fields": {"type": "array", "description": "Campos del formulario", "items": {
                "type": "object", "additionalProperties": False, "properties": {
                    "name": {"type": "string", "description": "Clave del campo"},
                    "label": {"type": "string", "description": "Etiqueta visible"},
                    "type": {"type": "string", "description": "Control de entrada",
                             "enum": ["text", "number", "textarea", "select", "checkbox"]},
                    "options": {"type": "array", "items": {"type": "string"}, "description": "Opciones"},
                    "required": {"type": "boolean", "description": "Campo obligatorio"},
                }, "required": ["name", "label"]}},
            "columns": {"type": "array", "minItems": 1, "description": "Encabezados de la tabla",
                        "items": {"type": ["string", "object"], "additionalProperties": False,
                                  "required": ["name", "type"], "properties": {
                "name": {"type": "string", "description": "Nombre de columna"},
                "unit": {"type": "string", "description": "Unidad de medida"},
                "type": {"type": "string", "description": "Formato de celda",
                         "enum": ["text", "number", "date", "currency", "link"]}}}},
            "rows": {"type": "array", "description": "Filas según el orden de columnas",
                     "items": {"type": "array", "items": {"type": ["string", "number", "null"]}}},
            "source": {"type": "string", "description": "Origen de los datos"},
            "footnote": {"type": "string", "description": "Nota al pie"},
            "sample": {"type": "boolean", "description": "Indica datos de muestra"},
            "totals": {"type": "array", "description": "Totales por columna", "items": {"type": ["string", "number", "null"]}},
            "spreadsheet_path": {"type": "string", "description": "Ruta de hoja en lugar de filas"},
            "result_call_id": {"type": "string", "description": "Llamada a file_read en lugar de filas"},
            "chart": {"type": "object", "description": "Gráfico de dos columnas", "additionalProperties": False,
                      "properties": {
                "label": {"type": "integer", "minimum": 0, "description": "Índice de etiquetas desde cero"},
                "value": {"type": "integer", "minimum": 0, "description": "Índice de valores desde cero"},
                "alt": {"type": "string", "description": "Descripción accesible del gráfico"},
                "valueLabels": {"type": "boolean", "description": "Etiquetar los valores del gráfico"},
                "order": {"type": "string", "enum": ["asc", "desc"], "description": "Orden por valor"},
                "type": {"type": "string", "description": "Clase de gráfico", "enum": ["bar", "line", "pie"]}
            }, "required": ["label", "value"]},
        }},
    }, "required": ["type", "props"]},
}]


def validate(panel: object) -> JsonObject:
    if not isinstance(panel, dict) or panel.get("type") not in TYPES or not isinstance(panel.get("props"), dict):
        raise ValueError("El panel necesita type (choice, form, table o page) y props como objeto")
    if _size(panel["props"]) > MAX_PROPS_BYTES:
        raise ValueError("Las props del panel superan 200 KiB")
    return _validated_content(panel)


def _validated_content(panel: JsonObject) -> JsonObject:
    if panel["type"] == "table":
        _validate_table(panel["props"])
    return {key: panel[key] for key in ("type", "props", "panel_id", "expected_revision") if key in panel}


def _size(value: object) -> int:
    return len(json.dumps(value, ensure_ascii=False, allow_nan=False).encode("utf-8"))


def _name(column: object) -> object:
    if isinstance(column, dict) and column.get("type") in ("text", "number", "date", "currency", "link"):
        if not isinstance(column.get("unit", ""), str) or not column.get("name"):
            raise ValueError("Indica un nombre y una unidad válidos")
        return column.get("name")
    return column


def _validate_table(props: JsonObject) -> None:
    cols = props.get("columns")
    rows = props.get("rows")
    if not isinstance(cols, list) or not cols or any(not isinstance(_name(col), str) for col in cols):
        raise ValueError("Indica columnas válidas")
    if not isinstance(rows, list):
        raise ValueError("La tabla necesita filas")
    for row in [*rows, props.get("totals", [None] * len(cols))]:
        if not isinstance(row, list) or len(row) != len(cols) or any(isinstance(v, (list, dict, bool)) for v in row):
            raise ValueError("Cada fila debe coincidir con las columnas")
    if "chart" in props:
        chart = props["chart"]
        if not isinstance(chart, dict) or any(type(chart.get(k)) is not int or not 0 <= chart[k] < len(cols)
                                              for k in ("label", "value")):
            raise ValueError("Indica índices de columnas válidos para el gráfico")
        if chart.get("type", "bar") not in ("bar", "line", "pie") or chart.get("order", "asc") not in ("asc", "desc"):
            raise ValueError("Indica un tipo y orden válidos para el gráfico")


def _fit_rows(props: JsonObject, records: list[JsonObject]) -> None:
    columns = props["columns"]
    rows: list[list[object]] = []
    props["rows"] = rows
    budget = MAX_PROPS_BYTES - _size({**props, "sample": True})
    for record in records:
        row = [_value(record.get(str(_name(col))), col) for col in columns]
        budget -= _size(row) + 2
        if budget < 0:
            if not rows:
                raise ValueError("La primera fila supera el límite del panel, selecciona menos columnas")
            props["sample"] = True
            break
        rows.append(row)


def _records(props: JsonObject, store: AgentStore, session_id: str) -> list[JsonObject]:
    from backend.core.agent import computer_files, documents

    if "spreadsheet_path" in props:
        path = computer_files.resolve(props.pop("spreadsheet_path"), store.grants_for(session_id),
                                      store.workspace_dir(session_id))
        if path.suffix.lower() not in (".csv", ".xls", ".xlsx", ".xlsm") or path.stat().st_size > 20 * 1024**2:
            raise ValueError("Usa un CSV o Excel de hasta 20 MiB")
        props.setdefault("source", path.name)
        rows = documents._sheet_rows(path)
        if len(rows) >= 5000:
            props["sample"] = True
        return rows
    record = store.get_dispatch(session_id, props.pop("result_call_id"))
    if not record or record["status"] != "succeeded" or record["method"] != "file_read":
        raise ValueError("Usa una lectura completada en esta conversación")
    result = store.result_output(session_id, record["op_id"]) if record.get("result_ref") else record["result"]
    data = json.loads(result)
    if not isinstance(data, dict) or data.get("kind") != "spreadsheet":
        raise ValueError("Este resultado no contiene filas")
    props.setdefault("source", record["call_id"])
    if data["total_rows"] > len(data["rows"]):
        props["sample"] = True
    return list(data["rows"])


def _value(value: object, column: object) -> object:
    if value is None or value == "":
        return None
    if isinstance(column, dict) and column.get("type") in ("number", "currency"):
        try:
            number = float(str(value))
        except ValueError as exc:
            raise ValueError(f"Se esperaba un número en la columna {_name(column)}") from exc
        if not math.isfinite(number):
            raise ValueError("El valor numérico no es finito")
        return number
    return value if type(value) in (float, int) else str(value)


def prepare(args: JsonObject, store: AgentStore, session_id: str) -> JsonObject:
    props = dict(args.get("props") or {})
    if args["type"] != "table":
        return validate(args)
    if not {"spreadsheet_path", "result_call_id"}.intersection(props):
        validated = validate(args)
        columns = props["columns"]
        if any(isinstance(col, dict) for col in columns):
            props["rows"] = [[_value(val, col) for val, col in zip(row, columns, strict=True)] for row in props["rows"]]
            validated["props"] = props
        return validated
    if len({"spreadsheet_path", "result_call_id", "rows"}.intersection(props)) != 1:
        raise ValueError("Usa solo un origen de filas")
    records = _records(props, store, session_id)
    columns = props.setdefault("columns", list(dict.fromkeys(key for row in records for key in row)))
    _validate_table({**props, "rows": []})
    if records and any(not any(_name(col) in row for row in records) for col in columns):
        raise ValueError("La columna solicitada no existe")
    _fit_rows(props, records)
    return validate({**args, "props": props})


def revise(items: JsonObject, item: JsonObject) -> JsonObject:
    target = item.pop("panel_id", None)
    expected = item.pop("expected_revision", None)
    if item["type"] == "page":
        target = next((key for key, old in items.items() if old["session_id"] == item["session_id"]
                       and old["type"] == "page" and old["props"]["artifact_id"] == item["props"]["artifact_id"]), None)
    if target is None:
        if expected is not None:
            raise ValueError("Falta panel_id")
        return dict(item, revision=1)
    old = items.get(target)
    if not old or any(old[k] != item[k] for k in ("type", "session_id", "status")):
        raise ValueError("El panel no está disponible")
    revision = old.get("revision", 1)
    if expected is not None and expected != revision:
        raise ValueError("El panel cambió, vuelve a leerlo")
    history = [*old.get("history", []), {"revision": revision, "props": old["props"]}]
    return dict(item, id=target, revision=revision + 1, history=history)


def is_dismissal(panel: JsonObject, response: object) -> bool:
    return panel["type"] in ("choice", "form") and isinstance(response, dict) and response.get("dismissed") is True


def response_message(panel: JsonObject, response: object) -> str:
    if is_dismissal(panel, response):
        return f"[panel:{panel['id']}] El usuario omitió el panel sin responder."
    if panel["type"] == "choice":
        if not isinstance(response, dict) or not isinstance(response.get("choice"), str) or not response["choice"].strip():
            raise ValueError("Elige una opción")
        return f"[panel:{panel['id']}] Opción elegida: {response['choice']}"
    if panel["type"] == "form":
        values = response.get("values") if isinstance(response, dict) else None
        if not isinstance(values, dict) or any(not isinstance(key, str) for key in values):
            raise ValueError("El formulario necesita valores")
        lines = [f"- {key}: {json.dumps(value, ensure_ascii=False) if not isinstance(value, str) else value}"
                 for key, value in values.items()]
        return "\n".join([f"[panel:{panel['id']}] Formulario enviado:", *lines])
    raise ValueError("Este panel no admite respuestas")
