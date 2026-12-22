from __future__ import annotations

import csv
import re
import shutil
from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory, mkdtemp
from zipfile import ZipFile

import pymupdf
from openpyxl import load_workbook

from backend.core.informes_ot.cuadro import Record, read
from backend.core.informes_ot.pdf import excel
from backend.core.informes_ot.workbook import Template, consolidate, report_number
from backend.core.integrations.types import JsonObject
from backend.core.jobs import Job
from backend.utils.validators import sanitizar_nombre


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
    source = {r.row: r for r in read(Path(params["cuadro"]))}
    result = []
    for item in params["items"]:
        row = source.get(item["row"])
        if row is None or item["revision"] != row.revision():
            raise ValueError("El cuadro cambió. Vuelve a cargarlo para revisar la asociación de fotos.")
        result.append((row, [Path(params["files"][i]) for i in item["photos"][:3]]))
    if not result:
        raise ValueError("No hay OT seleccionadas")
    return sorted(result, key=lambda pair: pair[0].order())


def _name(record: Record, used: set[str]) -> str:
    stem = f"INFORME {sanitizar_nombre(report_number(record))} - SGIO {sanitizar_nombre(record.text('SGIO'))}"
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


def run(job: Job) -> None:
    params = job.params
    output = Path(params["output_folder"])
    if not output.is_absolute() or not output.is_dir():
        raise ValueError("Elige una carpeta de destino")
    rows = selected(params)
    template = Template(Path(params["template"]))
    formats = [f for f in ("xlsx", "pdf") if params["format"] in (f, "both")]
    with TemporaryDirectory() as temp:
        work = Path(temp)
        done: list[tuple[Path, Record]] = []
        used: set[str] = set()
        errors: list[str] = []
        checks: list[list[str]] = []
        job.state.total = len(rows)
        with excel() if "pdf" in formats else nullcontext() as convert:
            for record, photos in rows:
                if job.state.cancel_requested:
                    break
                name = _name(record, used)
                job.state.current_file = name
                path = work / (name + ".xlsx")
                try:
                    template.make(record, photos, path)
                    audit = template.verify(record, load_workbook(path).worksheets[0])
                    if convert:
                        convert(path, path.with_suffix(".pdf"))
                    checks.extend([name, *line] for line in audit)
                    done.append((path, record))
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
