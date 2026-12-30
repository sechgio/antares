from __future__ import annotations

import unicodedata
from collections.abc import Iterable

from backend.core.integrations.types import JsonObject

MAX_QUESTIONS = 8
REVERSIBLE = ("format", "order", "presentation")

TOOL_SPECS: list[JsonObject] = [{"name": "ask_user", "module": "documents", "gated": False,
    "description": "Agrupa dudas pendientes en una tarjeta. Explica el motivo y recomienda una opción si procede. "
                   "Usa etiquetas únicas de lecturas reales. Nunca pidas aprobaciones aquí. multiSelect permite varias respuestas.",
    "inputSchema": {"type": "object", "properties": {"questions": {"type": "array", "minItems": 1, "maxItems": MAX_QUESTIONS,
        "items": {"type": "object", "properties": {"id": {"type": "string"}, "prompt": {"type": "string"},
            "reason": {"type": "string", "maxLength": 300, "description": "Qué cambia con la respuesta"},
            "recommended": {"type": "string", "maxLength": 200, "description": "Etiqueta exacta de la opción recomendada"},
            "kind": {"type": "string", "enum": ["required", *REVERSIBLE],
                     "description": "Usa required para datos, destino, alcance, permisos o efectos irreversibles"},
            "assumption": {"type": "string", "maxLength": 300,
                           "description": "Supuesto al omitir, solo para formato, orden o presentación reversibles"},
            "header": {"type": "string", "maxLength": 40},
            "multiSelect": {"type": "boolean"},
            "options": {"type": "array", "maxItems": 10, "items": {"type": "object",
                "properties": {"label": {"type": "string"}, "description": {"type": "string"}}, "required": ["label"]}}},
            "required": ["id", "prompt"]}}},
        "required": ["questions"]}}]


def _validated_options(question: JsonObject, options: object) -> list[str | dict[str, str]]:
    if not isinstance(options, list) or len(options) > 10:
        raise ValueError("Opciones de pregunta inválidas")
    normalized: list[str | dict[str, str]] = []
    for value in options:
        if isinstance(value, str):
            if not value.strip() or len(value) > 200:
                raise ValueError("Opciones de pregunta inválidas")
            normalized.append(value)
            continue
        if isinstance(value, dict):
            label, description = value.get("label"), value.get("description")
            if not isinstance(label, str) or not label.strip() or len(label) > 200:
                raise ValueError("Opciones de pregunta inválidas")
            if description is not None and (not isinstance(description, str) or len(description) > 300):
                raise ValueError("Descripción de opción inválida")
            normalized.append({"label": label, **({"description": description} if isinstance(description, str) and description else {})})
            continue
        raise ValueError("Opciones de pregunta inválidas")
    labels = [option if isinstance(option, str) else option["label"] for option in normalized]
    if len({label.strip().casefold() for label in labels}) != len(labels):
        raise ValueError("Distingue cada opción en la etiqueta con carpeta, fecha, correo o cuenta")
    if "recommended" in question and question["recommended"] not in labels:
        raise ValueError("Recomienda una de las opciones disponibles")
    return normalized


def validate(params: JsonObject) -> list[JsonObject]:
    questions = params.get("questions")
    if not isinstance(questions, list) or not 1 <= len(questions) <= MAX_QUESTIONS:
        raise ValueError(f"Formula entre una y {MAX_QUESTIONS} preguntas")
    ids: set[str] = set()
    for question in questions:
        if not isinstance(question, dict):
            raise ValueError("Pregunta inválida")
        key, prompt = question.get("id"), question.get("prompt")
        options = question.get("options", [])
        header = question.get("header")
        multi = question.get("multiSelect", False)
        if not isinstance(key, str) or not key.strip() or key == "__proto__" or len(key) > 80 or key in ids:
            raise ValueError("ID de pregunta inválido o duplicado")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 1000:
            raise ValueError("Texto de pregunta inválido")
        if header is not None and (not isinstance(header, str) or len(header) > 40):
            raise ValueError("Encabezado de pregunta inválido")
        if not isinstance(multi, bool):
            raise ValueError("multiSelect debe ser verdadero o falso")
        normalized = _validated_options(question, options)
        for field in ("reason", "assumption"):
            if field in question:
                value = question[field]
                if not isinstance(value, str) or not value.strip() or len(value) > 300:
                    raise ValueError("Motivo o supuesto inválido")
        kind = question.get("kind", "required")
        if kind not in REVERSIBLE and (kind != "required" or "assumption" in question):
            raise ValueError("Solo se admiten supuestos de formato, orden o presentación reversibles")
        question["options"] = normalized
        if multi is False:
            question.pop("multiSelect", None)
        ids.add(key)
    if len({_identity(q) for q in questions}) != len(questions):
        raise ValueError("Agrupa las preguntas repetidas")
    return questions


def _identity(item: JsonObject) -> tuple[str, tuple[tuple[str, str], ...], bool]:
    prompt = unicodedata.normalize("NFKC", item["prompt"]).casefold()
    options = sorted((o, "") if isinstance(o, str) else (o["label"], o.get("description", ""))
                     for o in item.get("options", []))
    return " ".join(prompt.split()).strip("¿¡?!.;, "), tuple(options), bool(item.get("multiSelect"))


def pending(record: JsonObject) -> list[JsonObject]:
    return [q for q in record["questions"] if q["id"] not in record["answers"]
            and q["id"] not in record.get("omitted", []) and q["id"] not in record.get("resolved", [])]


def prepare(session_id: str, op_id: str, items: list[JsonObject], context: JsonObject | None,
            history: Iterable[JsonObject]) -> JsonObject:
    context = context or {}
    turn = context.get("turn")
    record: JsonObject = {"id": op_id, "session_id": session_id, "questions": items, "turn": turn,
                          "answers": {}, "omitted": [], "assumptions": {}, "resolved": []}
    wanted = {_identity(q): q for q in items}
    for previous in history:
        if previous.get("session_id") != session_id or previous.get("status") != "answered":
            continue
        for old in previous["questions"]:
            identity = _identity(old)
            if turn is not None and turn == previous.get("turn") and old["id"] in previous.get("omitted", []):
                for match in [key for key in wanted if key[0] == identity[0]]:
                    item = wanted.pop(match)
                    record["omitted"].append(item["id"])
                    assumed = previous.get("assumptions", {}).get(old["id"])
                    if match == identity and item.get("kind") in REVERSIBLE and assumed and assumed == item.get("assumption"):
                        record["assumptions"][item["id"]] = assumed
            elif identity in wanted and old["id"] in previous["answers"]:
                item = wanted.pop(identity)
                record["answers"][item["id"]] = previous["answers"][old["id"]]
        if not wanted:
            break
    record["resolved"] = [q["id"] for q in wanted.values() if q["id"] in context.get("resolved", [])]
    record["status"] = "pending" if pending(record) else "answered"
    return record


def answer(record: JsonObject, answers: JsonObject) -> None:
    items = pending(record)
    if not isinstance(answers, dict) or set(answers) != {q["id"] for q in items} or any(
        not isinstance(value, str) or (value != "" and not value.strip()) or len(value) > 12000
        for value in answers.values()
    ):
        raise ValueError("Responde u omite cada pregunta pendiente")
    for item in items:
        key = item["id"]
        if answers[key]:
            record["answers"][key] = answers[key]
        else:
            record["omitted"].append(key)
            if item.get("kind") in REVERSIBLE and item.get("assumption"):
                record["assumptions"][key] = item["assumption"]
    record["status"] = "answered"
