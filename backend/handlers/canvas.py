from __future__ import annotations

import contextlib
import logging
import uuid
from pathlib import Path
from typing import Any

from backend.core import canvas as _canvas_core
from backend.core.canvas.asset_publication import protect_canvas_asset_publication
from backend.core.canvas.store import (
    DOCUMENT_SPILL_PREFIX,
    HISTORY_SPILL_PREFIX,
    MAX_CANVAS_DOCUMENT_BYTES,
    MAX_CANVAS_HISTORY_BYTES,
    CanvasDocumentTooLargeError,
    encode_canvas_json,
)
from backend.core.exceptions import MemoryPressureError, NotFoundError, UnsupportedFormatVersionError, ValidationError
from backend.core.observability import log_event
from backend.core.scheduler import (
    MEMORY_PRESSURE_RETRY_AFTER_MS,
    MEMORY_PRESSURE_THRESHOLD_MB,
    _available_bytes,
    is_memory_pressure,
)
from backend.handlers.common import validate_params, with_locale
from backend.utils.atomic_write import atomic_output_file
from backend.utils.validators import sanitizar_nombre

logger = logging.getLogger(__name__)


def _spill_file_path(doc_id: str, suffix: str = ".json", *, legacy: bool = False) -> Path:
    store = _canvas_core.get_canvas_store()
    spill_dir = store.spill_dir
    safe_id = store._spill_id(doc_id)
    if legacy:
        return spill_dir / f"{safe_id}{suffix}"
    prefix = HISTORY_SPILL_PREFIX if suffix == "_history.json" else DOCUMENT_SPILL_PREFIX
    return spill_dir / f"{prefix}{safe_id}.json"


def _spill_payload(doc_id: str, payload: dict[str, Any], suffix: str = ".json") -> str | None:
    try:
        with _canvas_core.get_canvas_store()._recovery_lock(doc_id):
            max_bytes = MAX_CANVAS_HISTORY_BYTES if suffix == "_history.json" else MAX_CANVAS_DOCUMENT_BYTES
            encoded = encode_canvas_json(payload)
            if len(encoded) > max_bytes:
                log_event(
                    logger,
                    logging.WARNING,
                    "canvas.spill_rejected",
                    outcome="rejected",
                    bytes=len(encoded),
                    message=f"canvas spill rejected above storage budget: doc_id={Path(str(doc_id)).name} suffix={suffix} bytes={len(encoded)} max={max_bytes}",
                )
                return None
            final = _spill_file_path(doc_id, suffix)
            final.parent.mkdir(parents=True, exist_ok=True)
            tmp = final.with_name(f"{final.name}.{uuid.uuid4().hex}.tmp")
            try:
                with protect_canvas_asset_publication(encoded):
                    tmp.write_bytes(encoded)
                    tmp.replace(final)
            except OSError:
                with contextlib.suppress(OSError):
                    tmp.unlink(missing_ok=True)
                raise
        return str(final)
    except Exception as exc:
        log_event(
            logger,
            logging.WARNING,
            "canvas.spill_failed",
            outcome="failed",
            message=f"canvas spill failed for {doc_id}: {exc}",
        )
        return None


def _cleanup_spill(doc_id: str, suffix: str = ".json") -> None:
    for path in {_spill_file_path(doc_id, suffix), _spill_file_path(doc_id, suffix, legacy=True)}:
        try:
            path.unlink(missing_ok=True)
        except OSError as exc:
            log_event(
                logger,
                logging.WARNING,
                "canvas.spill_cleanup_failed",
                outcome="failed",
                message=f"canvas spill cleanup failed for {doc_id}{suffix}: {exc}",
            )


def _memory_pressure_mb() -> int | None:
    if not is_memory_pressure():
        return None
    return (_available_bytes() or 0) // (1024 * 1024)


def _raise_memory_pressure(available_mb: int, spill_path: str | None, context: str, retry_hint: str) -> None:
    raise MemoryPressureError(
        f"Memoria baja ({available_mb}MB < {MEMORY_PRESSURE_THRESHOLD_MB}MB): {retry_hint}",
        details={
            "available_mb": available_mb,
            "threshold_mb": MEMORY_PRESSURE_THRESHOLD_MB,
            "retry_after_ms": MEMORY_PRESSURE_RETRY_AFTER_MS,
            "spill_path": spill_path,
            "context": context,
        },
    )


def _check_memory_pressure_or_spill(document: dict[str, Any] | None = None, *, context: str = "canvas_save") -> None:
    available_mb = _memory_pressure_mb()
    if available_mb is None:
        return
    spill_path: str | None = None
    if isinstance(document, dict):
        doc_id = str(document.get("id") or "unknown")
        spill_path = _spill_payload(doc_id, document, suffix=".json")
        if spill_path:
            log_event(
                logger,
                logging.WARNING,
                "canvas.memory_pressure_spill",
                outcome="degraded",
                message=f"canvas memory_pressure spill: context={context} doc_id={Path(doc_id).name} available_mb={available_mb}",
            )
    if spill_path is None:
        log_event(
            logger,
            logging.WARNING,
            "canvas.memory_pressure_rejected",
            outcome="rejected",
            message=f"canvas memory_pressure: context={context} available_mb={available_mb} < {MEMORY_PRESSURE_THRESHOLD_MB}",
        )
    _raise_memory_pressure(available_mb, spill_path, context, f"reintente en {MEMORY_PRESSURE_RETRY_AFTER_MS}ms")


def _check_history_memory_pressure(doc_id: str, past: Any, future: Any) -> None:
    available_mb = _memory_pressure_mb()
    if available_mb is None:
        return
    spill_path = _spill_payload(str(doc_id), {"past": past, "future": future}, suffix="_history.json")
    if spill_path:
        log_event(
            logger,
            logging.WARNING,
            "canvas.history_memory_pressure_spill",
            outcome="degraded",
            message=f"canvas history memory_pressure spill: doc_id={Path(str(doc_id)).name} available_mb={available_mb}",
        )
    _raise_memory_pressure(
        available_mb,
        spill_path,
        "canvas_save_history",
        f"historial en espera, reintente en {MEMORY_PRESSURE_RETRY_AFTER_MS}ms",
    )

@with_locale
def canvas_list(params: dict[str, Any]) -> dict[str, Any]:
    return {"documents": _canvas_core.get_canvas_store().list_documents()}


@with_locale
def canvas_bootstrap(params: dict[str, Any]) -> dict[str, Any]:
    store = _canvas_core.get_canvas_store()
    documents = store.list_documents()
    latest = max(documents, key=lambda d: d.get("updatedAt") or "", default=None)
    document = None
    if latest:
        try:
            document = store.get(str(latest["id"]))
        except UnsupportedFormatVersionError:
            logger.warning("canvas bootstrap: latest document uses a newer format; skipping auto-open")
    return {"documents": documents, "document": document}


@with_locale
@validate_params("id")
def canvas_get(params: dict[str, Any]) -> dict[str, Any]:
    doc_id = str(params["id"])
    store = _canvas_core.get_canvas_store()
    document = store.get(doc_id)
    if document is None:
        raise NotFoundError(
            "Documento no encontrado", details={"local_absence_confirmed": store.confirms_document_absent(doc_id)},
        )
    return {"document": document}


def _document_meta(document: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": document.get("id"),
        "name": document.get("name"),
        "updatedAt": document.get("updatedAt"),
        "version": document.get("version"),
        "page": document.get("page"),
        "pages": document.get("pages"),
    }


@with_locale
@validate_params("document")
def canvas_save(params: dict[str, Any]) -> dict[str, Any]:
    document = params["document"]
    if not isinstance(document, dict):
        raise ValidationError("document debe ser un objeto")
    _check_memory_pressure_or_spill(None if "expected_updated_at" in params else document, context="canvas_save")
    touch = params.get("touch", True)
    if not isinstance(touch, bool):
        touch = True
    expected_updated_at = params.get("expected_updated_at")
    if "expected_updated_at" in params and not isinstance(expected_updated_at, str):
        raise ValidationError("expected_updated_at debe ser un texto")
    try:
        saved = _canvas_core.get_canvas_store().save(document, touch=touch, expected_updated_at=expected_updated_at)
    except ValueError as exc:
        details = None
        if isinstance(exc, CanvasDocumentTooLargeError):
            details = {"limit_bytes": MAX_CANVAS_DOCUMENT_BYTES}
        raise ValidationError(str(exc), details=details) from exc
    _cleanup_spill(str(document.get("id") or "unknown"))
    if params.get("slim"):
        return {"document": _document_meta(saved), "slim": True}
    return {"document": saved}

@with_locale
def canvas_create(params: dict[str, Any]) -> dict[str, Any]:
    name = str(params.get("name") or "Sin título")
    document = _canvas_core.get_canvas_store().create(name=name)
    return {"document": document}


@with_locale
@validate_params("id")
def canvas_delete(params: dict[str, Any]) -> dict[str, Any]:
    doc_id = str(params["id"])
    deleted = _canvas_core.get_canvas_store().delete(doc_id)
    if not deleted:
        raise NotFoundError("Documento no encontrado")
    return {"success": True, "deleted_id": doc_id}


@with_locale
@validate_params("id")
def canvas_duplicate(params: dict[str, Any]) -> dict[str, Any]:
    doc_id = str(params["id"])
    name = params.get("name")
    document = _canvas_core.get_canvas_store().duplicate(doc_id, name=str(name) if name else None)
    return {"document": document}


_MAX_INLINE_PDF_BYTES = 40 * 1024 * 1024


@with_locale
@validate_params("document")
def canvas_export_cmyk_pdf(params: dict[str, Any]) -> dict[str, Any]:
    import base64
    import uuid

    from backend.core.canvas.models import normalize_document
    from backend.core.cmyk_pdf.renderer import CanvasCmykRenderer
    from backend.utils.paths import user_data_path

    document = normalize_document(params["document"])
    contexts = params.get("contexts") or []
    if not isinstance(contexts, list):
        contexts = []
    if len(contexts) > 50:
        raise ValueError("Demasiados contextos (máx 50)")
    pages = document.get("pages") or []
    pair_context_pages = bool(params.get("pair_context_pages", False))
    if pair_context_pages and len(contexts) == len(pages):
        output_pages = len(pages)
    else:
        output_pages = len(contexts) * max(1, len(pages))
    if output_pages > 200:
        raise ValueError("Demasiadas páginas a exportar (máx 200)")
    if isinstance(params.get("localImagePaths"), dict) and len(params["localImagePaths"]) > 64:
        raise ValueError("Demasiadas imágenes locales (máx 64)")
    if isinstance(params.get("localImagePaths"), dict) and not all(
        isinstance(k, str) and isinstance(v, str) and v
        for k, v in params["localImagePaths"].items()
    ):
        raise ValueError("localImagePaths debe ser un mapa de token a ruta")
    color_profile = str(params.get("color_profile") or "cmyk_iso_coated_v2")
    dpi = int(params.get("dpi") or 300)
    bleed_mm = float(params.get("bleed_mm") or 0.0)
    show_crop_marks = bool(params.get("show_crop_marks", False))
    canvas_manifest_b64 = params.get("canvas_manifest_b64")
    filename = sanitizar_nombre(Path(str(params.get("filename") or "canvas_cmyk.pdf")).name) or "canvas_cmyk.pdf"
    if not filename.lower().endswith(".pdf"):
        filename += ".pdf"
    output_path = params.get("outputPath")
    local_image_paths = params.get("localImagePaths") or {}

    renderer = CanvasCmykRenderer(
        document=document,
        contexts=contexts,
        color_profile=color_profile,
        dpi=dpi,
        bleed_mm=bleed_mm,
        show_crop_marks=show_crop_marks,
        pair_context_pages=pair_context_pages,
        canvas_manifest_b64=canvas_manifest_b64,
    )
    pdf_bytes = renderer.render(local_image_paths=local_image_paths)

    if output_path:
        resolved = str(params.get("_resolved_output_path") or output_path).strip()
        with atomic_output_file(
            resolved,
            extension=".pdf",
            overwrite=True,
            write_token=params.get("_write_token"),
            authorization=params.get("_pdf_output_authorization"),
            contents=pdf_bytes,
        ) as target:
            out = target.destination
        return {
            "filename": out.name,
            "saved_path": str(out),
        }

    if len(pdf_bytes) > _MAX_INLINE_PDF_BYTES:
        if params.get("_inline_only") is True:
            raise ValueError("El PDF supera 40 MiB; reduce las imágenes o usa salida individual")
        out_dir = user_data_path("canvas/out")
        out_dir.mkdir(parents=True, exist_ok=True)
        safe_filename = sanitizar_nombre(Path(filename).name) or "canvas_cmyk.pdf"
        tmp_out = out_dir / f"{uuid.uuid4().hex[:12]}_{safe_filename}"
        tmp_out.write_bytes(pdf_bytes)
        return {
            "filename": safe_filename,
            "saved_path": str(tmp_out),
        }

    encoded = base64.b64encode(pdf_bytes).decode("ascii")
    return {
        "filename": filename,
        "pdf_base64": encoded,
    }


@with_locale
@validate_params("id")
def canvas_get_history(params: dict[str, Any]) -> dict[str, Any]:
    doc_id = str(params["id"])
    history_data = _canvas_core.get_canvas_store().get_history(doc_id)
    return history_data


@with_locale
@validate_params("id")
def canvas_save_history(params: dict[str, Any]) -> dict[str, Any]:
    doc_id = str(params["id"])
    past = params.get("past") or []
    future = params.get("future") or []
    if not isinstance(past, list) or not isinstance(future, list):
        msg = "past and future must be arrays"
        raise ValueError(msg)
    _check_history_memory_pressure(doc_id, past, future)
    store = _canvas_core.get_canvas_store()
    try:
        if "base_digest" in params or "past_prefix" in params or "future_prefix" in params:
            past_prefix = params.get("past_prefix")
            future_prefix = params.get("future_prefix")
            base_digest = params.get("base_digest")
            if not isinstance(past_prefix, int) or not isinstance(future_prefix, int) or not isinstance(base_digest, str):
                raise ValueError("Delta de historial Canvas inválido")
            store.save_history_delta(
                doc_id,
                past_prefix=past_prefix,
                past_suffix=past,
                future_prefix=future_prefix,
                future_suffix=future,
                base_digest=base_digest,
            )
        else:
            store.save_history(doc_id, past, future)
    except ValueError as exc:
        raise ValidationError(str(exc), details={"limit_bytes": MAX_CANVAS_HISTORY_BYTES}) from exc
    _cleanup_spill(doc_id, "_history.json")
    result: dict[str, Any] = {"success": True}  # allowlist: dict[str, Any]
    if params.get("include_digest") is True or "base_digest" in params:
        result["digest"] = store.get_history_digest(doc_id)
    return result

_MAX_EMBED_PDF_BYTES = 150 * 1024 * 1024


@with_locale
@validate_params()
def canvas_embed_pdf_manifest(params: dict[str, Any]) -> dict[str, Any]:  # allowlist: dict[str, Any] — frontera IPC validada por @validate_params
    import base64 as _base64

    import pymupdf

    from backend.core.cmyk_pdf.renderer import _CANVAS_MANIFEST_FILENAME, decode_canvas_manifest

    pdf_b64 = params.get("pdf_base64")
    if not isinstance(pdf_b64, str) or not pdf_b64:
        raise ValueError("PDF requerido para adjuntar el manifiesto")
    if len(pdf_b64) > ((_MAX_EMBED_PDF_BYTES + 2) // 3) * 4:
        raise ValueError("El PDF supera el límite de 150 MB")
    try:
        pdf_bytes = _base64.b64decode(pdf_b64, validate=True)
    except Exception as exc:
        raise ValueError("pdf_base64 no es base64 válido") from exc
    if not pdf_bytes or len(pdf_bytes) > _MAX_EMBED_PDF_BYTES:
        raise ValueError("El PDF supera el límite de 150 MB")
    if not pdf_bytes.startswith(b"%PDF-"):
        raise ValueError("El contenido no es un PDF válido")
    manifest = decode_canvas_manifest(params.get("canvas_manifest_b64"))
    if manifest is None:
        raise ValueError("canvas_manifest_b64 requerido")

    pdf = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        pdf.embfile_add(
            _CANVAS_MANIFEST_FILENAME,
            manifest,
            filename=_CANVAS_MANIFEST_FILENAME,
            ufilename=_CANVAS_MANIFEST_FILENAME,
            desc="Antares Canvas document manifest",
        )
        result = pdf.tobytes(clean=True, deflate=True)
    finally:
        pdf.close()
    return {"pdf_base64": _base64.b64encode(result).decode("ascii")}


HANDLERS = {
    "canvas_list": canvas_list,
    "canvas_bootstrap": canvas_bootstrap,
    "canvas_get": canvas_get,
    "canvas_save": canvas_save,
    "canvas_create": canvas_create,
    "canvas_delete": canvas_delete,
    "canvas_duplicate": canvas_duplicate,
    "canvas_export_cmyk_pdf": canvas_export_cmyk_pdf,
    "canvas_embed_pdf_manifest": canvas_embed_pdf_manifest,
    "canvas_get_history": canvas_get_history,
    "canvas_save_history": canvas_save_history,
}
