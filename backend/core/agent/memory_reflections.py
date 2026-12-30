from __future__ import annotations

import uuid
from typing import TYPE_CHECKING

from backend.core.agent.memory import (
    INFERRED_DAYS,
    MAX_TITLE,
    MemoryStore,
    _clean,
    _journal_date,
    _key,
    _now,
    _provenance,
    _steps,
)
from backend.core.integrations.types import JsonObject

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore


def _lesson(mem: MemoryStore, store: AgentStore, session: str, turn: JsonObject,
            journal: JsonObject) -> JsonObject | None:
    lesson = turn.get("lesson")
    if not isinstance(lesson, dict):
        return None
    kind = lesson.get("kind")
    profile = mem._profiles.get(session)
    source: JsonObject = {"kind": "agent", "session_id": session, "via": "reflection", "journal_ids": [journal["id"]]}
    try:
        title = _clean(lesson.get("title"), "el título", MAX_TITLE)
        if kind == "preference":
            text = _clean(lesson.get("quote"), "la cita", 240)
            if text != turn.get("correction") or not turn.get("message_id"):
                return None
            source["message_id"] = _clean(turn["message_id"], "el mensaje", 120)
            data: JsonObject = {"content": text}
        elif kind == "procedure":
            text = _clean(turn.get("next_step"), "la lección", 300)
            steps = _steps(lesson.get("steps"))
            ids = turn.get("call_ids")
            if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
                return None
            if any(s["tool"] not in turn.get("tools", []) or s["tool"].startswith("task_") for s in steps):
                return None
            evidence, accounts = mem.procedure_receipts(store, session, steps, set(ids))
            source["op_ids"] = evidence
            data = {"when": text, "steps": steps, "accounts": accounts, "templates": [],
                    "tool_versions": {s["tool"]: mem._tool_versions.get(s["tool"]) for s in steps}}
        else:
            return None
    except ValueError:
        return None
    if mem._blocked_candidate(title, text, profile, lambda i: mem._visible(i, session)):
        return None
    for item in mem._items.values():
        if item["kind"] != kind or item.get("profile_id") != profile:
            continue
        old = item["versions"][-1]
        same = _key(old.get("content") or old.get("when") or "") == _key(text)
        if same and item.get("pending_lesson") and mem._pending(item) and item["status"] == "active":
            if kind == "procedure" and old["steps"] != data["steps"]:
                return None
            return item
        if same or item["key"] == _key(title):
            return None
    if mem._auto_full(profile):
        return None
    item = mem._create(kind, title, data, source)
    item.update(pending_lesson=True, expires_at=_now() + INFERRED_DAYS * 86400000)
    return item


def record(store: AgentStore, session: str, turn: JsonObject, *, manual: bool = False) -> str:
    from backend.core.agent.memory import memory_for

    mem = memory_for(store)
    with mem._lock:
        if (turn.get("private") or session in mem._incognito or session in mem._read_only or mem._scopes.get(session) == "none"
                or ("profile_id" in turn and mem._profiles.get(session) != turn["profile_id"])):
            return "rejected"
        turn_id = _clean(turn.get("turn_id") or uuid.uuid4().hex, "el turno", 120)
        outcome = turn.get("outcome")
        if outcome not in ("exito", "fallo", "requiere_accion", "corregido"):
            raise ValueError("Resultado de reflexión inválido")
        if not isinstance(turn.get("tools", []), list):
            raise ValueError("Herramientas de reflexión inválidas")
        tools = list(dict.fromkeys(_clean(tool, "la herramienta", 120) for tool in turn.get("tools", [])))
        source = {"kind": "agent", "session_id": session, "turn_id": turn_id,
                  "via": "task_reflect" if manual else "reflection", "outcome": outcome, "tools": tools}
        if turn.get("work_id"):
            source["work_id"] = _clean(turn["work_id"], "el expediente", 120)
        prior = []
        if not manual:
            for item in mem._items.values():
                if not item.get("reflection"):
                    continue
                origin = item["versions"][-1]["source"]
                if origin.get("session_id") != session or origin.get("turn_id") != turn_id:
                    continue
                if origin["via"] == "reflection":
                    return "deduplicated"
                prior.append(origin)
        content = turn.get("content")
        journal = None
        if content:
            content = _clean(content, "la reflexión", 3200 if manual else 2000)
            label = {"exito": "Éxito", "fallo": "Fallo", "requiere_accion": "Requiere acción", "corregido": "Corrección"}
            title = "Reflexión · " + ("Reintento" if manual else label[outcome]) + " · " + turn_id[-12:]
            profile = mem._profiles.get(session)
            if (mem._auto_full(profile)
                    or mem._blocked_candidate(title, content, profile, lambda i: mem._visible(i, session))):
                return "rejected"
            journal = mem._create("journal", title, {"date": _journal_date(None), "content": content}, source)
            journal["reflection"] = True
            if not manual:
                candidate = _lesson(mem, store, session, turn, journal)
                if candidate:
                    journal["lesson_id"] = candidate["id"]
        for origin in prior:
            origin.update(outcome=outcome, tools=tools)
        if journal or prior:
            mem._write()
            return "saved"
        return "deduplicated"


def repeated_lessons(mem: MemoryStore, profile: str, actions: list[JsonObject]) -> bool:
    from .memory_review import track

    groups: dict[str, dict[tuple[str, str], str]] = {}
    for journal in mem._items.values():
        lesson = journal.get("lesson_id")
        if not lesson or journal.get("profile_id") != profile or not mem._available(journal, None):
            continue
        source = journal["versions"][-1]["source"]
        session = source.get("session_id")
        if source.get("via") != "reflection" or session in mem._incognito or session in mem._read_only or mem._scopes.get(session) == "none":
            continue
        task = ("work", source["work_id"]) if source.get("work_id") else (session, source["turn_id"])
        groups.setdefault(lesson, {})[task] = journal["id"]
    changed = False
    for key, tasks in groups.items():
        item = mem._items.get(key)
        if (len(tasks) < 2 or not item or item["status"] != "active" or not mem._pending(item)
                or item.get("profile_id") != profile or mem._expired(item)):
            continue
        version = item["versions"][-1]
        origin = version["source"]
        ids = list(tasks.values())
        if origin.get("journal_ids") == ids:
            continue
        version["source"] = _provenance({**origin, "journal_ids": ids})
        version["origin_sessions"] = list(dict.fromkeys(
            mem._items[ref]["versions"][-1]["source"]["session_id"] for ref in ids))
        item["updated_at"] = _now()
        action = {"action": "lesson", "title": item["title"], "memory_id": key,
                  "content": version.get("content") or version.get("when"),
                  "source_versions": {ref: mem._items[ref]["version"] for ref in ids},
                  "reason": f"Esta lección se repitió en {len(tasks)} tareas.",
                  "evidence": mem._journal_evidence(version["source"], None)}
        track(action, [item])
        actions.append(action)
        changed = True
    return changed
