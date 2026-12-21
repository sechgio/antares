from __future__ import annotations

import logging
import sys
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any

from backend.core.json_store import JsonDocumentStore

ReportDocument = dict[str, Any]
ReportNormalizer = Callable[[ReportDocument], ReportDocument]
EmptyReportFactory = Callable[[int], ReportDocument]
NextReportNumber = Callable[[list[ReportDocument]], int]


def resolve_report_store_paths(
    db_path: str | Path | None,
    default_path: str | Path,
    default_user_data_path: str | Path,
    legacy_path: str | Path,
) -> tuple[Path, Path | None]:
    path = Path(db_path) if db_path is not None else Path(default_path)
    legacy = (
        Path(legacy_path)
        if db_path is None
        and not getattr(sys, "frozen", False)
        and path == Path(default_user_data_path)
        else None
    )
    return path, legacy


def next_report_number(reports: list[ReportDocument]) -> int:
    current = 0
    for report in reports:
        try:
            current = max(current, int(report.get("metadata", {}).get("informe_id", 0)))
        except (TypeError, ValueError):
            logging.getLogger(__name__).warning("Se omitió un número de informe inválido al calcular el siguiente.")
            continue
    return current + 1


class ReportStore(JsonDocumentStore):
    def __init__(
        self,
        db_path: str | Path,
        normalizer: ReportNormalizer,
        empty_factory: EmptyReportFactory,
        next_number: NextReportNumber,
        legacy_path: str | Path | None = None,
    ) -> None:
        self._empty_factory = empty_factory
        self._next_number = next_number
        super().__init__(db_path, normalizer, legacy_path=legacy_path)

    def _normalize_new(self, report: ReportDocument) -> ReportDocument:
        normalized = self._normalizer(deepcopy(report))
        if str(normalized["id"]) in self._items:
            raise ValueError("Ya existe un informe con este identificador")
        return normalized

    def create(self, report: ReportDocument) -> ReportDocument:
        with self._lock:
            normalized = self._normalize_new(report)
            return self._commit(normalized)

    def _next_empty(self) -> ReportDocument:
        next_number = self._next_number(list(self._items.values()))
        document = self._empty_factory(next_number)
        while str(document["id"]) in self._items:
            next_number += 1
            document = self._empty_factory(next_number)
        return document

    def create_empty(self) -> ReportDocument:
        with self._lock:
            document = self._next_empty()
            return self._commit(document)
