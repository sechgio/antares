from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from functools import lru_cache
from pathlib import Path

from backend.core.integrations.catalog import load_catalog_providers
from backend.core.integrations.types import JsonObject
from backend.core.migrations import Migration, MigrationManager
from backend.utils.paths import resource_path

_NANOS_PER_USD = 1_000_000_000
_COUNTS = ("input", "output", "cache_read", "cache_write")
_CREATE_DAILY_USAGE = Migration("agent_usage_001", (
    """
    CREATE TABLE IF NOT EXISTS agent_daily_usage (
        day TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        routine_id TEXT NOT NULL,
        private INTEGER NOT NULL,
        tokens INTEGER NOT NULL,
        unpriced_tokens INTEGER NOT NULL,
        cost_nanos INTEGER NOT NULL,
        PRIMARY KEY (day, profile_id, routine_id, private)
    )
    """,
))


@lru_cache(maxsize=1)
def _catalog() -> dict[str, JsonObject]:
    return load_catalog_providers(resource_path("shared/ai-providers-catalog.json"))


def _cost_nanos(provider: str, model: str, counts: dict[str, int]) -> int | None:
    models = _catalog().get(provider, {}).get("prices_usd_per_million")
    rates = models.get(model) if isinstance(models, dict) else None
    if not isinstance(rates, dict):
        return None
    total = Decimal(0)
    for key, count in counts.items():
        if not count:
            continue
        rate = rates.get(key)
        if isinstance(rate, bool) or not isinstance(rate, (int, float)) or not 0 <= rate <= 1_000_000:
            return None
        total += Decimal(str(rate)) * count * 1000
    return int(total.to_integral_value(rounding=ROUND_HALF_UP))


class ProfileUsage:
    def __init__(self, db_path: Path) -> None:
        self._path = db_path
        self._migration_lock = threading.Lock()
        self._ready = False

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self._path, timeout=5)) as conn, conn:
            conn.row_factory = sqlite3.Row
            with self._migration_lock:
                if not self._ready:
                    conn.execute("BEGIN IMMEDIATE")
                    MigrationManager(conn).apply(_CREATE_DAILY_USAGE)
                    conn.commit()
                    self._ready = True
            yield conn

    def record(self, *, day: str, profile_id: str, routine_id: str, private: bool,
               provider: str, model: str, usage: JsonObject) -> None:
        counts = {key: value if type(value := usage.get(key)) is int and 0 <= value <= 2**31 - 1 else 0
                  for key in _COUNTS}
        tokens = sum(counts.values())
        if not tokens:
            return
        cost = _cost_nanos(provider, model, counts)
        if private and (not profile_id or not cost):
            return
        with self._connect() as conn:
            conn.execute("DELETE FROM agent_daily_usage WHERE day < ? AND private = 1", (day,))
            conn.execute(
                """
                INSERT INTO agent_daily_usage VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (day, profile_id, routine_id, private) DO UPDATE SET
                    tokens = tokens + excluded.tokens,
                    unpriced_tokens = unpriced_tokens + excluded.unpriced_tokens,
                    cost_nanos = cost_nanos + excluded.cost_nanos
                """,
                (day, profile_id, "" if private else routine_id, private, 0 if private else tokens,
                 tokens if cost is None else 0, cost or 0),
            )

    def usd_for_day(self, profile_id: str, day: str) -> float:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(SUM(cost_nanos), 0) FROM agent_daily_usage WHERE day = ? AND profile_id = ?",
                (day, profile_id),
            ).fetchone()
        return float(row[0]) / _NANOS_PER_USD

    def recent(self, today: date) -> list[JsonObject]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT day, profile_id, routine_id, tokens, unpriced_tokens, cost_nanos
                FROM agent_daily_usage WHERE day BETWEEN ? AND ? AND private = 0
                ORDER BY day DESC, profile_id, routine_id
                """,
                ((today - timedelta(days=29)).isoformat(), today.isoformat()),
            ).fetchall()
        return [{
            "day": row["day"], "profile_id": row["profile_id"], "routine_id": row["routine_id"],
            "tokens": row["tokens"], "unpriced_tokens": row["unpriced_tokens"],
            "cost_usd": row["cost_nanos"] / _NANOS_PER_USD if row["unpriced_tokens"] < row["tokens"] else None,
        } for row in rows]
