"""Excel cell appearance for the agent file preview: display text, widths, merges and styles."""

from __future__ import annotations

import colorsys
import datetime as dt
import re
from decimal import Decimal
from typing import Any
from xml.etree import ElementTree

from backend.core.integrations.types import JsonObject

_DEFAULT_THEME = ["FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31",
                  "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"]
_DRAWING_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
_DEFAULT_COLUMN_CHARS = 8.43
_BORDER_CSS = {"thin": "1px solid", "hair": "1px solid", "dotted": "1px dotted", "dashed": "1px dashed",
               "dashDot": "1px dashed", "dashDotDot": "1px dashed", "medium": "2px solid",
               "mediumDashed": "2px dashed", "mediumDashDot": "2px dashed", "mediumDashDotDot": "2px dashed",
               "slantDashDot": "2px dashed", "thick": "3px solid", "double": "3px double"}
_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre",
           "octubre", "noviembre", "diciembre"]
_DAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]
_LITERAL = re.compile(r'"([^"]*)"|\\(.)|\[\$([^\]-]*)[^\]]*\]|\[[^\]]*\]|_.|\*.')
_NUMBER = re.compile(r"[0#?][0#?,]*(?:\.[0#?]*)?|\.[0#?]+")
_DATE_TOKEN = re.compile(r'"[^"]*"|\\.|\[[^\]]*\]|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|am/pm|a/p|\.0+|.',
                         re.IGNORECASE)


def theme_colors(workbook: Any) -> list[str]:
    raw = getattr(workbook, "loaded_theme", None)
    try:
        scheme = ElementTree.fromstring(raw).find(f".//{_DRAWING_NS}clrScheme") if raw else None
    except ElementTree.ParseError:
        scheme = None
    if scheme is None:
        return _DEFAULT_THEME
    colors = [next(((child.get("val") or child.get("lastClr") or "000000") for child in entry), "000000").upper()
              for entry in scheme]
    if len(colors) < 4:
        return _DEFAULT_THEME
    # @external(SpreadsheetML) SpreadsheetML numbers the first four theme slots lt1, dk1, lt2, dk2 while the XML lists dk1, lt1, dk2, lt2.
    colors[0], colors[1], colors[2], colors[3] = colors[1], colors[0], colors[3], colors[2]
    return colors


def _tint(hex_color: str, tint: float) -> str:
    red, green, blue = (int(hex_color[index:index + 2], 16) / 255 for index in (0, 2, 4))
    hue, light, saturation = colorsys.rgb_to_hls(red, green, blue)
    light = light * (1 + tint) if tint < 0 else light * (1 - tint) + tint
    return "".join(f"{round(channel * 255):02X}" for channel in colorsys.hls_to_rgb(hue, light, saturation))


def _color(color: Any, theme: list[str]) -> str | None:
    if color is None:
        return None
    value: str | None = None
    if color.type == "rgb" and isinstance(color.rgb, str) and len(color.rgb) >= 6:
        value = color.rgb[-6:]
    elif color.type == "indexed" and isinstance(color.indexed, int):
        from openpyxl.styles.colors import COLOR_INDEX

        value = COLOR_INDEX[color.indexed][-6:] if color.indexed < len(COLOR_INDEX) else None
    elif color.type == "theme" and isinstance(color.theme, int) and color.theme < len(theme):
        value = theme[color.theme]
    if value is None or not re.fullmatch(r"[0-9A-Fa-f]{6}", value):
        return None
    tint = float(color.tint or 0)
    return f"#{_tint(value, tint) if tint else value.upper()}"


def cell_style(cell: Any, theme: list[str]) -> JsonObject:
    style: JsonObject = {}
    value = cell.value
    if isinstance(value, (int, float, Decimal, dt.date, dt.time)) and not isinstance(value, bool):
        style["num"] = 1
    if not cell.has_style:
        return style
    font = cell.font
    if font.b:
        style["b"] = 1
    if font.i:
        style["i"] = 1
    if font.u and font.u != "none":
        style["u"] = 1
    if font.strike:
        style["s"] = 1
    if font.sz and float(font.sz) != 11:
        style["size"] = round(float(font.sz) * 4 / 3, 1)
    if color := _color(font.color, theme):
        style["color"] = color
    if cell.fill.fill_type == "solid" and (background := _color(cell.fill.fgColor, theme)):
        style["bg"] = background
    alignment = cell.alignment
    horizontal = {"centerContinuous": "center", "justify": "left", "distributed": "center"}.get(
        alignment.horizontal or "", alignment.horizontal)
    if horizontal in {"left", "center", "right"}:
        style["align"] = horizontal
    if alignment.vertical in {"top", "center"}:
        style["valign"] = "middle" if alignment.vertical == "center" else "top"
    if alignment.wrap_text:
        style["wrap"] = 1
    for side, key in (("top", "bt"), ("right", "br"), ("bottom", "bb"), ("left", "bl")):
        border = getattr(cell.border, side)
        if border is not None and border.style in _BORDER_CSS:
            style[key] = f"{_BORDER_CSS[border.style]} {_color(border.color, theme) or '#000000'}"
    return style


def column_widths(sheet: Any, count: int) -> list[int]:
    default = sheet.sheet_format.defaultColWidth or _DEFAULT_COLUMN_CHARS
    widths = [float(default)] * count
    hidden = [False] * count
    for dimension in sheet.column_dimensions.values():
        low, high = dimension.min or 0, dimension.max or 0
        for column in range(max(low, 1), min(high, count) + 1):
            if dimension.width:
                widths[column - 1] = float(dimension.width)
            hidden[column - 1] = bool(dimension.hidden)
    return [0 if hidden[index] else round(width * 7 + 5) for index, width in enumerate(widths)]


def row_height(sheet: Any, row: int) -> float | None:
    dimension = sheet.row_dimensions.get(row) if hasattr(sheet.row_dimensions, "get") else None
    if dimension is None:
        return None
    if dimension.hidden:
        return 0
    return round(float(dimension.ht) * 4 / 3, 1) if dimension.ht else None


def _sections(fmt: str) -> list[str]:
    sections, current, quoted = [], "", False
    for char in fmt:
        if char == '"':
            quoted = not quoted
        if char == ";" and not quoted:
            sections.append(current)
            current = ""
        else:
            current += char
    return [*sections, current]


def _general(value: float) -> str:
    if float(value).is_integer() and abs(value) < 1e15:
        return str(int(value))
    return format(float(value), ".10g")


def _number(value: float, fmt: str) -> str:
    sections = _sections(fmt)
    section, sign = sections[0], ""
    if value < 0:
        if len(sections) > 1 and sections[1].strip():
            section = sections[1]
        else:
            sign = "-"
        value = -value
    elif value == 0 and len(sections) > 2:
        section = sections[2]
    if section.strip().lower() in {"", "general"}:
        return sign + _general(value)
    if section.strip() == "@":
        return sign + _general(value)
    literals: list[str] = []

    def hide(match: re.Match[str]) -> str:
        text = match.group(1) if match.group(1) is not None else match.group(2) if match.group(2) is not None \
            else match.group(3) if match.group(3) is not None else " " if match.group(0)[0] in "_*" else ""
        literals.append(text)
        return chr(0xE000 + len(literals) - 1)

    masked = _LITERAL.sub(hide, section)

    def restore(text: str) -> str:
        return "".join(literals[ord(char) - 0xE000] if 0xE000 <= ord(char) < 0xE000 + len(literals) else char
                       for char in text)

    if "%" in masked:
        value *= 100
    match = _NUMBER.search(masked)
    if match is None:
        return (sign + restore(masked)).strip()
    pattern = match.group(0).rstrip(",")
    whole, _, fraction = pattern.partition(".")
    decimals = sum(char in "0#?" for char in fraction)
    optional = len(fraction) - len(fraction.rstrip("#"))
    text = f"{value:{',' if ',' in whole else ''}.{decimals}f}"
    if optional:
        integer, _, digits = text.partition(".")
        digits = digits[:len(digits) - optional] + digits[len(digits) - optional:].rstrip("0")
        text = f"{integer}.{digits}" if digits else integer
    minimum = whole.count("0")
    integer, dot, digits = text.partition(".")
    if minimum == 0 and integer.replace(",", "") == "0":
        integer = ""
    elif len(integer) < minimum:
        integer = integer.zfill(minimum)
    return re.sub(r"\s+", " ", sign + restore(masked[:match.start()]) + integer + dot + digits
                  + restore(masked[match.end():])).strip()


def _date(value: dt.date | dt.time, fmt: str) -> str:
    tokens = _DATE_TOKEN.findall(fmt)
    if not any(token.lower()[0] in "ymdhs" for token in tokens if token[0] not in '"\\['):
        if isinstance(value, dt.datetime):
            return value.strftime("%d/%m/%Y %H:%M" if value.time() != dt.time() else "%d/%m/%Y")
        return value.strftime("%H:%M:%S" if isinstance(value, dt.time) else "%d/%m/%Y")
    stamp = value if isinstance(value, dt.datetime) else dt.datetime.combine(
        value if isinstance(value, dt.date) else dt.date(1900, 1, 1), value if isinstance(value, dt.time) else dt.time())
    twelve = any(token.lower() in {"am/pm", "a/p"} for token in tokens)
    out: list[str] = []
    for index, token in enumerate(tokens):
        lower = token.lower()
        previous = next((t.lower() for t in reversed(tokens[:index]) if t.strip() and t.lower()[0] in "ymdhs"), "")
        following = next((t.lower() for t in tokens[index + 1:] if t.strip() and t.lower()[0] in "ymdhs"), "")
        hour = stamp.hour % 12 or 12 if twelve else stamp.hour
        if token.startswith('"'):
            out.append(token[1:-1])
        elif token.startswith("\\"):
            out.append(token[1:])
        elif token.startswith("["):
            continue
        elif lower in {"m", "mm"} and (previous.startswith("h") or following.startswith("s")):
            out.append(f"{stamp.minute:0{len(lower)}d}")
        else:
            out.append({
                "yyyy": f"{stamp.year:04d}", "yy": f"{stamp.year % 100:02d}",
                "mmmmm": _MONTHS[stamp.month - 1][0], "mmmm": _MONTHS[stamp.month - 1],
                "mmm": _MONTHS[stamp.month - 1][:3], "mm": f"{stamp.month:02d}", "m": str(stamp.month),
                "dddd": _DAYS[stamp.weekday()], "ddd": _DAYS[stamp.weekday()][:3], "dd": f"{stamp.day:02d}",
                "d": str(stamp.day), "hh": f"{hour:02d}", "h": str(hour), "ss": f"{stamp.second:02d}",
                "s": str(stamp.second), "am/pm": "a. m." if stamp.hour < 12 else "p. m.",
                "a/p": "a" if stamp.hour < 12 else "p",
            }.get(lower, token if not lower.startswith(".0") else f"{stamp.microsecond / 1e6:.{len(lower) - 1}f}"[1:]))
    return "".join(out)


def display(value: object, fmt: str | None) -> str:
    fmt = fmt or "General"
    if value is None:
        return ""
    if isinstance(value, bool):
        return "VERDADERO" if value else "FALSO"
    if isinstance(value, (dt.date, dt.time)):
        return _date(value, fmt)
    if isinstance(value, (int, float, Decimal)):
        try:
            return _number(float(value), fmt)
        except (ValueError, IndexError):
            return _general(float(value))
    return str(value)
