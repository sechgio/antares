from __future__ import annotations

import html as html_lib
import re
from typing import Any

from backend.core.design.canvas import strip_scripts
from backend.core.design.layers import (
    NO_LAYER,
    VOID,
    Layer,
    index_layers,
    iter_layers,
    layer_ids,
    parse,
    stamp,
    strip_ids,
    text_preview,
    with_attribute,
)
from backend.core.design.types import JsonObject

MAX_OPERATIONS = 100
_PROPERTY = re.compile(r"^(?:--[A-Za-z0-9_-]+|-?[a-z][a-z0-9-]*)$")
_ATTRIBUTE = re.compile(r"^[A-Za-z_:][-A-Za-z0-9_:.]*$")
_UNSAFE_VALUE = re.compile(r"javascript:|expression\s*\(|<|\\0", re.IGNORECASE)
_URL_ATTRS = frozenset({"href", "src", "xlink:href", "action", "formaction", "poster", "srcset"})
_SAFE_URL = re.compile(r"^(?:#|[A-Za-z0-9_-]+\.html(?:#.*)?$|img/[0-9a-f]{64}\.[a-z]{3,4}$|data:image/)", re.IGNORECASE)


def _parse_style(value: str) -> list[tuple[str, str]]:
    declarations: list[str] = []
    depth = 0
    quote = ""
    current = ""
    for char in value:
        if quote:
            quote = "" if char == quote else quote
        elif char in "\"'":
            quote = char
        elif char == "(":
            depth += 1
        elif char == ")":
            depth = max(0, depth - 1)
        elif char == ";" and depth == 0:
            declarations.append(current)
            current = ""
            continue
        current += char
    declarations.append(current)
    out: list[tuple[str, str]] = []
    for item in declarations:
        name, sep, rest = item.partition(":")
        if sep and name.strip():
            out.append((name.strip().lower() if not name.strip().startswith("--") else name.strip(), rest.strip()))
    return out


class _Batch:
    def __init__(self, source: str) -> None:
        self.html = source
        self.created: list[str] = []
        self.duplicates: list[JsonObject] = []
        self.dropped: list[str] = []

    def tree(self) -> tuple[Layer, dict[str, Layer]]:
        root = parse(self.html)
        return root, index_layers(root)

    def splice(self, start: int, end: int, text: str) -> None:
        self.html = self.html[:start] + text + self.html[end:]


def _node(index: dict[str, Layer], layer_id: Any) -> Layer:
    node = index.get(str(layer_id or ""))
    if node is None:
        raise ValueError(f"no existe la capa {layer_id}")
    return node


def _insertion(root: Layer, index: dict[str, Layer], parent_id: Any, before_id: Any) -> tuple[Layer, int]:
    before = _node(index, before_id) if before_id else None
    if parent_id:
        parent = _node(index, parent_id)
    else:
        parent = before.parent if before is not None and before.parent is not None else root
    if parent.tag in VOID:
        raise ValueError(f"la capa {parent.id} ({parent.tag}) no admite hijos")
    if before is not None:
        if before.parent is not parent:
            raise ValueError(f"la capa {before.id} no es hija de {parent.id or 'la raíz'}")
        return parent, before.start
    return parent, parent.close_start


def _fragment(batch: _Batch, raw_html: Any) -> str:
    if not isinstance(raw_html, str) or not raw_html.strip():
        raise ValueError("html vacío")
    cleaned = strip_scripts(raw_html)
    if cleaned != raw_html:
        batch.dropped.append("Se quitaron etiquetas <script>: los artboards son estáticos")
    taken = set(layer_ids(batch.html))
    return stamp(cleaned, taken)


def _top_ids(fragment: str) -> list[str]:
    root = parse(fragment)
    return [child.id for child in root.children if child.tag not in NO_LAYER and child.id]


def _op_set_text(batch: _Batch, op: JsonObject) -> None:
    _root, index = batch.tree()
    node = _node(index, op.get("id"))
    if node.tag in VOID:
        raise ValueError(f"{node.tag} no tiene texto")
    holders = [child for child in node.children if child.tag not in {"br", "wbr"}]
    if holders:
        inner = [kid for kid in iter_layers(node) if kid.text.strip()][:5]
        hint = ", ".join(f"{kid.id} ({kid.tag})" for kid in inner) or "ninguna"
        raise ValueError(f"la capa contiene otros elementos; cambia el texto de una de estas capas: {hint}")
    text = op.get("text")
    if not isinstance(text, str):
        raise ValueError("text debe ser texto")
    batch.splice(node.open_end, node.close_start, html_lib.escape(text, quote=False))


def _op_set_styles(batch: _Batch, op: JsonObject) -> None:
    _root, index = batch.tree()
    node = _node(index, op.get("id"))
    styles = op.get("styles")
    if not isinstance(styles, dict) or not styles:
        raise ValueError("styles debe ser un objeto con propiedades CSS")
    current = dict(_parse_style(node.attrs.get("style", "")))
    for raw_name, raw_value in styles.items():
        name = str(raw_name).strip()
        if not _PROPERTY.match(name):
            raise ValueError(f"propiedad CSS no válida: {name}")
        key = name if name.startswith("--") else name.lower()
        if raw_value is None or raw_value == "":
            current.pop(key, None)
            continue
        value = str(raw_value).strip()
        if ";" in value or "{" in value or "}" in value:
            raise ValueError(f"valor CSS mal formado en {key}")
        if _UNSAFE_VALUE.search(value):
            batch.dropped.append(f"Se descartó {key}: valor no permitido")
            continue
        current[key] = value
    style = "; ".join(f"{key}: {value}" for key, value in current.items())
    raw = batch.html[node.start : node.open_end]
    batch.splice(node.start, node.open_end, with_attribute(raw, "style", style or None))


def _op_set_attributes(batch: _Batch, op: JsonObject) -> None:
    _root, index = batch.tree()
    node = _node(index, op.get("id"))
    attributes = op.get("attributes")
    if not isinstance(attributes, dict) or not attributes:
        raise ValueError("attributes debe ser un objeto")
    raw = batch.html[node.start : node.open_end]
    for raw_name, raw_value in attributes.items():
        name = str(raw_name).strip()
        lowered = name.lower()
        if not _ATTRIBUTE.match(name):
            raise ValueError(f"atributo no válido: {name}")
        if lowered == "style":
            raise ValueError("usa set_styles para cambiar style")
        if lowered == "data-id":
            raise ValueError("data-id identifica la capa y no se cambia")
        if lowered.startswith("on"):
            batch.dropped.append(f"Se descartó {name}: los artboards no ejecutan scripts")
            continue
        value = None if raw_value is None else str(raw_value)
        if value is not None and (
            _UNSAFE_VALUE.search(value) or (lowered in _URL_ATTRS and not _SAFE_URL.match(value.strip()))
        ):
            batch.dropped.append(f"Se descartó {name}: solo se admiten enlaces a otros artboards, #id, img/ e imágenes data:")
            continue
        raw = with_attribute(raw, name, value)
    batch.splice(node.start, node.open_end, raw)


def _op_insert_html(batch: _Batch, op: JsonObject) -> None:
    root, index = batch.tree()
    _parent, at = _insertion(root, index, op.get("parent_id"), op.get("before_id"))
    fragment = _fragment(batch, op.get("html"))
    batch.splice(at, at, fragment)
    batch.created.extend(_top_ids(fragment))


def _op_replace_html(batch: _Batch, op: JsonObject) -> None:
    _root, index = batch.tree()
    node = _node(index, op.get("id"))
    batch.splice(node.start, node.end, "")
    fragment = _fragment(batch, op.get("html"))
    batch.splice(node.start, node.start, fragment)
    batch.created.extend(_top_ids(fragment))


def _op_delete(batch: _Batch, op: JsonObject) -> None:
    _root, index = batch.tree()
    node = _node(index, op.get("id"))
    batch.splice(node.start, node.end, "")


def _op_move(batch: _Batch, op: JsonObject) -> None:
    root, index = batch.tree()
    node = _node(index, op.get("id"))
    parent, at = _insertion(root, index, op.get("parent_id"), op.get("before_id"))
    cursor: Layer | None = parent
    while cursor is not None:
        if cursor is node:
            raise ValueError("una capa no puede moverse dentro de sí misma")
        cursor = cursor.parent
    if op.get("before_id") == node.id:
        return
    chunk = batch.html[node.start : node.end]
    batch.splice(node.start, node.end, "")
    if at > node.start:
        at -= len(chunk)
    batch.splice(at, at, chunk)


def _op_duplicate(batch: _Batch, op: JsonObject) -> None:
    root, index = batch.tree()
    node = _node(index, op.get("id"))
    if op.get("parent_id") or op.get("before_id"):
        _parent, at = _insertion(root, index, op.get("parent_id"), op.get("before_id"))
    else:
        at = node.end
    source = batch.html[node.start : node.end]
    copy = stamp(strip_ids(source), set(layer_ids(batch.html)))
    batch.splice(at, at, copy)
    original = [item.id for item in iter_layers(parse(source)) if item.id]
    copied = [item.id for item in iter_layers(parse(copy)) if item.id]
    texts = [
        {"id": item.id, "text": text_preview(item)}
        for item in iter_layers(parse(copy))
        if item.id and item.text.strip()
    ][:20]
    batch.duplicates.append(
        {"source": node.id, "id": copied[0] if copied else "", "ids": dict(zip(original, copied, strict=False)),
         "text_layers": texts}
    )
    batch.created.extend(copied[:1])


_OPERATIONS = {
    "set_text": _op_set_text,
    "set_styles": _op_set_styles,
    "set_attributes": _op_set_attributes,
    "insert_html": _op_insert_html,
    "replace_html": _op_replace_html,
    "delete": _op_delete,
    "move": _op_move,
    "duplicate": _op_duplicate,
}
OPERATION_NAMES = tuple(_OPERATIONS)


def apply(source: str, operations: list[JsonObject]) -> JsonObject:
    """Apply a batch of layer operations; the batch is all-or-nothing."""
    if not operations:
        raise ValueError("operations está vacío")
    if len(operations) > MAX_OPERATIONS:
        raise ValueError(f"Como máximo {MAX_OPERATIONS} operaciones por llamada")
    batch = _Batch(stamp(source))
    for position, op in enumerate(operations):
        kind = str(op.get("op") or "")
        handler = _OPERATIONS.get(kind)
        target = op.get("id") or op.get("parent_id") or ""
        try:
            if handler is None:
                raise ValueError(f"operación desconocida; usa una de: {', '.join(OPERATION_NAMES)}")
            handler(batch, op)
        except ValueError as exc:
            label = f"{kind} sobre la capa {target}" if target else kind or "sin op"
            raise ValueError(f"operations[{position}] ({label}) se rechazó: {exc}") from exc
    return {
        "html": batch.html,
        "created": batch.created,
        "duplicates": batch.duplicates,
        "dropped": batch.dropped,
    }
