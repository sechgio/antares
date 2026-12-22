from __future__ import annotations

import base64
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf

from backend.core.informes_ot.batch import run, selected
from backend.core.informes_ot.cuadro import read, review
from backend.core.informes_ot.pdf import excel
from backend.core.informes_ot.workbook import Template
from backend.core.integrations.types import JsonObject
from backend.core.jobs import get_job_manager


def inspect(params: JsonObject) -> JsonObject:
    Template(Path(params["template"]))
    return {"rows": review(read(Path(params["cuadro"])), params["files"])}


def preview(params: JsonObject) -> JsonObject:
    record, photos = selected(params)[0]
    with TemporaryDirectory() as temp:
        path = Path(temp) / "Informe.xlsx"
        pdf = path.with_suffix(".pdf")
        Template(Path(params["template"])).make(record, photos, path)
        with excel() as convert:
            convert(path, pdf)
        with pymupdf.open(pdf) as doc:
            data = doc[2].get_pixmap(dpi=120).tobytes("png")
            return {"image": "data:image/png;base64," + base64.b64encode(data).decode("ascii")}


def start(params: JsonObject) -> JsonObject:
    return get_job_manager().create_job("informes_ot", params, run)


HANDLERS = {"informes_ot_review": inspect, "informes_ot_preview": preview, "informes_ot_start": start}
