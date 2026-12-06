from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from backend.core.json_store import JsonDocumentStore

ReportDocument = dict[str, Any]
ReportNormalizer = Callable[[ReportDocument], ReportDocument]
EmptyReportFactory = Callable[[int], ReportDocument]
NextReportNumber = Callable[[list[ReportDocument]], int]


def next_report_number(reports: list[ReportDocument]) -> int:
    current = 0
    for report in reports:
        try:
            current = max(current, int(report.get("metadata", {}).get("informe_id", 0)))
        except (TypeError, ValueError):
            continue
    return current + 1


def store_path(db_path: str | Path | None, default: Path) -> str | Path:
    return default if db_path is None else db_path


class ReportStore(JsonDocumentStore):
    def __init__(
        self,
        db_path: str | Path,
        normalizer: ReportNormalizer,
        empty_factory: EmptyReportFactory,
        next_number: NextReportNumber,
    ) -> None:
        self._empty_factory = empty_factory
        self._next_number = next_number
        super().__init__(db_path, normalizer)

    def create(self, report: ReportDocument) -> ReportDocument:
        return self.insert(report)

    def create_empty(self) -> ReportDocument:
        with self._lock:
            next_number = self._next_number(list(self._items.values()))
            return self._commit(self._empty_factory(next_number))
