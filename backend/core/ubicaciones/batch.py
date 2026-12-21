from __future__ import annotations

import base64
import json
import os
import re
import stat
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import asdict, dataclass
from hashlib import file_digest, sha256
from pathlib import Path
from threading import Lock
from uuid import uuid4

from backend.core.exceptions import ValidationError
from backend.core.ubicaciones.client import _coerce_coord
from backend.core.ubicaciones.geocode import build_geocode_query

MAX_BATCH_ROWS = 10_000
_MAX_OPEN_BYTES = 20 * 1024 * 1024
_FINGERPRINT_RE = re.compile(r"[a-f0-9]{64}")
_pdf_receipts: OrderedDict[str, tuple[Path, tuple[int, int, int, int], str]] = OrderedDict()
_pdf_lock = Lock()


@dataclass
class BatchRow:
    sheet: str
    row: int
    code: str
    codeId: str
    fingerprint: str
    state: str
    reason: str | None = None
    filename: str | None = None
    pdfReceipt: str | None = None
    page: int | None = None


def _normalize_batch_value(value: object) -> object:
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def make_row(
    sheet: str, index: int, data: dict, state: str, reason: str | None = None,
) -> BatchRow:
    normalized = {key: _normalize_batch_value(value) for key, value in data.items()}
    identity = json.dumps(normalized, default=str, sort_keys=True, ensure_ascii=False).encode()
    code = str(normalized["cod_componente"])
    code_label = code if len(code) <= 128 else f"{code[:127]}…"
    code_id = sha256(code.encode()).hexdigest()
    return BatchRow(sheet, index + 2, code_label, code_id, sha256(identity).hexdigest(), state, reason)


def row_selector(request: dict, rows: list[BatchRow]) -> set[int]:
    expected = request.get("rows")
    if not isinstance(expected, list) or len(expected) != len(rows) or not rows:
        raise ValidationError("Cambió el número de filas. Revisa el lote completo antes de generar.")
    selected: set[int] = set()
    for actual, prior in zip(rows, expected, strict=True):
        if (
            not isinstance(prior, dict)
            or prior.get("row") != actual.row
            or prior.get("sheet") != actual.sheet
            or prior.get("codeId") != actual.codeId
            or not isinstance(prior.get("fingerprint"), str)
            or not _FINGERPRINT_RE.fullmatch(prior["fingerprint"])
            or type(prior.get("selected")) is not bool
        ):
            raise ValidationError("Cambió la hoja o la identidad de una fila. Revisa el lote completo.")
        if (request["action"] == "generate" or not prior["selected"]) and prior["fingerprint"] != actual.fingerprint:
            raise ValidationError(f"Cambió la fila {actual.row} de «{actual.sheet}». Revisa el lote completo.")
        if prior["selected"]:
            selected.add(actual.row)
    if not selected or (request["action"] == "generate" and len(selected) != len(rows)):
        raise ValidationError("No hay una selección válida de filas para generar.")
    return selected


def batch_rows(rows: list[BatchRow]) -> list[dict]:
    return [asdict(row) for row in rows]


def _signature(info: os.stat_result) -> tuple[int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def register_pdf(file: Path) -> str:
    info = file.stat(follow_symlinks=False)
    if not stat.S_ISREG(info.st_mode):
        raise ValidationError("La salida no es un PDF local válido.")
    if info.st_size > _MAX_OPEN_BYTES:
        raise ValidationError("El PDF supera el límite de la vista previa.")
    signature = _signature(info)
    with file.open("rb") as source:
        if _signature(os.fstat(source.fileno())) != signature:
            raise ValidationError("El PDF cambió antes de confirmar la vista previa.")
        content = source.read(_MAX_OPEN_BYTES + 1)
        if _signature(os.fstat(source.fileno())) != signature or len(content) != info.st_size:
            raise ValidationError("El PDF cambió antes de confirmar la vista previa.")
    key = uuid4().hex
    with _pdf_lock:
        _pdf_receipts[key] = (file.resolve(strict=True), signature, sha256(content).hexdigest())
        while len(_pdf_receipts) > MAX_BATCH_ROWS:
            _pdf_receipts.popitem(last=False)
    return key


def attach_pdf_receipt(row: BatchRow, path: Path) -> None:
    row.filename = path.name
    row.pdfReceipt = None
    try:
        row.pdfReceipt = register_pdf(path)
        row.reason = None
    except ValidationError as exc:
        row.reason = f"{exc} Revisa el PDF en la carpeta de salida."
    except OSError:
        row.reason = "No se pudo preparar la vista previa. Revisa el PDF en la carpeta de salida."


def open_pdf(output_dir: object, key: object) -> dict[str, str]:
    if not isinstance(output_dir, str) or not output_dir or not isinstance(key, str):
        raise ValidationError("No hay un comprobante válido para abrir el PDF.")
    with _pdf_lock:
        record = _pdf_receipts.get(key)
    if record is None:
        raise ValidationError("La vista previa caducó. Abre el PDF en la carpeta de salida.")
    file, expected, digest = record
    if file.parent != Path(output_dir).resolve():
        raise ValidationError("El PDF no pertenece a la carpeta de salida seleccionada.")
    if expected[2] > _MAX_OPEN_BYTES:
        raise ValidationError("El PDF es demasiado grande para abrirlo aquí. Usa la carpeta de salida.")
    try:
        if file.is_symlink():
            raise ValidationError("El PDF se movió o cambió desde que se generó.")
        with file.open("rb") as source:
            if _signature(os.fstat(source.fileno())) != expected:
                raise ValidationError("El PDF se movió o cambió desde que se generó.")
            content = source.read(_MAX_OPEN_BYTES + 1)
            if _signature(os.fstat(source.fileno())) != expected or sha256(content).hexdigest() != digest:
                raise ValidationError("El PDF cambió durante la lectura.")
    except OSError as exc:
        raise ValidationError("No se pudo abrir el PDF en la carpeta de salida.") from exc
    return {"filename": file.name, "pdfBase64": base64.b64encode(content).decode("ascii")}


def batch_action(payload: dict) -> dict | None:
    batch = payload.get("batch")
    if batch is None:
        return None
    if not isinstance(batch, dict) or batch.get("action") not in ("review", "generate", "retry", "open"):
        raise ValidationError("Acción del lote de Ubicaciones no válida.")
    return batch


def classify_coordinates(datos: dict, geocode_enabled: bool) -> tuple[str, str | None]:
    if _coerce_coord(datos["lat"], limit=90) is not None and _coerce_coord(datos["lon"], limit=180) is not None:
        return "ready", None
    if geocode_enabled and build_geocode_query(datos.get("direccion"), datos.get("localidad"), datos.get("distrito")):
        return "geocode", "Se buscarán coordenadas con la dirección al generar."
    reason = "Faltan coordenadas válidas" if not geocode_enabled else "Faltan coordenadas válidas y dirección"
    return "omitted", reason


def check_file_revision(excel_path: str, expected: object = None) -> str:
    with Path(excel_path).open("rb") as source:
        revision = file_digest(source, "sha256").hexdigest()
    if expected is not None and revision != expected:
        raise ValidationError("El Excel cambió desde la revisión. Vuelve a revisar el lote.")
    return revision


def batch_revision(excel_path: str, batch: dict) -> str:
    expected = batch.get("revision")
    if batch["action"] == "generate" and not isinstance(expected, str):
        raise ValidationError("Revisa el lote antes de generar.")
    return check_file_revision(excel_path, expected)


def process_batch_rows(
    records: list[dict], receipts: list[BatchRow], selected: set[int] | None,
    geocode_enabled: bool, geocode_country: str | None,
    try_geocode: Callable[..., tuple[float, float] | None], geocode_failure: Callable[[dict], dict[str, str]],
) -> tuple[list[dict], int, list[dict[str, str]]]:
    valid_rows: list[dict] = []
    geocodificados = 0
    geocode_failures: list[dict[str, str]] = []
    for index, datos in enumerate(records):
        if selected is not None and index + 2 not in selected:
            continue
        lat = _coerce_coord(datos["lat"], limit=90)
        lon = _coerce_coord(datos["lon"], limit=180)
        if lat is None or lon is None:
            geocoded = try_geocode(datos, enabled=geocode_enabled, country=geocode_country)
            if geocoded is not None:
                lat, lon = geocoded
                datos["_geocoded_by"] = "nominatim"
                geocodificados += 1
            elif geocode_enabled:
                geocode_failures.append(geocode_failure(datos))
        if lat is None or lon is None:
            if receipts:
                state, reason = classify_coordinates(datos, geocode_enabled)
                receipts[index].state = "omitted"
                receipts[index].reason = "No se pudieron resolver las coordenadas de la dirección" if state == "geocode" else reason
            continue
        datos["lat"] = lat
        datos["lon"] = lon
        if receipts:
            datos["_batch_row_index"] = index
        valid_rows.append(datos)
    return valid_rows, geocodificados, geocode_failures


def review_batch(
    records: list[dict], receipts: list[BatchRow], geocode_enabled: bool, revision: str, headers: list[str],
) -> dict:
    for datos, receipt in zip(records, receipts, strict=True):
        receipt.state, receipt.reason = classify_coordinates(datos, geocode_enabled)
    return {"batchRevision": revision, "batchRows": batch_rows(receipts), "batchHeaders": headers}


def record_render(
    data: dict, receipts: list[BatchRow], ok: bool, path: Path | None, page: int | None = None,
) -> None:
    if not receipts:
        return
    row = receipts[data["_batch_row_index"]]
    row.state = "written" if ok else "failed"
    row.reason = None if ok else "No se pudo generar el PDF"
    row.page = page
    if path is not None:
        attach_pdf_receipt(row, path)


def attach_consolidated(receipts: list[BatchRow], path: str | None) -> None:
    if not receipts or not path:
        return
    for row in receipts:
        if row.state == "written":
            attach_pdf_receipt(row, Path(path))
            receipt_key, reason = row.pdfReceipt, row.reason
            break
    else:
        return
    for row in receipts:
        if row.state == "written":
            row.pdfReceipt = receipt_key
            row.reason = reason
            row.filename = Path(path).name


def omitted_row_count(total: int, valid: int) -> dict[str, int]:
    omitted = total - valid
    return {"omitidasSinCoordenadas": omitted} if omitted > 0 else {}


def empty_export_result(
    output_dir: str, consolidated: bool, omitted: dict[str, int], geocode_enabled: bool,
    geocode_failures: list[dict[str, str]], rows: list[BatchRow], selected: set[int] | None,
) -> dict:
    if selected is None and not (geocode_enabled and geocode_failures):
        raise ValueError("No hay filas con coordenadas validas para generar.")
    result = {
        "generados": 0,
        "fallidos": 0,
        "outputDir": output_dir,
        "consolidado": consolidated,
        "consolidatedPath": None,
        "geocodificados": 0,
        "geocodeFailures": geocode_failures,
        **omitted,
    }
    if selected is not None:
        result["batchRows"] = batch_rows([row for row in rows if row.row in selected])
    return result
