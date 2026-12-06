from __future__ import annotations

from pathlib import Path

from backend.core.informes_v2.models import InformeV2, create_empty_report
from backend.core.report_store import ReportStore, next_report_number
from backend.utils.lazy import LazySingleton
from backend.utils.paths import user_data_path

DEFAULT_DB_PATH = user_data_path("informes_v2.json")

class InformesV2DB(ReportStore):
    not_found_template = "Informe no encontrado: {id}"

    def __init__(self, db_path: str | Path | None = None) -> None:
        super().__init__(
            db_path if db_path is not None else DEFAULT_DB_PATH,
            InformeV2.normalize,
            create_empty_report,
            next_report_number,
        )


_db_singleton = LazySingleton(InformesV2DB)


def get_informes_v2_db(db_path: str | Path | None = None) -> InformesV2DB:
    return _db_singleton.get(db_path)
