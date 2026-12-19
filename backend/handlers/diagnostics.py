from __future__ import annotations

import logging
import os
from typing import Any

from backend.core.scheduler import get_scheduler
from backend.utils.secondary_errors import report_secondary_failure
from backend.utils.timestamps import utc_now_iso


def _process_snapshot() -> dict[str, Any]:
    snapshot: dict[str, Any] = {
        "pid": os.getpid(),
        "rss_bytes": None,
        "cpu_percent": None,
        "thread_count": None,
    }
    try:
        import psutil

        process = psutil.Process()
        snapshot["rss_bytes"] = int(process.memory_info().rss)
        snapshot["cpu_percent"] = round(float(process.cpu_percent(interval=None)), 2)
        snapshot["thread_count"] = int(process.num_threads())
    except (ImportError, OSError, RuntimeError, ValueError):
        logging.getLogger(__name__).warning("No se pudieron leer las métricas del proceso.")
    return snapshot


def _temporary_storage_snapshot() -> dict[str, Any]:
    import shutil
    import tempfile

    snapshot: dict[str, Any] = {
        "free_bytes": None,
        "total_bytes": None,
        "used_percent": None,
    }
    with report_secondary_failure("No se pudo consultar el espacio en disco."):
        usage = shutil.disk_usage(tempfile.gettempdir())
        snapshot["free_bytes"] = int(usage.free)
        snapshot["total_bytes"] = int(usage.total)
        if usage.total > 0:
            snapshot["used_percent"] = round((usage.total - usage.free) * 100 / usage.total, 2)
    return snapshot


def diagnostics_snapshot(params: dict[str, Any]) -> dict[str, Any]:
    del params
    return {
        "component": "backend",
        "timestamp": utc_now_iso(),
        "scheduler": get_scheduler().metrics(),
        "process": _process_snapshot(),
        "temporary_storage": _temporary_storage_snapshot(),
    }


HANDLERS = {
    "diagnostics_snapshot": diagnostics_snapshot,
}
