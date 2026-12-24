from __future__ import annotations

import csv
import re
import shutil
from collections.abc import Callable
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
from zipfile import ZipFile

import pymupdf
from openpyxl import load_workbook

from backend.core.informes_ot.cuadro import Record, associations, read
from backend.core.informes_ot.pdf import close_excel, excel, page_images, pdf_base64
from backend.core.informes_ot.workbook import consolidate, prepared_template, report_title
from backend.core.integrations.types import JsonObject
from backend.core.jobs import Job
from backend.ipc_protocol import send_notification


def archive(files: list[Path], destination: Path, limit: int) -> None:
    with TemporaryDirectory() as temp:
        path = Path(temp) / "Informes.zip"
        with ZipFile(path, "x") as bundle:
            for file in files:
                bundle.write(file, file.name)
        if path.stat().st_size <= limit:
            shutil.copyfile(path, destination / path.name)
            return
        with path.open("rb") as source:
            total = path.stat().st_size
            for part, start in enumerate(range(0, total, limit), 1):
                with (destination / f"Informes.zip.{part:03}").open("xb") as target:
                    remaining = min(total - start, limit)
                    while remaining:
                        block = source.read(min(remaining, 1024**2))
                        if not block:
                            raise OSError("El ZIP quedó incompleto")
                        target.write(block)
                        remaining -= len(block)


def selected(params: JsonObject) -> list[tuple[Record, list[Path]]]:
    records = read(Path(params["cuadro"]))
    source = {entry.record.row: entry for entry in associations(records, params["files"])}
    result = []
    for item in params["items"]:
        entry = source.get(item["row"])
        if entry is None or item["revision"] != entry.revision:
            raise ValueError("El cuadro cambió o las fotos ya no coinciden. Vuelve a revisar la asociación de fotos.")
        result.append((entry.record, [Path(params["files"][i]) for i in item["photos"][:3]]))
    if not result:
        raise ValueError("No hay OT seleccionadas")
    return sorted(result, key=lambda pair: pair[0].order())


def _name(record: Record, used: set[str]) -> str:
    stem = report_title(record, filename=True)
    name = stem
    i = 1
    while name.casefold() in used:
        i += 1
        name = f"{stem} ({i})"
    used.add(name.casefold())
    return name


def _merge(files: list[Path], output: Path) -> None:
    if output.suffix == ".xlsx":
        consolidate(files, output)
    else:
        with pymupdf.open() as document:
            for file in files:
                with pymupdf.open(file) as source:
                    document.insert_pdf(source)
            document.save(output, garbage=3, deflate=True)


def _safe(value: str) -> str:
    return "'" + value if re.match(r"^\s*[=+@-]", value) else value


def _publish_preview(job: Job, row: int, path: Path, convert: Callable[[Path, Path], None] | None) -> None:
    pdf = path.with_suffix(".pdf")
    event: JsonObject = {"row": row}
    try:
        if convert:
            convert(path, pdf)
        pages = page_images(pdf, live=True)
        if job.params.get("pdf_preview"):
            event["pdf_base64"] = pdf_base64(pdf, pages)
        event["pages"] = pages
    except Exception as exc:
        event["error"] = str(exc)
    if not job.state.cancel_requested:
        send_notification(f"job.{job.id}.preview", event)


def run(job: Job) -> None:
    params = job.params
    output = Path(params["output_folder"])
    if not output.is_absolute() or not output.is_dir():
        raise ValueError("Elige una carpeta de destino")
    rows = selected(params)
    template = prepared_template(Path(params["template"]))
    formats = [f for f in ("xlsx", "pdf") if params["format"] in (f, "both")]
    with TemporaryDirectory() as temp:
        work = Path(temp)
        done: list[tuple[Path, Record]] = []
        used: set[str] = set()
        errors: list[str] = []
        checks: list[list[str]] = []
        job.state.total = len(rows)
        live = params.get("live_preview", False)
        with ExitStack() as stack:
            convert = None
            if "pdf" in formats or live:
                stack.callback(close_excel)
                try:
                    convert = stack.enter_context(excel())
                except Exception as exc:
                    if "pdf" in formats:
                        raise
                    live = False
                    send_notification(f"job.{job.id}.preview", {"error": str(exc)})
            for record, photos in rows:
                if job.state.cancel_requested:
                    break
                name = _name(record, used)
                job.state.current_file = name
                path = work / (name + ".xlsx")
                try:
                    template.make(record, photos, path)
                    audit = template.verify(record, load_workbook(path).worksheets[0])
                    if convert and "pdf" in formats:
                        convert(path, path.with_suffix(".pdf"))
                    checks.extend([name, *line] for line in audit)
                    done.append((path, record))
                    if live and not job.state.cancel_requested:
                        _publish_preview(job, record.row, path, None if "pdf" in formats else convert)
                except Exception as exc:
                    errors.append(f"OT {record.text('OT')} (fila {record.row}): {exc}")
                with job.state._lock:
                    job.state.ok_count = len(done)
                    job.state.err_count = len(errors)
                    job.state.progress = round(100 * (len(done) + len(errors)) / len(rows))
                    job.result = {"errors": errors.copy()}
        if not done or job.state.cancel_requested:
            job.result = {"errors": errors, "cancelled": job.state.cancel_requested}
            return
        job.state.current_file = "Preparando archivos"
        exports = []
        for fmt in formats:
            files = [path.with_suffix("." + fmt) for path, _ in done]
            if params["mode"] != "consolidated":
                exports.extend(files)
            if params["mode"] != "individual":
                merged = work / ("Consolidado." + fmt)
                _merge(files, merged)
                if fmt == "xlsx":
                    sheets = load_workbook(merged).worksheets
                    for sheet, (_, record) in zip(sheets, done, strict=True):
                        checks.extend(["Consolidado", *line] for line in template.verify(record, sheet))
                exports.append(merged)
        report = work / "verificacion.csv"
        with report.open("x", newline="", encoding="utf-8-sig") as handle:
            writer = csv.writer(handle)
            writer.writerow(["Informe", "Fila", "OT", "Hoja", "Celda", "Campo", "Cuadro", "Generado", "Resultado"])
            writer.writerows([_safe(x) for x in line] for line in checks)
        exports.append(report)
        if job.state.cancel_requested:
            job.result = {"errors": errors, "cancelled": True}
            return
        folder = Path(mkdtemp(prefix="Informes OT ", dir=output))
        if params["zip"]:
            archive(exports, folder, int(params["limit"] * 1024**2))
        else:
            for file in exports:
                shutil.copyfile(file, folder / file.name)
        job.result = {"errors": errors, "folder": str(folder), "differences": sum(line[-1] != "OK" for line in checks)}
