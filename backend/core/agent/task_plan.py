from __future__ import annotations

import json
import re
import unicodedata
from typing import TYPE_CHECKING

from backend.core.integrations.types import JsonObject
from backend.utils.paths import resource_path

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore

_CONTRACT = json.loads(resource_path("shared/agent-plan.json").read_text(encoding="utf-8"))
_STATUSES = tuple(_CONTRACT["statuses"])
_MAX_STEPS = int(_CONTRACT["max_steps"])
_MAX_TITLE_CHARS = int(_CONTRACT["max_title_chars"])
_MAX_EVIDENCE_CHARS = int(_CONTRACT["max_evidence_chars"])
_MAX_ID_CHARS = int(_CONTRACT["max_id_chars"])
_MAX_STEP_DEPENDENCIES = int(_CONTRACT["max_step_dependencies"])
_MAX_EVIDENCE_REF_CHARS = int(_CONTRACT["max_evidence_ref_chars"])
_EVIDENCE_REF_KINDS = tuple(_CONTRACT["evidence_ref_kinds"])
_DELEGATED_REF_KINDS = tuple(_CONTRACT["delegated_evidence_ref_kinds"])
_MAX_STATUS_CHARS = 60
_MAX_REFLECTION_CHARS = 600
_REFLECTION_FIELDS = ("unexpected_outcome", "relevant_instructions", "analysis", "conclusion", "next_step")

TOOL_SPECS: list[JsonObject] = [
    {
        "name": "task_plan",
        "gated": False,
        "module": "plan",
        "description": (
            "Plan · task_plan (sin efectos): crea con goal y steps. Desde tres pasos termina verificando el resultado. "
            "Admite reemplazar la lista o enviar solo updates con los campos cambiados por id. Usa dependencies. "
            "Mantén un solo paso «in_progress» y marca un paso «done» solo con la evidencia observada que lo comprueba"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "goal": {"type": "string", "description": "Objetivo verificable del encargo"},
                "done_when": {"type": "string", "maxLength": _CONTRACT["max_done_when_chars"]},
                "constraints": {"type": "array", "maxItems": _CONTRACT["max_constraints"],
                                "items": {"type": "string", "maxLength": _CONTRACT["max_constraint_chars"]}},
                "updates": {"type": "array", "minItems": 1, "maxItems": _MAX_STEPS,
                            "items": {"type": "object", "properties": {
                                "id": {"type": "string"}, "status": {"type": "string", "enum": list(_STATUSES)},
                                "title": {"type": "string"}, "evidence": {"type": "string"},
                                "evidence_ref": {"type": "object"}, "dependencies": {"type": "array", "items": {"type": "string"}},
                            }, "required": ["id"]}},
                "steps": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": _MAX_STEPS,
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {
                                "type": "string",
                                "description": "Identificador estable del paso; si lo omites se deriva del título",
                            },
                            "title": {"type": "string"},
                            "status": {"type": "string", "enum": list(_STATUSES)},
                            "evidence": {"type": "string", "description": "Qué observaste que demuestra el estado"},
                            "evidence_ref": {
                                "type": "object",
                                "properties": {
                                    "kind": {"type": "string", "enum": list(_EVIDENCE_REF_KINDS)},
                                    "ref": {"type": "string"},
                                    "session_id": {"type": "string", "description": "Delegación asignada al paso"},
                                },
                                "required": ["kind", "ref"],
                                "description": "Observación que prueba el paso: id de llamada, ruta, id de artefacto o página",
                            },
                            "dependencies": {
                                "type": "array",
                                "maxItems": _MAX_STEP_DEPENDENCIES,
                                "items": {"type": "string"},
                                "description": "Ids o títulos de pasos que deben estar «done» antes de empezar",
                            },
                        },
                        "required": ["title", "status"],
                    },
                },
            },
        },
    },
    {
        "name": "status_set",
        "gated": False,
        "module": "plan",
        "description": (
            "Estado · status_set (sin efectos): muestra al usuario, junto a tu avatar, qué haces ahora mismo. "
            "Escribe una frase corta en gerundio y en lenguaje cotidiano, sin nombres de herramientas, rutas ni "
            "comillas (p. ej. «Moviendo las fotos», «Quitando subcarpetas», «Revisando los totales»). Llámala en "
            "paralelo con la acción de la ronda. Actualiza el objetivo según lo averiguado, sin repetir la frase anterior"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "maxLength": _MAX_STATUS_CHARS, "description": "Frase en gerundio"},
            },
            "required": ["status"],
        },
    },
    {
        "name": "task_reflect",
        "gated": False,
        "module": "plan",
        "description": (
            "Reflexión · task_reflect (diario local si la memoria está activa): úsala ante un resultado inesperado o si una acción falla dos "
            "veces, antes de reintentar. Contrasta lo ocurrido con las instrucciones del usuario, saca una conclusión "
            "y decide un siguiente paso distinto del que falló. No la uses para narrar avances normales"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "unexpected_outcome": {
                    "type": "string",
                    "maxLength": _MAX_REFLECTION_CHARS,
                    "description": "Qué esperabas y qué ocurrió en realidad, con el dato observado",
                },
                "relevant_instructions": {
                    "type": "string",
                    "maxLength": _MAX_REFLECTION_CHARS,
                    "description": "Qué pidió o limitó el usuario que afecte a cómo seguir",
                },
                "analysis": {
                    "type": "string",
                    "maxLength": _MAX_REFLECTION_CHARS,
                    "description": "Causas posibles y qué evidencia apoya o descarta cada una",
                },
                "conclusion": {
                    "type": "string",
                    "maxLength": _MAX_REFLECTION_CHARS,
                    "description": "La causa más probable y qué cambia en tu enfoque",
                },
                "next_step": {
                    "type": "string",
                    "maxLength": _MAX_REFLECTION_CHARS,
                    "description": "La siguiente acción concreta, distinta de la que falló",
                },
            },
            "required": ["unexpected_outcome", "analysis", "next_step"],
        },
    },
]


def _slug(title: str, index: int) -> str:
    plain = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
    slug = "-".join(part for part in "".join(ch.lower() if ch.isalnum() else "-" for ch in plain).split("-") if part)
    return slug[:_MAX_ID_CHARS].strip("-") or f"paso-{index + 1}"


def _parse_steps(raw: list) -> tuple[list[JsonObject], dict[str, int], dict[str, int | None]]:
    steps: list[JsonObject] = []
    by_id: dict[str, int] = {}
    by_title: dict[str, int | None] = {}
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise ValueError("Cada paso necesita un título")
        title = str(item.get("title") or "").strip()
        if not title:
            raise ValueError("Cada paso necesita un título")
        title = title[:_MAX_TITLE_CHARS]
        status = str(item.get("status") or "pending")
        if status not in _STATUSES:
            raise ValueError(f"Estado no válido: {status}")
        evidence = str(item.get("evidence") or "").strip()[:_MAX_EVIDENCE_CHARS]
        if status == "done" and not evidence:
            raise ValueError(f"Indica la evidencia que comprueba «{title}» antes de marcarlo como hecho")
        evidence_ref = item.get("evidence_ref")
        if evidence_ref is not None:
            if not isinstance(evidence_ref, dict):
                raise ValueError(f"La evidence_ref de «{title}» debe ser un objeto con kind y ref")
            ref_kind = str(evidence_ref.get("kind") or "")
            if ref_kind not in _EVIDENCE_REF_KINDS:
                raise ValueError(
                    f"La evidence_ref de «{title}» admite kind {'/'.join(_EVIDENCE_REF_KINDS)}; ejemplo: "
                    '{"kind": "tool_call", "ref": "<id de la llamada que verificó el paso>"}'
                )
            ref_value = str(evidence_ref.get("ref") or "").strip()
            if not ref_value:
                raise ValueError(f"La evidence_ref de «{title}» necesita ref con la referencia a la observación")
            evidence_ref = {"kind": ref_kind, "ref": ref_value[:_MAX_EVIDENCE_REF_CHARS]}
            source_session = item["evidence_ref"].get("session_id")
            if source_session is not None:
                if not isinstance(source_session, str) or not 0 < len(source_session.strip()) <= 120:
                    raise ValueError(f"La evidence_ref de «{title}» necesita un session_id válido")
                if ref_kind not in _DELEGATED_REF_KINDS or not item.get("id"):
                    raise ValueError("La evidencia delegada requiere id del paso y un tool_call o artifact")
                evidence_ref["session_id"] = source_session.strip()
        step_id = str(item.get("id") or "").strip()[:_MAX_ID_CHARS] or _slug(title, index)
        key = step_id.casefold()
        if key in by_id:
            raise ValueError(f"El identificador «{step_id}» está repetido en el plan")
        raw_dependencies = item.get("dependencies")
        if raw_dependencies is None:
            raw_dependencies = []
        if not isinstance(raw_dependencies, list):
            raise ValueError(f"Las dependencias de «{title}» deben ser una lista de ids o títulos")
        if len(raw_dependencies) > _MAX_STEP_DEPENDENCIES:
            raise ValueError(f"«{title}» admite hasta {_MAX_STEP_DEPENDENCIES} dependencias")
        dependencies = []
        for dependency in raw_dependencies:
            dependency_id = str(dependency or "").strip()
            if not dependency_id:
                raise ValueError(f"La dependencia vacía de «{title}» no es válida")
            dependencies.append(dependency_id)
        title_key = title.casefold()
        by_title[title_key] = None if title_key in by_title else index
        by_id[key] = index
        step: JsonObject = {"id": step_id, "title": title, "status": status, "dependencies": dependencies}
        if evidence:
            step["evidence"] = evidence
        if evidence_ref is not None:
            step["evidence_ref"] = evidence_ref
        steps.append(step)
    return steps, by_id, by_title


def _resolve_dependencies(
    steps: list[JsonObject], by_id: dict[str, int], by_title: dict[str, int | None],
) -> list[list[int]]:
    resolved: list[list[int]] = []
    for index, step in enumerate(steps):
        targets: list[int] = []
        for dependency in step["dependencies"]:
            key = dependency.casefold()
            target_id = by_id.get(key)
            title_target = by_title.get(key)
            if key in by_title and title_target is None and target_id is None:
                raise ValueError(
                    f"La dependencia «{dependency}» de «{step['title']}» es ambigua porque varios pasos se titulan así; "
                    "usa el id del paso"
                )
            if target_id is not None and title_target is not None and target_id != title_target:
                raise ValueError(
                    f"La dependencia «{dependency}» de «{step['title']}» es ambigua; usa el id del paso"
                )
            target = target_id if target_id is not None else title_target
            if target is None:
                raise ValueError(f"El paso «{step['title']}» depende de «{dependency}», que no existe en el plan")
            if target == index:
                raise ValueError(f"El paso «{step['title']}» no puede depender de sí mismo")
            if target not in targets:
                targets.append(target)
        resolved.append(targets)
    return resolved


def _reject_cycles(steps: list[JsonObject], resolved: list[list[int]]) -> None:
    state = [0] * len(steps)

    def visit(node: int, path: list[int]) -> None:
        if state[node] == 1:
            start = path.index(node)
            cycle = " → ".join(steps[item]["id"] for item in [*path[start:], node])
            raise ValueError(f"El plan tiene dependencias circulares: {cycle}")
        if state[node] == 2:
            return
        state[node] = 1
        for dependency in resolved[node]:
            visit(dependency, [*path, node])
        state[node] = 2

    for index in range(len(steps)):
        visit(index, [])


def _result(goal: str, steps: list[JsonObject], resolved: list[list[int]]) -> JsonObject:
    titles = {step["id"]: step["title"] for step in steps}
    done_ids = {step["id"] for step in steps if step["status"] == "done"}
    remaining = [step for step in steps if step["status"] in {"pending", "in_progress"}]
    failed = [step for step in steps if step["status"] == "failed"]
    in_progress = [step for step in remaining if step["status"] == "in_progress"]
    resolved_by_id = {
        step["id"]: [steps[dependency]["id"] for dependency in dependencies]
        for step, dependencies in zip(steps, resolved, strict=True)
    }
    ready: list[str] = []
    blocked: list[JsonObject] = []
    for step in remaining:
        waiting = [dependency for dependency in resolved_by_id[step["id"]] if dependency not in done_ids]
        if waiting:
            blocked.append({"title": step["title"], "waiting_for": [titles[dependency] for dependency in waiting]})
        else:
            ready.append(step["title"])

    if failed:
        next_step = failed[0]["title"]
        next_text = "Corrige o replantea los pasos fallidos antes de terminar"
    elif in_progress:
        next_step = in_progress[0]["title"]
        if len(in_progress) > 1:
            next_text = (
                f"Mantén un solo paso in_progress; ahora hay {len(in_progress)}: "
                + ", ".join(step["title"] for step in in_progress)
            )
        else:
            next_text = f"Sigue con: {next_step}"
    elif ready:
        next_step = ready[0]
        next_text = f"Sigue con: {next_step}"
    elif remaining:
        next_step = remaining[0]["title"]
        waiting = next((item["waiting_for"] for item in blocked if item["title"] == next_step), [])
        next_text = (
            f"«{next_step}» espera a: {', '.join(waiting)}. Completa o replantea lo que falta."
            if waiting else f"Sigue con: {next_step}"
        )
    else:
        next_step = None
        next_text = "Todos los pasos tienen evidencia: comprueba el objetivo una última vez y resume el resultado"

    result: JsonObject = {
        "recorded": True,
        "plan": {"goal": goal, "steps": steps},
        "done": len(done_ids),
        "total": len(steps),
        "remaining": [step["title"] for step in remaining],
        "ready": ready,
        "needs_in_progress": bool(remaining) and not in_progress and not failed,
        "next_step": next_step,
        "next": next_text,
    }
    if failed:
        result["failed"] = [step["title"] for step in failed]
    if blocked:
        result["blocked"] = blocked
    return result


def _patch_steps(raw: list[JsonObject], updates: object) -> list[JsonObject]:
    if not isinstance(updates, list) or not 1 <= len(updates) <= _MAX_STEPS:
        raise ValueError("Indica los pasos que cambian")
    steps = [dict(step) for step in raw]
    by_id = {step.get("id"): step for step in steps}
    for patch in updates:
        key = patch.get("id") if isinstance(patch, dict) else None
        if not isinstance(key, str) or not key or key not in by_id:
            raise ValueError("El paso que quieres cambiar no existe")
        step = by_id[key]
        if patch.get("title", step.get("title")) != step.get("title") or patch.get("status") in {"pending", "in_progress"}:
            step.pop("evidence", None)
            step.pop("evidence_ref", None)
        step.update(patch)
    return steps


def _with_verification(raw: list[JsonObject], params: JsonObject) -> list[JsonObject]:
    if "updates" in params:
        raw = _patch_steps(raw, params["updates"])
    if len(raw) < _CONTRACT["verification_min_steps"] or not isinstance(raw[-1], dict):
        return raw
    title = str(raw[-1].get("title") or "")
    if re.search(r"\b(?:verific|comprob|comprueb|validar|revisar|contrastar|check|verify|validate|review|test)\w*", title, re.I):
        return raw
    if len(raw) >= _MAX_STEPS:
        raise ValueError("Reserva el último paso para comprobar el resultado")
    steps = _parse_steps(raw)[0]
    return [*raw, {"title": "Comprobar el resultado", "dependencies": [step["id"] for step in steps]}]


def _metadata(params: JsonObject) -> JsonObject:
    done = params.get("done_when", "")
    constraints = params.get("constraints", [])
    if not isinstance(done, str) or len(done) > _CONTRACT["max_done_when_chars"]:
        raise ValueError("El criterio de terminado no es válido")
    if not isinstance(constraints, list) or len(constraints) > _CONTRACT["max_constraints"] or any(
        not isinstance(item, str) or not item.strip() or len(item) > _CONTRACT["max_constraint_chars"] for item in constraints
    ):
        raise ValueError("Las restricciones deben ser una lista de textos breves")
    return {**({"done_when": done.strip()} if done.strip() else {}), **({"constraints": constraints} if constraints else {})}


def update(params: JsonObject) -> JsonObject:
    goal = str(params.get("goal") or "").strip()
    raw = params.get("steps")
    if not goal or not isinstance(raw, list) or not raw:
        raise ValueError("Indica el objetivo y al menos un paso")
    if len(raw) > _MAX_STEPS:
        raise ValueError(f"El plan admite hasta {_MAX_STEPS} pasos")
    steps, by_id, by_title = _parse_steps(_with_verification(raw, params))
    resolved = _resolve_dependencies(steps, by_id, by_title)
    _reject_cycles(steps, resolved)
    result = _result(goal, steps, resolved)
    result["plan"].update(_metadata(params))
    return result


def reflect(params: JsonObject, store: AgentStore, session_id: str, context: JsonObject | None = None) -> JsonObject:
    from .memory_reflections import record

    fields = {
        name: " ".join(str(params.get(name) or "").split())[:_MAX_REFLECTION_CHARS].rstrip()
        for name in _REFLECTION_FIELDS
    }
    if not fields["unexpected_outcome"] or not fields["next_step"]:
        raise ValueError("Indica qué resultado no esperabas y qué harás distinto a continuación")
    labels = ("Resultado", "Instrucciones", "Análisis", "Conclusión", "Próximo intento")
    content = "\n".join(f"{label} · {text}" for label, text in zip(labels, fields.values(), strict=True) if text)
    event = {"outcome": "requiere_accion", **(context or {}), "content": content}
    saved = record(store, session_id, event, manual=True)
    return {"recorded": saved == "saved", **fields, "next": f"Aplica ahora: {fields['next_step']}"}


def set_status(params: JsonObject) -> JsonObject:
    status = " ".join(str(params.get("status") or "").split()).strip(" .\"'«»")
    if not status:
        raise ValueError("Indica qué estás haciendo")
    status = status[:_MAX_STATUS_CHARS].rstrip()
    return {"status": status[0].upper() + status[1:]}
