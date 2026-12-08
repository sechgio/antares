from __future__ import annotations

import json
import logging

from backend.core.agent import agent_chat
from backend.core.design import memory as design_memory
from backend.core.design import models
from backend.core.design.prompt import SYSTEM_PROMPT, tool_spec
from backend.core.design.types import JsonObject
from backend.core.integrations import ai_providers

logger = logging.getLogger(__name__)

_MAX_TOKENS = 16_000
_MAX_PROMPT_CHARS = 4_000
_MAX_REVIEW_IMAGES = 8
_REVIEW_DPI = 110
MAX_REFERENCE_IMAGES = 4
_MAX_REFERENCE_B64_CHARS = 4 * 1024 * 1024
_REFERENCE_TYPES = frozenset({"image/png", "image/jpeg", "image/webp", "image/gif"})


def _slide_images(pdf: bytes, limit: int) -> list[JsonObject]:
    import base64

    import pymupdf

    out: list[JsonObject] = []
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        for page in document:
            if len(out) >= limit:
                break
            pixmap = page.get_pixmap(dpi=_REVIEW_DPI, alpha=False)
            out.append({"media_type": "image/png", "data_b64": base64.b64encode(pixmap.tobytes("png")).decode("ascii")})
    return out
_REPAIR_TURNS = 2


class DesignGenerationError(ValueError):
    pass


def resolve_model(provider: str, model: str | None) -> str:
    if not isinstance(model, str) or not model.strip():
        default = str(ai_providers.public_state(provider).get("default_model") or "")
        model = default
    model = model.strip()
    if not model:
        raise DesignGenerationError(
            f"El proveedor {provider} no tiene modelo configurado. Elige uno en Ajustes."
        )
    return model


def reference_images(raw: object) -> list[JsonObject]:
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > MAX_REFERENCE_IMAGES:
        raise DesignGenerationError(f"Adjunta como máximo {MAX_REFERENCE_IMAGES} imágenes de referencia.")
    images: list[JsonObject] = []
    for item in raw:
        media_type = item.get("media_type") if isinstance(item, dict) else None
        data = item.get("data_b64") if isinstance(item, dict) else None
        if media_type not in _REFERENCE_TYPES or not isinstance(data, str) or not data:
            raise DesignGenerationError("Las referencias deben ser imágenes PNG, JPEG, WebP o GIF.")
        if len(data) > _MAX_REFERENCE_B64_CHARS:
            raise DesignGenerationError("Una imagen de referencia supera los 3 MB.")
        images.append({"media_type": media_type, "data_b64": data})
    return images


def build_instruction(prompt: str, page_preset: str | None, has_images: bool) -> str:
    text = " ".join(str(prompt or "").split())
    if not text:
        raise DesignGenerationError("Escribe qué quieres que presente el diseño.")
    parts = [text[:_MAX_PROMPT_CHARS]]
    if page_preset:
        parts.append(f"Usa el formato de página `{page_preset}`.")
    if has_images:
        parts.append(
            "Las imágenes adjuntas son referencias del usuario: toma de ellas el contenido, "
            "la paleta o el estilo que indique el brief."
        )
    return "\n\n".join(parts)


def _user_message(prompt: str, attempt: int, last_error: str | None) -> str:
    if attempt == 0:
        return prompt
    return (
        f"{prompt}\n\n"
        "Tu intento anterior no produjo un documento válido"
        + (f" ({last_error})" if last_error else "")
        + ". Vuelve a llamar a `create_design` con el documento completo, respetando el esquema."
    )


def _review_turn(provider: str, model: str, document: JsonObject, system: str) -> tuple[str, list[JsonObject]]:
    from backend.core.design.render import render_html
    from backend.utils.pdf_html import write_pdf_sanitized

    try:
        images = _slide_images(write_pdf_sanitized(render_html(document)), _MAX_REVIEW_IMAGES)
    except Exception as err:
        logger.info("[design.generate] no se pudo rasterizar para revisar: %s", err)
        return "", []
    if not images:
        return "", []

    try:
        reply = agent_chat.chat(
            provider,
            model,
            [
                {
                    "role": "user",
                    "content": (
                        "Estas son las diapositivas que has diseñado, ya renderizadas y en orden. "
                        "Revísalas como director de arte, sin cambiar lo que ya funciona.\n\n"
                        "Señala solo defectos objetivos y de impacto, con este formato por línea:\n"
                        "<diapositiva n>: <qué falla y cómo se corrige>\n\n"
                        "Céntrate en: texto cortado o desbordado, elementos solapados, contraste "
                        "insuficiente, jerarquía plana (todos los textos del mismo peso), "
                        "diapositivas vacías o que no aportan nada al mensaje, y maquetación "
                        "repetida en tres o más seguidas.\n\n"
                        "Si no ves ningún defecto real, responde exactamente: SIN_OBSERVACIONES"
                    ),
                    "images": images,
                }
            ],
            with_tools=False,
            system=system,
            max_tokens=_MAX_TOKENS,
        )
    except Exception as err:
        logger.info("[design.generate] revision no soportada: %s", err)
        return "", []

    critique = str(reply.get("text") or "").strip()
    if not critique or "SIN_OBSERVACIONES" in critique:
        return "", []
    return critique[:4_000], images


def generate_design(
    provider: str,
    prompt: str,
    model: str | None = None,
    *,
    page_preset: str | None = None,
    images: list[JsonObject] | None = None,
) -> JsonObject:
    instruction = build_instruction(prompt, page_preset, bool(images))
    text = " ".join(str(prompt).split())[:_MAX_PROMPT_CHARS]

    resolved_model = resolve_model(provider, model)
    ai_providers.get_provider(provider)

    spec = tool_spec()
    system = SYSTEM_PROMPT + design_memory.render_block(design_memory.get_design_memory().load())
    last_error: str | None = None
    candidate: JsonObject | None = None
    correction: JsonObject | None = None

    for attempt in range(_REPAIR_TURNS):
        first: JsonObject = {
            "role": "user",
            "content": instruction if correction else _user_message(instruction, attempt, last_error),
        }
        if images:
            first["images"] = images
        messages: list[JsonObject] = [first]
        if correction:
            messages.append(correction)
        try:
            reply = agent_chat.chat(
                provider,
                resolved_model,
                messages,
                with_tools=True,
                system=system,
                tools=[],
                extra_tools=[spec],
                max_tokens=_MAX_TOKENS,
            )
        except Exception:
            if candidate is None:
                raise
            logger.info("[design.generate] no se pudo corregir el diseño; se conserva el original")
            return candidate
        calls = [c for c in reply.get("calls") or [] if str(c.get("name") or "") == spec["name"]]
        if calls:
            payload = calls[0].get("params")
            slides = payload.get("slides") if isinstance(payload, dict) else None
            if isinstance(payload, dict) and isinstance(slides, list) and any(isinstance(slide, dict) for slide in slides):
                document = models.normalize_document(payload)
                document["prompt"] = text
                if page_preset:
                    document["page"] = models.normalize_page({"preset": page_preset})
                if not str(document.get("name") or "").strip():
                    document["name"] = "Diseño"
                if attempt == _REPAIR_TURNS - 1:
                    return document
                critique, images = _review_turn(provider, resolved_model, document, system)
                if not critique:
                    return document
                candidate = document
                correction = {
                    "role": "user",
                    "content": (
                        "Corrige solo los hallazgos de la revisión. Los renderizados adjuntos están en orden.\n"
                        + critique
                        + "\n\nDocumento original:\n"
                        + json.dumps(payload, ensure_ascii=False)
                        + "\n\nLlama a `create_design` con el documento corregido completo."
                    ),
                    "images": images,
                }
                continue
            last_error = "los argumentos de la herramienta no contenían diapositivas"
        elif str(reply.get("text") or "").strip():
            last_error = "respondiste con texto en vez de llamar a la herramienta"
        else:
            last_error = "la respuesta no contenía ninguna llamada a herramienta"

        logger.info("[design.generate] invalid turn %s/%s: %s", attempt + 1, _REPAIR_TURNS, last_error)

    if candidate is not None:
        return candidate
    raise DesignGenerationError(
        "El modelo no devolvió un diseño válido. "
        f"({last_error or 'motivo desconocido'}) "
        "Prueba con otro modelo o acorta la petición."
    )
