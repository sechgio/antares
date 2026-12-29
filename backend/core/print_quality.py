from __future__ import annotations

import ctypes as ct
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any, NamedTuple
from xml.dom.expatbuilder import parseString
from xml.dom.minidom import Element

_JOB_SCOPE = 2
_MAX_XML = 8 * 1024 * 1024
_FRAMEWORK = "http://schemas.microsoft.com/windows/2003/08/printing/printschemaframework"


class _Stream(ct.c_void_p):
    """IStream de memoria. Los índices son los de IUnknown, ISequentialStream e IStream."""

    def _method(self, slot: int, *args: Any) -> Any:
        vtable = ct.cast(self, ct.POINTER(ct.POINTER(ct.c_void_p))).contents
        return ct.WINFUNCTYPE(ct.c_long, ct.c_void_p, *args)(vtable[slot])

    def close(self) -> None:
        self._method(2)(self)

    def read(self) -> bytes:
        position = ct.c_uint64()
        seek = self._method(5, ct.c_int64, ct.c_ulong, ct.c_void_p)
        if seek(self, 0, 1, ct.byref(position)) < 0 or not 0 < position.value <= _MAX_XML:
            raise ValueError("Windows devolvió un documento de impresión de tamaño no válido.")
        size = position.value
        if seek(self, 0, 0, None) < 0:
            raise ValueError("No se pudo acceder a las opciones de la impresora.")
        data = ct.create_string_buffer(size)
        count = ct.c_ulong()
        read = self._method(3, ct.c_void_p, ct.c_ulong, ct.c_void_p)
        if read(self, data, size, ct.byref(count)) < 0 or count.value != size:
            raise ValueError("No se pudieron leer las opciones de la impresora.")
        return data.raw


class _Provider:
    def __init__(self) -> None:
        self.handle = ct.c_void_p()
        self.api = ct.OleDLL("prntvpt.dll")
        self.make_stream = ct.WinDLL("shlwapi.dll").SHCreateMemStream
        self.make_stream.restype = _Stream
        self.make_stream.argtypes = [ct.c_char_p, ct.c_uint]

    @contextmanager
    def stream(self, data: bytes = b"") -> Iterator[_Stream]:
        stream = self.make_stream(data, len(data))
        if not stream:
            raise MemoryError("No se pudo reservar memoria para la configuración de impresión.")
        try:
            yield stream
        finally:
            stream.close()

    def ticket(self, devmode: ct.Array[Any]) -> bytes:
        with self.stream() as output:
            self.api.PTConvertDevModeToPrintTicket(self.handle, len(devmode), devmode, _JOB_SCOPE, output)
            return output.read()

    def capabilities(self, ticket: bytes) -> bytes:
        with self.stream(ticket) as base, self.stream() as output:
            self.api.PTGetPrintCapabilities(self.handle, base, output, None)
            return output.read()

    def merge(self, ticket: bytes, change: bytes) -> bytes:
        with self.stream(ticket) as base, self.stream(change) as delta, self.stream() as output:
            self.api.PTMergeAndValidatePrintTicket(self.handle, base, delta, _JOB_SCOPE, output, None)
            return output.read()

    def devmode(self, ticket: bytes) -> ct.Array[Any]:
        size = ct.c_ulong()
        ptr = ct.c_void_p()
        with self.stream(ticket) as source:
            self.api.PTConvertPrintTicketToDevMode(self.handle, source, 0, _JOB_SCOPE, ct.byref(size), ct.byref(ptr), None)
        try:
            if not ptr or not 0 < size.value <= 131070:
                raise ValueError("La impresora devolvió una configuración no válida.")
            return ct.create_string_buffer(ct.string_at(ptr, size.value), size.value)
        finally:
            self.api.PTReleaseMemory(ptr)


@contextmanager
def _provider(printer: str) -> Iterator[_Provider]:
    provider = _Provider()
    provider.api.PTOpenProvider(printer, 1, ct.byref(provider.handle))
    try:
        yield provider
    finally:
        provider.api.PTCloseProvider(provider.handle)


@contextmanager
def _xml(data: bytes) -> Iterator[Element]:
    # @external(PrintCapabilities) Algunos controladores incluyen espacios en las URI de los espacios de nombres XML.
    if b"<!DOCTYPE" in data.replace(b"\x00", b""):
        raise ValueError("Documento de impresión no válido.")
    with parseString(data, namespaces=False) as document:
        if document.documentElement is None:
            raise ValueError("El controlador devolvió un documento de impresión vacío.")
        yield document.documentElement


def _children(root: Element, tag: str) -> list[Element]:
    return [node for node in root.childNodes if isinstance(node, Element)
            and node.tagName.split(":")[-1] == tag]


def _name(element: Element, attr: str = "name") -> str:
    return element.getAttribute(attr).split(":")[-1]


def _feature(root: Element, name: str) -> Element | None:
    return next((feature for feature in _children(root, "Feature") if _name(feature) == name), None)


def _clone(node: Element, deep: bool = False) -> Element:
    clone = node.cloneNode(deep)
    if clone is None:
        raise ValueError("No se pudo copiar la opción de calidad.")
    return clone


def _delta(root: Element, feature: Element, option: Element) -> bytes:
    if root.ownerDocument is None:
        raise ValueError("No se pudo leer la configuración del controlador.")
    ticket = root.ownerDocument.createElementNS(_FRAMEWORK, root.tagName.replace("PrintCapabilities", "PrintTicket"))
    for name, value in root.attributes.items():
        if name.startswith("xmlns"):
            ticket.setAttribute(name, value)
    ticket.setAttribute("version", "1")
    target = _clone(feature)
    selected = _clone(option)
    if selected.hasAttribute("constrained"):
        selected.removeAttribute("constrained")
    for prop in _children(option, "ScoredProperty"):
        selected.appendChild(_clone(prop, True))
    target.appendChild(selected)
    ticket.appendChild(target)
    try:
        return ticket.toxml(encoding="UTF-8")
    finally:
        ticket.unlink()


_LABELS = {
    "Draft": "Borrador", "DraftVivid": "Borrador vivo", "Normal": "Normal",
    "Standard": "Estándar", "StandardVivid": "Estándar vivo", "HighQuality": "Alta",
    "High": "Alta", "Photographic": "Fotográfica", "AdvancedSetting": "Personalizada",
}


class Quality(NamedTuple):
    key: str
    label: str
    default: bool
    devmode: ct.Array[Any]


def _value(option: Element, tag: str, key: str) -> str:
    for prop in _children(option, tag):
        if _name(prop) == key:
            for node in _children(prop, "Value"):
                return "".join(item.data for item in node.childNodes if item.nodeType == item.TEXT_NODE).strip()
    return ""


def _resolution(option: Element) -> tuple[str, str]:
    return _value(option, "ScoredProperty", "ResolutionX"), _value(option, "ScoredProperty", "ResolutionY")


def _key(feature: str, option: Element) -> str:
    if feature == "PageResolution":
        x, y = _resolution(option)
        if x.isdecimal() and y.isdecimal() and 0 < int(x) <= 32767 and 0 < int(y) <= 32767:
            return f"dpi-{x}x{y}"
    return f"quality-{_name(option)}" if _name(option) else ""


def _label(option: Element, key: str) -> str:
    if key.startswith("dpi-"):
        x, y = _resolution(option)
        return f"{x} ppp" if x == y else f"{x} x {y} ppp"
    label = _value(option, "Property", "DisplayName")
    return _LABELS.get(_name(option), label or _name(option))


def _selected(data: bytes, feature: str) -> str:
    with _xml(data) as root:
        target = _feature(root, feature)
        options = _children(target, "Option") if target is not None else []
        return _key(feature, options[0]) if options else ""


def _candidates(root: Element) -> Iterator[tuple[Element, Element, str]]:
    for name in ("PageOutputQuality", "PageResolution"):
        feature = _feature(root, name)
        if feature is None:
            continue
        seen: set[str] = set()
        for option in _children(feature, "Option"):
            key = _key(name, option)
            if 0 < len(key) <= 128 and key not in seen and _name(option, "constrained") in ("", "None"):
                seen.add(key)
                yield feature, option, key
        if seen:
            return


def driver_qualities(printer: str, base: ct.Array[Any], requested: str | None = None) -> list[Quality]:
    """Solo devuelve opciones que sobreviven al viaje de PrintTicket a DEVMODE y de vuelta."""
    accepted = []
    with _provider(printer) as provider:
        ticket = provider.ticket(base)
        with _xml(provider.capabilities(ticket)) as root:
            for feature, option, key in _candidates(root):
                if requested is not None and requested != key:
                    continue
                name = _name(feature)
                merged = provider.merge(ticket, _delta(root, feature, option))
                mode = provider.devmode(merged)
                if _selected(provider.ticket(mode), name) == key:
                    accepted.append(Quality(key, _label(option, key), _selected(ticket, name) == key, mode))
    return accepted
