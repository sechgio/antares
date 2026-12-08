from __future__ import annotations

import html as html_lib
import re
import secrets
from collections.abc import Iterator
from dataclasses import dataclass, field
from html.parser import HTMLParser

from backend.core.design.types import JsonObject

MAX_OUTLINE_LINES = 400
MAX_FIND = 100
VOID = frozenset({"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"})
NO_LAYER = frozenset({"style", "script", "link", "meta", "br", "wbr", "title", "base"})
_IMPLIED_END = {
    "li": frozenset({"li"}),
    "option": frozenset({"option"}),
    "p": frozenset({"p"}),
    "dt": frozenset({"dt", "dd"}),
    "dd": frozenset({"dt", "dd"}),
    "tr": frozenset({"tr", "td", "th"}),
    "td": frozenset({"td", "th"}),
    "th": frozenset({"td", "th"}),
}
_VALID_ID = re.compile(r"^[A-Za-z0-9_-]{1,40}$")
_TEXT_PREVIEW = 60


@dataclass
class Layer:
    tag: str
    attrs: dict[str, str]
    start: int
    open_end: int
    close_start: int
    end: int
    parent: Layer | None
    children: list[Layer] = field(default_factory=list)
    text: str = ""

    @property
    def id(self) -> str:
        return self.attrs.get("data-id", "")


class _Parser(HTMLParser):
    def __init__(self, source: str) -> None:
        super().__init__(convert_charrefs=True)
        self.source = source
        self._lines = [0, *(match.end() for match in re.finditer("\n", source))]
        self.root = Layer("#root", {}, 0, 0, len(source), len(source), None)
        self._stack = [self.root]

    def _offset(self) -> int:
        line, column = self.getpos()
        return self._lines[line - 1] + column

    def _open(self, tag: str, attrs: list[tuple[str, str | None]]) -> Layer:
        start = self._offset()
        raw = self.get_starttag_text() or ""
        end = start + len(raw)
        node = Layer(tag, {name: value or "" for name, value in attrs}, start, end, end, end, self._stack[-1])
        self._stack[-1].children.append(node)
        return node

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        siblings = _IMPLIED_END.get(tag)
        if siblings and len(self._stack) > 1 and self._stack[-1].tag in siblings:
            closed = self._stack.pop()
            closed.close_start = closed.end = self._offset()
        node = self._open(tag, attrs)
        if tag not in VOID:
            self._stack.append(node)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._open(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        start = self._offset()
        for index in range(len(self._stack) - 1, 0, -1):
            if self._stack[index].tag == tag:
                for implicit in self._stack[index + 1 :]:
                    implicit.close_start = implicit.end = start
                node = self._stack[index]
                node.close_start = start
                close = self.source.find(">", start)
                node.end = close + 1 if close >= 0 else len(self.source)
                del self._stack[index:]
                return

    def handle_data(self, data: str) -> None:
        self._stack[-1].text += data

    def finish(self) -> Layer:
        self.close()
        for node in self._stack[1:]:
            node.close_start = node.end = len(self.source)
        return self.root


def parse(source: str) -> Layer:
    parser = _Parser(source)
    parser.feed(source)
    return parser.finish()


def iter_layers(node: Layer) -> Iterator[Layer]:
    for child in node.children:
        if child.tag in NO_LAYER:
            continue
        yield child
        if child.tag != "svg":
            yield from iter_layers(child)


def layer_ids(source: str) -> list[str]:
    return [node.id for node in iter_layers(parse(source)) if node.id]


def _attribute_pattern(name: str) -> re.Pattern[str]:
    escaped = re.escape(name)
    return re.compile(
        rf"\s{escaped}(?:\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^\s\"'=<>`]+))?(?=[\s/>])",
        re.IGNORECASE,
    )


def with_attribute(raw: str, name: str, value: str | None) -> str:
    pattern = _attribute_pattern(name)
    replacement = "" if value is None else f' {name}="{html_lib.escape(value, quote=True)}"'
    if pattern.search(raw):
        return pattern.sub(lambda _m: replacement, raw, count=1)
    if value is None:
        return raw
    cut = len(raw) - 2 if raw.endswith("/>") else len(raw) - 1
    return raw[:cut].rstrip() + replacement + raw[cut:]


def _mint(taken: set[str]) -> str:
    while True:
        candidate = f"l{secrets.token_hex(3)}"
        if candidate not in taken:
            taken.add(candidate)
            return candidate


def stamp(source: str, taken: set[str] | None = None) -> str:
    """Give every layer a unique data-id, keeping the ids it already has."""
    used = set(taken or ())
    pending: list[Layer] = []
    for node in iter_layers(parse(source)):
        if _VALID_ID.match(node.id) and node.id not in used:
            used.add(node.id)
        else:
            pending.append(node)
    out = source
    for node in sorted(pending, key=lambda item: item.start, reverse=True):
        raw = out[node.start : node.open_end]
        out = out[: node.start] + with_attribute(raw, "data-id", _mint(used)) + out[node.open_end :]
    return out


def strip_ids(source: str) -> str:
    out = source
    for node in sorted(_all(parse(source)), key=lambda item: item.start, reverse=True):
        if "data-id" in node.attrs:
            raw = out[node.start : node.open_end]
            out = out[: node.start] + with_attribute(raw, "data-id", None) + out[node.open_end :]
    return out


def _all(node: Layer) -> Iterator[Layer]:
    for child in node.children:
        yield child
        yield from _all(child)


def index_layers(root: Layer) -> dict[str, Layer]:
    return {node.id: node for node in iter_layers(root) if node.id}


def text_preview(node: Layer) -> str:
    text = " ".join(node.text.split())
    return text if len(text) <= _TEXT_PREVIEW else f"{text[: _TEXT_PREVIEW - 1]}…"


def _describe(node: Layer) -> str:
    parts = [node.tag, node.id or "(sin id)"]
    name = node.attrs.get("data-name")
    if name:
        parts.append(f"«{name[:40]}»")
    classes = node.attrs.get("class", "").split()
    if classes:
        parts.append("." + ".".join(classes[:2]))
    if node.tag == "svg":
        inner = sum(1 for _ in _all(node))
        view_box = node.attrs.get("viewbox")
        parts.append(f"(SVG en línea{f' viewBox {view_box}' if view_box else ''}, {inner} elementos)")
        return " ".join(parts)
    preview = text_preview(node)
    if preview:
        parts.append(f'"{preview}"')
    return " ".join(parts)


def outline(source: str, layer_id: str | None = None, depth: int = 6) -> str:
    root = parse(source)
    start: Layer = root
    if layer_id:
        found = index_layers(root).get(layer_id)
        if found is None:
            raise ValueError(f"No existe la capa {layer_id}")
        start = found
    lines: list[str] = []

    def walk(node: Layer, level: int) -> None:
        for child in node.children:
            if child.tag in NO_LAYER:
                continue
            if len(lines) >= MAX_OUTLINE_LINES:
                return
            hidden = [kid for kid in child.children if kid.tag not in NO_LAYER]
            line = "  " * level + _describe(child)
            if child.tag != "svg" and hidden and level + 1 >= depth:
                line += f" +{len(hidden)} hijos"
            lines.append(line)
            if child.tag != "svg" and level + 1 < depth:
                walk(child, level + 1)

    if start is not root:
        lines.append(_describe(start))
        if start.tag != "svg":
            walk(start, 1)
    else:
        walk(root, 0)
    if len(lines) >= MAX_OUTLINE_LINES:
        lines.append(f"… recortado a {MAX_OUTLINE_LINES} líneas; lee una capa concreta con id")
    return "\n".join(lines)


def find(source: str, text: str = "", tag: str = "", limit: int = 30) -> JsonObject:
    needle = " ".join(text.split()).lower()
    wanted_tag = tag.strip().lower()
    matches: list[JsonObject] = []
    total = 0
    for node in iter_layers(parse(source)):
        if wanted_tag and node.tag != wanted_tag:
            continue
        own = " ".join(node.text.split())
        if needle and needle not in own.lower():
            continue
        total += 1
        if len(matches) < min(limit, MAX_FIND):
            path: list[str] = []
            parent = node.parent
            while parent is not None and parent.tag != "#root":
                path.append(f"{parent.tag}#{parent.id}" if parent.id else parent.tag)
                parent = parent.parent
            matches.append({"id": node.id, "tag": node.tag, "text": text_preview(node), "path": " > ".join(reversed(path))})
    return {"total": total, "truncated": total > len(matches), "matches": matches}


_PATH_PART = re.compile(r"^([a-z][a-z0-9-]*)(?::nth-of-type\((\d+)\))?$")


def resolve_path(source: str, path: str) -> str:
    """Layer id of the element an editor selection path (tag > tag:nth-of-type(n)) points at, or ''."""
    node = parse(source)
    for part in (piece.strip() for piece in path.split(">")):
        match = _PATH_PART.match(part.lower())
        if match is None:
            return ""
        same = [child for child in node.children if child.tag == match.group(1)]
        position = int(match.group(2) or 1) - 1
        if not 0 <= position < len(same):
            return ""
        node = same[position]
    return node.id if node.tag != "#root" else ""
