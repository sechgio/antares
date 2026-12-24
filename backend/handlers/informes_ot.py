from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory

from backend.core.informes_ot.batch import run, selected
from backend.core.informes_ot.cuadro import read, review
from backend.core.informes_ot.pdf import excel, page_images, pdf_base64
from backend.core.informes_ot.workbook import prepared_template, report_title
from backend.core.integrations.types import JsonObject
from backend.core.jobs import get_job_manager


def inspect(params: JsonObject) -> JsonObject:
    prepared_template(Path(params["template"]))
    return {"rows": review(read(Path(params["cuadro"])), params["files"])}


def preview(params: JsonObject) -> JsonObject:
    record, photos = selected(params)[0]
    with TemporaryDirectory() as temp:
        path = Path(temp) / f"{report_title(record, filename=True)}.xlsx"
        pdf = path.with_suffix(".pdf")
        prepared_template(Path(params["template"])).make(record, photos, path)
        with excel() as convert:
            convert(path, pdf)
        pages = page_images(pdf, full=params.get("full_document", False))
        result: JsonObject = {"image": pages[-1]}
        if len(pages) == 3:
            result["first_pages"] = pages[:2]
        if params.get("pdf_preview"):
            result["pdf_base64"] = pdf_base64(pdf, pages)
        return result


def start(params: JsonObject) -> JsonObject:
    return get_job_manager().create_job("informes_ot", params, run)


HANDLERS = {"informes_ot_review": inspect, "informes_ot_preview": preview, "informes_ot_start": start}
