from __future__ import annotations

from typing import TYPE_CHECKING

from backend.core.design import canvas as canvas_module
from backend.core.design import layer_ops, layers
from backend.core.design.canvas import BOARD_GAP_X, BOARD_NAME, LAYER_ID, MAX_BOARDS, NOTE_FILLS, NOTE_ID
from backend.core.integrations.types import JsonObject
from backend.ipc_protocol import send_notification

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore

CHANGED = "design.canvas_changed"
_MAX_EDITS = 40
_MAX_REVIEW_SESSIONS = 1_000
_CANVAS_PROMPT = """\
Eres un diseñador de producto. Produces lienzos de diseño con la herramienta `create_canvas`.

Un lienzo son artboards dispuestos en una superficie con zoom. Una persona los edita
después a mano: selecciona elementos, cambia estilos en el panel y reescribe textos.

## Cada artboard

Un fragmento HTML, no una página completa:

```html
<style>
:host { background: #ffffff; color: #14161a; font-family: Inter, system-ui, sans-serif }
a { color: #1240e0 }
</style>
<div style="height: 100%; box-sizing: border-box; padding: 40px; display: flex; flex-direction: column; gap: 16px">
<h1 style="margin: 0; font-size: 40px; line-height: 1.05">Arc reading lamp</h1>
<p style="margin: 0; font-size: 16px">A warm 2700 K lamp for late chapters.</p>
<a href="Plans.html" style="font-weight: 600">See the plans</a>
</div>
```

- Los estilos que una persona deba poder cambiar van **en línea** en el elemento.
  El bloque `<style>` es solo para lo básico: `:host` (fondo, color y fuente del
  artboard) y el color de los enlaces.
- Escribe el texto como texto literal, para que se pueda reescribir en su sitio.
- Sin scripts: no se ejecutan. Los artboards son estáticos.
- Un `<a href="Otro.html">` a otro artboard se sigue en Play: un conjunto de
  artboards enlazados es un prototipo navegable.
- Imágenes: solo SVG en línea o `data:`; nada de URLs externas.
- Fuentes: un `<link rel="stylesheet">` de Google Fonts al principio del fragmento.
- Nombres de archivo: letras, dígitos, `-` y `_`, terminados en `.html`.
- Tamaños: móvil 390x844, escritorio 1280x800, diapositiva 1280x720.

## Calidad

- Sin relleno ni cifras inventadas: usa marcadores como [TU PRECIO].
- Contraste 4.5:1, botones y campos reales, 1-3 tipografías y 0-2 acentos acordes al tema.
- Sin emoji ni degradados genéricos.
"""

_METHOD = """
## Método

1. **Brief antes de la primera escritura.** Publica en el chat: los moods que valoraste, el elegido
   y por qué no es el primero que se te ocurrió, una escena con una paleta de 5-6 colores (rol y
   objeto de la escena del que sale cada uno), tipografía, espaciado y dirección. El fondo es blanco,
   negro o un neutro que la escena justifique; un acento saturado sobre fondo teñido no funciona.
2. **Construye por partes.** Crea el artboard con un esqueleto y añade cada sección con
   `design_layers_edit` (`insert_html`, un grupo visual por operación: unos 12 elementos). Lo que se
   repite se hace con `duplicate` y luego `set_text` sobre los ids que devuelve. Para retocar, lee el
   árbol con `design_layers_read` y edita por id; no reescribas el artboard entero.
3. **Revisa después de cada sección.** Haz `design_board_screenshot` del artboard (o de una capa con
   `id`, scale 2 para texto pequeño) y comprueba: espaciado (también alturas de fila que siguen al
   contenido), tipografía (últimas líneas cortas, viudas), contraste, color frente al brief, columnas
   alineadas, que nada se salga ni queden cajas vacías, y que las secciones no sean todas iguales.
   Resume la revisión en una línea y envíala como `verdict` en la siguiente escritura; después
   corrige lo que encontraste. Empezar de cero es el último recurso.
4. **Ajusta el alto.** Los artboards no crecen solos. Cada escritura devuelve `fit` con el alto real
   del contenido; si trae `warning` (contenido recortado o hueco abajo), fija `h` con `design_board_write`.

## Gusto

- Contención: jerarquía por tamaño y peso del texto, espaciado deliberado, contraste de escala.
- La información va sobre superficies, no en tarjetas dentro de tarjetas.
- `text-wrap: balance` en titulares y `pretty` en párrafos.
- Un acento saturado en dos sitios como mucho por pantalla.
- Sin secciones de relleno: ni cifras inventadas, ni muros de logos, ni testimonios que nadie pidió.
- Nada de cajas vacías como marcador de imagen ni iconos solitarios centrados en un panel vacío.
"""
_GUIDE = (
    _CANVAS_PROMPT.replace(
        "Produces lienzos de diseño con la herramienta `create_canvas`.",
        "Diseñas en el lienzo del proyecto de Design abierto junto a esta conversación.",
    )
    + _METHOD
)
_REVIEW_REMINDER = (
    "Revisa la captura con la lista del método (espaciado, tipografía, contraste, color, columnas, ajuste, "
    "variedad) y envía una línea de veredicto como verdict en la próxima escritura."
)
_VERDICT_MISSING = (
    "Escribiste sin verdict después de una captura: resume la revisión en una línea y envíala como verdict "
    "en la próxima escritura."
)
_reviews_owed: dict[str, bool] = {}

_NAME = {"type": "string", "pattern": BOARD_NAME.pattern, "description": "Archivo del artboard, p. ej. Home.html"}
_LAYER_ID = {"type": "string", "pattern": LAYER_ID.pattern}
_VERDICT = {
    "type": "string",
    "maxLength": 400,
    "description": "Una línea con el resultado de la última revisión por captura (no se guarda).",
}
_OPERATION = {
    "type": "object",
    "additionalProperties": False,
    "required": ["op"],
    "properties": {
        "op": {"type": "string", "enum": list(layer_ops.OPERATION_NAMES)},
        "id": {**_LAYER_ID, "description": "Capa sobre la que actúa (todas menos insert_html)"},
        "parent_id": {**_LAYER_ID, "description": "Contenedor de destino; sin él, la raíz del artboard"},
        "before_id": {**_LAYER_ID, "description": "Hermano antes del que se coloca; sin él, al final"},
        "text": {"type": "string", "description": "set_text: texto literal que sustituye al de la capa"},
        "styles": {
            "type": "object",
            "description": "set_styles: propiedades CSS en línea; null o '' borra la propiedad",
            "additionalProperties": {"type": ["string", "number", "null"]},
        },
        "attributes": {
            "type": "object",
            "description": "set_attributes: atributos HTML; null borra el atributo",
            "additionalProperties": {"type": ["string", "null"]},
        },
        "html": {"type": "string", "description": "insert_html y replace_html: fragmento con estilos en línea"},
    },
}
TOOL_SPECS: list[JsonObject] = [
    {
        "name": "design_project_read",
        "module": "design",
        "gated": False,
        "description": (
            "Design · design_project_read (solo lectura): lee el lienzo del proyecto de Design de esta conversación: "
            "título, revisión, notas y artboards con nombre, título, posición y tamaño. boards devuelve también el HTML "
            "de esos artboards. guide=true añade la guía de diseño; léela antes de crear el primer artboard. "
            "selection es lo que la persona tiene seleccionado ahora (artboard, selector CSS del elemento, su "
            'texto e id de capa si lo tiene); cuando diga "esto" o "este", se refiere a ello. Las imágenes subidas aparecen en el HTML como '
            "img/<hash>.<ext>: conserva esas referencias tal cual y no inventes otras."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "boards": {"type": "array", "maxItems": MAX_BOARDS, "items": _NAME},
                "guide": {"type": "boolean"},
            },
        },
    },
    {
        "name": "design_board_write",
        "module": "design",
        "gated": False,
        "description": (
            "Design · design_board_write (lienzo del proyecto, con historial de versiones): crea un artboard o "
            "reemplaza el existente con ese nombre. html es un fragmento (no una página completa) con estilos en "
            'línea; <style> solo para :host y enlaces; sin scripts. Un <a href="Otro.html"> enlaza artboards en '
            "Reproducir. Lo que omitas de un artboard existente se conserva. Sin x/y, uno nuevo va a la derecha. "
            "Tamaños: móvil 390x844, escritorio 1280x800, diapositiva 1280x720."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["name"],
            "properties": {
                "name": _NAME,
                "title": {"type": "string", "maxLength": 120},
                "w": {"type": "integer", "minimum": 40, "maximum": 8000},
                "h": {"type": "integer", "minimum": 40, "maximum": 8000},
                "x": {"type": "integer"},
                "y": {"type": "integer"},
                "html": {"type": "string", "minLength": 1, "maxLength": canvas_module.MAX_BOARD_HTML},
                "verdict": _VERDICT,
            },
        },
    },
    {
        "name": "design_board_edit",
        "module": "design",
        "gated": False,
        "description": (
            "Design · design_board_edit (lienzo del proyecto, con historial de versiones): cambia partes del HTML de "
            "un artboard. Cada find debe aparecer exactamente una vez en el HTML actual; lee el artboard con "
            "design_project_read antes de editarlo, porque la persona también lo edita a mano."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["name", "edits"],
            "properties": {
                "name": _NAME,
                "edits": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": _MAX_EDITS,
                    "items": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["find", "replace"],
                        "properties": {"find": {"type": "string", "minLength": 1}, "replace": {"type": "string"}},
                    },
                },
                "verdict": _VERDICT,
            },
        },
    },
    {
        "name": "design_layers_read",
        "module": "design",
        "gated": False,
        "description": (
            "Design · design_layers_read (lectura; asigna ids a las capas que no lo tengan): devuelve el árbol de "
            "capas de un artboard, una línea por capa con etiqueta, id, nombre y texto. id lee solo esa rama y depth "
            "limita la profundidad (por defecto 6). find busca capas por texto y/o etiqueta y devuelve sus ids. Úsala "
            "antes de design_layers_edit; un SVG en línea es una sola capa."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["name"],
            "properties": {
                "name": _NAME,
                "id": _LAYER_ID,
                "depth": {"type": "integer", "minimum": 1, "maximum": 20},
                "find": {
                    "type": "object",
                    "additionalProperties": False,
                    "properties": {
                        "text": {"type": "string", "maxLength": 200},
                        "tag": {"type": "string", "maxLength": 20},
                        "limit": {"type": "integer", "minimum": 1, "maximum": layers.MAX_FIND},
                    },
                },
            },
        },
    },
    {
        "name": "design_layers_edit",
        "module": "design",
        "gated": False,
        "description": (
            "Design · design_layers_edit (lienzo del proyecto, con historial de versiones): aplica un lote atómico "
            f"de hasta {layer_ops.MAX_OPERATIONS} operaciones por id de capa: set_text, set_styles, set_attributes, "
            "insert_html, replace_html, delete, move y duplicate. Un grupo visual por insert_html (unos 12 "
            "elementos); para repetir, duplicate y luego set_text sobre los ids de text_layers. Las capas nuevas "
            "reciben id y se devuelven en created. Sin expected_revision se aplica sobre lo último, así que convive "
            "con las ediciones a mano. dropped lista lo que se descartó por seguridad."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["name", "operations"],
            "properties": {
                "name": _NAME,
                "operations": {"type": "array", "minItems": 1, "maxItems": layer_ops.MAX_OPERATIONS, "items": _OPERATION},
                "expected_revision": {"type": "integer", "minimum": 0},
                "verdict": _VERDICT,
            },
        },
    },
    {
        "name": "design_board_delete",
        "module": "design",
        "gated": False,
        "description": "Design · design_board_delete (lienzo del proyecto, con historial de versiones): elimina artboards.",
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["names"],
            "properties": {
                "names": {"type": "array", "minItems": 1, "maxItems": MAX_BOARDS, "items": _NAME},
            },
        },
    },
    {
        "name": "design_notes_write",
        "module": "design",
        "gated": False,
        "description": (
            "Design · design_notes_write (lienzo del proyecto, con historial de versiones): crea o cambia notas del "
            "lienzo. kind title1 rotula una fila de artboards (colócala 240 px por encima); sin kind es un post-it "
            "con decisiones o preguntas abiertas. remove quita notas por id."
        ),
        "inputSchema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "notes": {
                    "type": "array",
                    "maxItems": canvas_module.MAX_NOTES,
                    "items": {
                        "type": "object",
                        "additionalProperties": False,
                        "required": ["id", "text", "x", "y"],
                        "properties": {
                            "id": {"type": "string", "pattern": NOTE_ID.pattern},
                            "text": {"type": "string", "minLength": 1, "maxLength": canvas_module.MAX_NOTE_CHARS},
                            "kind": {"type": "string", "enum": ["title1"]},
                            "fill": {"type": "string", "enum": list(NOTE_FILLS)},
                            "x": {"type": "integer"},
                            "y": {"type": "integer"},
                            "w": {"type": "integer", "minimum": 40, "maximum": 4000},
                        },
                    },
                },
                "remove": {"type": "array", "items": {"type": "string"}},
            },
        },
    },
]
NAMES = frozenset(spec["name"] for spec in TOOL_SPECS)


def _canvas(session_id: str) -> JsonObject:
    found = canvas_module.get_canvas_store().find_by_session(session_id)
    if found is None:
        raise ValueError("Esta conversación no está abierta desde un proyecto de Design; abre el proyecto en Design")
    return found


def project_title(session_id: str) -> str | None:
    found = canvas_module.get_canvas_store().find_by_session(session_id)
    return str(found["title"]) if found else None


def _summary(canvas: JsonObject) -> JsonObject:
    boards = canvas["boards"]
    return {
        "title": canvas["title"],
        "revision": canvas["revision"],
        "boards": [
            {"name": name, **{key: value for key, value in boards[name].items() if key != "html"}}
            for name in canvas["order"]
        ],
        "notes": [{"id": note_id, **note} for note_id, note in canvas["notes"].items()],
    }


def read(args: JsonObject, _store: AgentStore, session_id: str) -> JsonObject:
    canvas = _canvas(session_id)
    out = _summary(canvas)
    selection = canvas_module.get_canvas_store().view(str(canvas["id"]))
    if selection is not None and selection["board"] in canvas["boards"]:
        layer_id = layers.resolve_path(str(canvas["boards"][selection["board"]]["html"]), str(selection.get("path") or ""))
        out["selection"] = {**selection, "id": layer_id} if layer_id else selection
    wanted = args.get("boards")
    if isinstance(wanted, list):
        missing = [name for name in wanted if name not in canvas["boards"]]
        if missing:
            raise ValueError(f"No existen esos artboards: {', '.join(map(str, missing))}")
        out["html"] = {name: canvas["boards"][name]["html"] for name in wanted}
    if args.get("guide") is True:
        out["guide"] = _GUIDE
    return out


def _write_board(draft: JsonObject, args: JsonObject) -> None:
    name = str(args["name"])
    boards = draft["boards"]
    current = boards.get(name)
    if current is None:
        if len(boards) >= MAX_BOARDS:
            raise ValueError(f"El lienzo ya tiene {MAX_BOARDS} artboards")
        if not isinstance(args.get("html"), str):
            raise ValueError("Un artboard nuevo necesita html")
        right = max((int(b["x"]) + int(b["w"]) + BOARD_GAP_X for b in boards.values()), default=0)
        current = {"x": right, "y": 0, "w": 640, "h": 400, "html": ""}
        boards[name] = current
        draft["order"].append(name)
    for key in ("title", "w", "h", "x", "y", "html"):
        if key in args:
            current[key] = args[key]


def _edit_board(draft: JsonObject, args: JsonObject) -> None:
    board = draft["boards"].get(str(args["name"]))
    if board is None:
        raise ValueError(f"No existe el artboard {args['name']}")
    html = str(board["html"])
    for index, edit in enumerate(args.get("edits") or []):
        find, replace = str(edit["find"]), str(edit["replace"])
        count = html.count(find)
        if count != 1:
            raise ValueError(
                f"El cambio {index + 1} encuentra su texto {count} veces; debe aparecer una sola vez. "
                "Vuelve a leer el artboard con design_project_read"
            )
        html = html.replace(find, replace, 1)
    board["html"] = html


def _delete_boards(draft: JsonObject, args: JsonObject) -> None:
    names = [str(name) for name in args.get("names") or []]
    missing = [name for name in names if name not in draft["boards"]]
    if missing:
        raise ValueError(f"No existen esos artboards: {', '.join(missing)}")
    for name in names:
        del draft["boards"][name]
    draft["order"] = [name for name in draft["order"] if name not in names]


def _write_notes(draft: JsonObject, args: JsonObject) -> None:
    for note_id in args.get("remove") or []:
        draft["notes"].pop(str(note_id), None)
    for note in args.get("notes") or []:
        note_id = str(note["id"])
        draft["notes"][note_id] = {key: value for key, value in note.items() if key != "id"}


_WRITERS = {
    "design_board_write": (_write_board, "Agente: artboard {name}"),
    "design_board_edit": (_edit_board, "Agente: editar {name}"),
    "design_board_delete": (_delete_boards, "Agente: eliminar artboards"),
    "design_notes_write": (_write_notes, "Agente: notas"),
}


def note_review_owed(session_id: str) -> None:
    _reviews_owed.pop(session_id, None)
    _reviews_owed[session_id] = True
    while len(_reviews_owed) > _MAX_REVIEW_SESSIONS:
        _reviews_owed.pop(next(iter(_reviews_owed)))


def _settle_review(session_id: str, args: JsonObject, out: JsonObject) -> JsonObject:
    owed = _reviews_owed.pop(session_id, False)
    if owed and not str(args.get("verdict") or "").strip():
        return {"notice": _VERDICT_MISSING, **out}
    return out


def _board(canvas: JsonObject, name: str) -> JsonObject:
    board = canvas["boards"].get(name)
    if not isinstance(board, dict):
        raise ValueError(f"No existe el artboard {name}")
    return board


_TOUCHING_OPS = frozenset({"set_text", "set_styles", "set_attributes", "move"})
_MAX_ACTIVITY_LAYERS = 200


def _publish(saved: JsonObject, board: str | None = None, layer_ids: list[str] | None = None) -> None:
    params: JsonObject = {"id": saved["id"], "revision": saved["revision"]}
    if board and board in saved["boards"]:
        params["board"] = board
        if layer_ids:
            params["layers"] = list(dict.fromkeys(layer_ids))[:_MAX_ACTIVITY_LAYERS]
    send_notification(CHANGED, params)


def write(name: str, args: JsonObject, _store: AgentStore, session_id: str) -> JsonObject:
    change, reason = _WRITERS[name]
    canvas = _canvas(session_id)
    saved = canvas_module.get_canvas_store().update(
        str(canvas["id"]), lambda draft: change(draft, args), reason.format(name=args.get("name", ""))
    )
    touched = str(args["name"]) if name in {"design_board_write", "design_board_edit"} else None
    _publish(saved, touched)
    return _settle_review(session_id, args, _summary(saved))


def read_layers(args: JsonObject, session_id: str) -> JsonObject:
    canvas = _canvas(session_id)
    name = str(args["name"])
    html = str(_board(canvas, name)["html"])
    stamped = layers.stamp(html)
    revision = canvas["revision"]
    if stamped != html:
        def assign(draft: JsonObject) -> None:
            board = _board(draft, name)
            board["html"] = layers.stamp(str(board["html"]))

        saved = canvas_module.get_canvas_store().update(str(canvas["id"]), assign, f"Agente: identificar capas de {name}")
        _publish(saved)
        stamped, revision = str(saved["boards"][name]["html"]), saved["revision"]
    out: JsonObject = {"name": name, "revision": revision}
    query = args.get("find")
    if isinstance(query, dict):
        out.update(layers.find(stamped, str(query.get("text") or ""), str(query.get("tag") or ""),
                               int(query.get("limit") or 30)))
        return out
    out["outline"] = layers.outline(stamped, str(args["id"]) if args.get("id") else None, int(args.get("depth") or 6))
    return out


def edit_layers(args: JsonObject, session_id: str) -> JsonObject:
    canvas = _canvas(session_id)
    name = str(args["name"])
    expected = args.get("expected_revision")
    if isinstance(expected, int) and expected != canvas["revision"]:
        raise ValueError(
            f"El lienzo cambió (revisión {canvas['revision']}, esperabas {expected}); vuelve a leer con "
            "design_layers_read o envía el lote sin expected_revision"
        )
    receipt: JsonObject = {}

    def change(draft: JsonObject) -> None:
        board = _board(draft, name)
        result = layer_ops.apply(str(board["html"]), list(args.get("operations") or []))
        if len(result["html"]) > canvas_module.MAX_BOARD_HTML:
            raise ValueError("El artboard superaría el tamaño máximo; divide el diseño en más artboards")
        board["html"] = result.pop("html")
        receipt.update(result)

    saved = canvas_module.get_canvas_store().update(str(canvas["id"]), change, f"Agente: editar capas de {name}")
    operations = list(args.get("operations") or [])
    touched = [str(op["id"]) for op in operations if op.get("op") in _TOUCHING_OPS and op.get("id")]
    _publish(saved, name, [*touched, *receipt["created"]])
    out: JsonObject = {"name": name, "revision": saved["revision"], "created": receipt["created"]}
    if receipt["duplicates"]:
        out["duplicates"] = receipt["duplicates"]
    if receipt["dropped"]:
        out["dropped"] = receipt["dropped"]
    return _settle_review(session_id, args, out)


def board_document(session_id: str, name: str, review: bool) -> JsonObject:
    """Frame document the desktop shell renders to capture or measure a board, as the editor shows it."""
    canvas = _canvas(session_id)
    _board(canvas, name)
    board = canvas_module.get_canvas_store().inline(canvas)["boards"][name]
    if review:
        note_review_owed(session_id)
    return {
        "name": name,
        "revision": canvas["revision"],
        "w": int(board["w"]),
        "h": int(board["h"]),
        "html": canvas_module.frame_document(str(board["html"])),
        "review": _REVIEW_REMINDER if review else "",
    }


def run(name: str, args: JsonObject, store: AgentStore, session_id: str) -> JsonObject:
    if name == "design_project_read":
        return read(args, store, session_id)
    if name == "design_layers_read":
        return read_layers(args, session_id)
    if name == "design_layers_edit":
        return edit_layers(args, session_id)
    return write(name, args, store, session_id)
