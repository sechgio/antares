from __future__ import annotations

import base64
import logging
from typing import Any, cast

from backend.core.design import canvas as design_canvas_module
from backend.core.design import generate as design_generate_module
from backend.core.design import models
from backend.core.design.canvas_export import board_png, canvas_print_html
from backend.core.design.legacy_decks import migrate_legacy_decks_once
from backend.core.design.memory import get_design_memory
from backend.core.design.qa import run_preflight
from backend.core.design.render import render_html
from backend.core.design.store import get_design_store
from backend.core.design.types import JsonObject
from backend.core.exceptions import NotFoundError, ValidationError
from backend.core.observability import log_event
from backend.handlers.common import validate_params, with_locale
from backend.utils.atomic_write import atomic_output_file
from backend.utils.pdf_html import write_pdf_sanitized
from backend.utils.validators import sanitizar_nombre

logger = logging.getLogger(__name__)

MAX_PROMPT_CHARS = 4_000
_PDF_EXTENSION = ".pdf"


def _store() -> Any:
    return get_design_store()


def _require_document(design_id: str) -> JsonObject:
    document = _store().get_document(design_id)
    if document is None:
        raise NotFoundError(f"No existe el diseño: {design_id}")
    return cast("JsonObject", document)


def _document_from_params(params: JsonObject) -> JsonObject:
    raw = params.get("document")
    if isinstance(raw, dict) and raw:
        return models.normalize_document(raw)
    design_id = str(params.get("id") or "").strip()
    if not design_id:
        raise ValidationError("Se requiere 'document' o 'id'")
    return _require_document(design_id)


def _filename_for(document: JsonObject, output_path: str | None) -> str:
    stem = sanitizar_nombre(str(document.get("name") or "diseno")).strip() or "diseno"
    if output_path:
        candidate = sanitizar_nombre(output_path).strip()
        if candidate.lower().endswith(_PDF_EXTENSION):
            return candidate
        return f"{candidate}{_PDF_EXTENSION}"
    return f"{stem}{_PDF_EXTENSION}"


@with_locale
@validate_params()
def design_list(params: JsonObject) -> JsonObject:
    return {"designs": _store().list_documents()}


@with_locale
@validate_params("id")
def design_get(params: JsonObject) -> JsonObject:
    design_id = str(params.get("id") or "").strip()
    if not design_id:
        raise ValidationError("Falta 'id'")
    return {"document": _require_document(design_id)}


@with_locale
@validate_params()
def design_create_empty(params: JsonObject) -> JsonObject:
    name = params.get("name")
    document = _store().create_empty(name if isinstance(name, str) else None)
    return {"document": document}


@with_locale
@validate_params("document")
def design_save(params: JsonObject) -> JsonObject:
    raw = params.get("document")
    if not isinstance(raw, dict) or not str(raw.get("id") or "").strip():
        raise ValidationError("Se requiere 'document' con 'id'")
    try:
        saved = _store().save_document(models.normalize_document(raw))
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc
    return {"document": saved}


@with_locale
@validate_params("id")
def design_delete(params: JsonObject) -> JsonObject:
    design_id = str(params.get("id") or "").strip()
    if not design_id:
        raise ValidationError("Falta 'id'")
    if not _store().delete_document(design_id):
        raise NotFoundError(f"No existe el diseño: {design_id}")
    return {"deleted": True, "id": design_id}


def _brief_from_params(params: JsonObject) -> tuple[str, str, str | None, str | None, list[JsonObject]]:
    provider = str(params.get("provider") or "").strip()
    if not provider:
        raise ValidationError("Falta 'provider'")
    prompt = params.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValidationError("Falta 'prompt'")
    if len(prompt) > MAX_PROMPT_CHARS:
        raise ValidationError(f"El prompt supera los {MAX_PROMPT_CHARS} caracteres")
    model = params.get("model")
    preset = params.get("page_preset")
    page_preset = preset.strip() if isinstance(preset, str) and preset.strip() in models.PAGE_PRESETS else None
    try:
        images = design_generate_module.reference_images(params.get("images"))
    except design_generate_module.DesignGenerationError as exc:
        raise ValidationError(str(exc)) from exc
    return provider, prompt, model if isinstance(model, str) else None, page_preset, images


@with_locale
@validate_params("prompt", "provider")
def design_generate(params: JsonObject) -> JsonObject:
    provider, prompt, model, page_preset, images = _brief_from_params(params)
    log_event(
        logger,
        logging.INFO,
        "design.generate.started",
        provider=provider,
        page_preset=page_preset or models.DEFAULT_PAGE_PRESET,
    )
    try:
        document = design_generate_module.generate_design(
            provider,
            prompt,
            model,
            page_preset=page_preset,
            images=images,
        )
    except design_generate_module.DesignGenerationError as exc:
        log_event(logger, logging.WARNING, "design.generate.failed", provider=provider, reason=str(exc)[:200])
        raise ValidationError(str(exc)) from exc

    document["id"] = _store().new_id()
    saved = _store().save_document(document)
    log_event(
        logger,
        logging.INFO,
        "design.generate.succeeded",
        design_id=saved["id"],
        slides=len(saved["slides"]),
        provider=provider,
    )
    return {"document": saved}


@with_locale
@validate_params()
def design_render_html(params: JsonObject) -> JsonObject:
    document = _document_from_params(params)
    return {
        "html": render_html(document),
        "slideCount": len(document.get("slides") or []),
        "page": document.get("page"),
    }


@with_locale
@validate_params()
def design_export_pdf(params: JsonObject) -> JsonObject:
    document = _document_from_params(params)
    output_path = params.get("output_path")
    output_path = output_path.strip() if isinstance(output_path, str) and output_path.strip() else None

    render = render_html(document, notes=True) if params.get("notes") is True else render_html(document)
    pdf = write_pdf_sanitized(render)
    filename = _filename_for(document, output_path)

    if output_path is None:
        return {
            "pdf_base64": base64.b64encode(pdf).decode("ascii"),
            "filename": filename,
        }

    with atomic_output_file(
        output_path,
        extension=_PDF_EXTENSION,
        overwrite=bool(params.get("overwrite")),
        write_token=params.get("_write_token"),
        authorization=params.get("_pdf_output_authorization"),
        contents=pdf,
    ) as target:
        saved_path = str(target.destination)
    return {"filename": filename, "saved_path": saved_path}


@with_locale
@validate_params()
def design_preflight(params: JsonObject) -> JsonObject:
    document = _document_from_params(params)
    return run_preflight(document)


@with_locale
@validate_params()
def design_memory_get(params: JsonObject) -> JsonObject:
    return {"memory": get_design_memory().load()}


@with_locale
@validate_params("text")
def design_memory_add(params: JsonObject) -> JsonObject:
    memory = get_design_memory().add(str(params.get("text") or ""))
    return {"memory": memory, "noteCount": len(memory["notes"])}


@with_locale
@validate_params("id")
def design_memory_update(params: JsonObject) -> JsonObject:
    try:
        memory = get_design_memory().update(str(params.get("id") or ""), str(params.get("text") or ""))
    except LookupError as exc:
        raise NotFoundError(str(exc)) from exc
    return {"memory": memory}


@with_locale
@validate_params("id")
def design_memory_delete(params: JsonObject) -> JsonObject:
    try:
        memory = get_design_memory().delete(str(params.get("id") or ""))
    except LookupError as exc:
        raise NotFoundError(str(exc)) from exc
    return {"memory": memory}


@with_locale
@validate_params()
def design_memory_clear(params: JsonObject) -> JsonObject:
    return {"memory": get_design_memory().clear()}


def _for_editor(params: JsonObject, result: JsonObject) -> JsonObject:
    if params.get("refs") is True:
        return result
    return {**result, "canvas": design_canvas_module.get_canvas_store().inline(result["canvas"])}


def _require_canvas_id(params: JsonObject) -> str:
    canvas_id = str(params.get("id") or "").strip()
    if not canvas_id:
        raise ValidationError("Falta 'id'")
    return canvas_id


@with_locale
@validate_params()
def design_canvas_list(params: JsonObject) -> JsonObject:
    store = design_canvas_module.get_canvas_store()
    migrate_legacy_decks_once(_store(), store)
    return {"canvases": store.list_canvases()}


@with_locale
@validate_params("id")
def design_canvas_get(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    canvas = design_canvas_module.get_canvas_store().get(canvas_id)
    if canvas is None:
        raise NotFoundError(f"No existe el lienzo: {canvas_id}")
    return _for_editor(params, {"canvas": canvas})


@with_locale
@validate_params()
def design_canvas_create_empty(params: JsonObject) -> JsonObject:
    title = params.get("title")
    return _for_editor(
        params,
        {"canvas": design_canvas_module.get_canvas_store().create_empty(title if isinstance(title, str) else None)},
    )


@with_locale
@validate_params("canvas")
def design_canvas_save(params: JsonObject) -> JsonObject:
    raw = params.get("canvas")
    if not isinstance(raw, dict) or not str(raw.get("id") or "").strip():
        raise ValidationError("Se requiere 'canvas' con 'id'")
    base = params.get("base_revision")
    try:
        return _for_editor(
            params,
            design_canvas_module.get_canvas_store().save(
                raw, base_revision=base if isinstance(base, int) and not isinstance(base, bool) else None
            ),
        )
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("id")
def design_canvas_export_pdf(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    canvas = design_canvas_module.get_canvas_store().get(canvas_id)
    if canvas is None:
        raise NotFoundError(f"No existe el lienzo: {canvas_id}")
    if not canvas["order"]:
        raise ValidationError("El lienzo no tiene artboards que exportar")
    pdf = write_pdf_sanitized(canvas_print_html(design_canvas_module.get_canvas_store().inline(canvas)))
    name = sanitizar_nombre(str(canvas["title"])) or "lienzo"
    return {"pdf_base64": base64.b64encode(pdf).decode("ascii"), "filename": f"{name}.pdf"}


@with_locale
@validate_params("id", "board")
def design_canvas_export_png(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    store = design_canvas_module.get_canvas_store()
    canvas = store.get(canvas_id)
    if canvas is None:
        raise NotFoundError(f"No existe el lienzo: {canvas_id}")
    board = str(params.get("board") or "")
    if board not in canvas["boards"]:
        raise NotFoundError(f"No existe el artboard: {board}")
    png = board_png(store.inline(canvas), board, write_pdf_sanitized)
    name = sanitizar_nombre(str(canvas["boards"][board].get("title") or board.removesuffix(".html"))) or "artboard"
    return {"png_base64": base64.b64encode(png).decode("ascii"), "filename": f"{name}.png"}


@with_locale
@validate_params("id", "session_id")
def design_canvas_bind(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    try:
        return _for_editor(
            params,
            {
                "canvas": design_canvas_module.get_canvas_store().bind_session(
                    canvas_id, str(params.get("session_id") or "")
                )
            },
        )
    except KeyError as exc:
        raise NotFoundError(f"No existe el lienzo: {canvas_id}") from exc
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("id")
def design_canvas_view(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    board, path, label = (params.get(key) for key in ("board", "path", "label"))
    try:
        design_canvas_module.get_canvas_store().set_view(
            canvas_id,
            board if isinstance(board, str) else "",
            path if isinstance(path, str) else "",
            label if isinstance(label, str) else "",
        )
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc
    return {"ok": True}


@with_locale
@validate_params("id")
def design_canvas_history(params: JsonObject) -> JsonObject:
    return {"versions": design_canvas_module.get_canvas_store().history(_require_canvas_id(params))}


@with_locale
@validate_params("id", "version_id")
def design_canvas_restore(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    try:
        return _for_editor(
            params,
            {"canvas": design_canvas_module.get_canvas_store().restore(canvas_id, str(params.get("version_id") or ""))},
        )
    except KeyError as exc:
        raise NotFoundError("No existe esa versión del lienzo") from exc
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("id")
def design_canvas_delete(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    if not design_canvas_module.get_canvas_store().delete(canvas_id):
        raise NotFoundError(f"No existe el lienzo: {canvas_id}")
    return {"deleted": True, "id": canvas_id}


@with_locale
@validate_params("names")
def design_canvas_assets(params: JsonObject) -> JsonObject:
    names = params.get("names")
    if not isinstance(names, list) or len(names) > design_canvas_module.MAX_ASSETS_PER_CALL:
        raise ValidationError("Se requiere 'names' con hasta 50 imágenes")
    store = design_canvas_module.get_canvas_store()
    out: JsonObject = {}
    for name in names:
        data = store.asset(str(name))
        if data is not None:
            out[str(name)] = base64.b64encode(data).decode("ascii")
    return {"assets": out}


@with_locale
@validate_params()
def design_canvas_trash(params: JsonObject) -> JsonObject:
    return {"canvases": design_canvas_module.get_canvas_store().trash()}


@with_locale
@validate_params("id")
def design_canvas_trash_restore(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    try:
        return _for_editor(params, {"canvas": design_canvas_module.get_canvas_store().restore_deleted(canvas_id)})
    except KeyError as exc:
        raise NotFoundError(f"No está en la papelera: {canvas_id}") from exc
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("id")
def design_canvas_trash_purge(params: JsonObject) -> JsonObject:
    canvas_id = _require_canvas_id(params)
    if not design_canvas_module.get_canvas_store().purge_deleted(canvas_id):
        raise NotFoundError(f"No está en la papelera: {canvas_id}")
    return {"deleted": True, "id": canvas_id}


HANDLERS = {
    "design_list": design_list,
    "design_get": design_get,
    "design_create_empty": design_create_empty,
    "design_delete": design_delete,
    "design_save": design_save,
    "design_canvas_list": design_canvas_list,
    "design_canvas_get": design_canvas_get,
    "design_canvas_create_empty": design_canvas_create_empty,
    "design_canvas_save": design_canvas_save,
    "design_canvas_delete": design_canvas_delete,
    "design_canvas_assets": design_canvas_assets,
    "design_canvas_trash": design_canvas_trash,
    "design_canvas_trash_restore": design_canvas_trash_restore,
    "design_canvas_trash_purge": design_canvas_trash_purge,
    "design_canvas_bind": design_canvas_bind,
    "design_canvas_view": design_canvas_view,
    "design_canvas_export_pdf": design_canvas_export_pdf,
    "design_canvas_export_png": design_canvas_export_png,
    "design_canvas_history": design_canvas_history,
    "design_canvas_restore": design_canvas_restore,
    "design_generate": design_generate,
    "design_render_html": design_render_html,
    "design_export_pdf": design_export_pdf,
    "design_preflight": design_preflight,
    "design_memory_get": design_memory_get,
    "design_memory_add": design_memory_add,
    "design_memory_update": design_memory_update,
    "design_memory_delete": design_memory_delete,
    "design_memory_clear": design_memory_clear,
}
