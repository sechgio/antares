"""Fechas de calendario local para consultas de memoria y del diario."""

from __future__ import annotations

import re
from datetime import date, timedelta
from typing import NamedTuple

from backend.core.integrations.types import JsonObject

_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
_MONTH = re.compile(r"\ben (" + "|".join(_MONTHS) + r")(?: (?:de )?(\d{4}))?\b", re.I)
_PERIOD = re.compile(r"\b(ayer|(?:la )?semana pasada)\b", re.I)
_LAST = re.compile(r"\b(?:la )?[úu]ltima vez\b", re.I)


def item_day(item: JsonObject) -> str:
    version = item["versions"][-1]
    return str(version.get("date") or date.fromtimestamp(version["created_at"] / 1000).isoformat())


def item_recency(item: JsonObject) -> tuple[str, int]:
    return item_day(item), int(item["versions"][-1]["created_at"])


class MemoryQuery(NamedTuple):
    text: str
    start: str = ""
    end: str = ""
    latest: bool = False

    def includes(self, item: JsonObject) -> bool:
        return not self.start or self.start <= item_day(item) < self.end


def parse_query(text: str) -> MemoryQuery:
    today = date.today()
    start = end = ""
    latest = bool(_LAST.search(text))
    if period := _PERIOD.search(text):
        yesterday = period[0].lower() == "ayer"
        until = today if yesterday else today - timedelta(days=today.weekday())
        start, end = (until - timedelta(days=1 if yesterday else 7)).isoformat(), until.isoformat()
        text = _PERIOD.sub("", text, count=1)
    elif month := _MONTH.search(text):
        m = _MONTHS.index(month[1].lower()) + 1
        year = int(month[2]) if month[2] else today.year - int(m > today.month)
        start, end = f"{year:04}-{m:02}-01", f"{year + (m == 12):04}-{m % 12 + 1:02}-01"
        text = _MONTH.sub("", text, count=1)
    elif not latest:
        return MemoryQuery(text)
    text = re.sub(r"[¿?¡!]|\b(?:qu[eé]|fue|hicimos|pas[oó]|el|la|de)\b", " ", _LAST.sub("", text), flags=re.I)
    return MemoryQuery(text.strip(), start, end, latest)
