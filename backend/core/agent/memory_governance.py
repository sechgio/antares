"""Olvido y orden de la memoria tipada.

forget retira hechos y preferencias. tidy no añade líneas y no retira más del 25 %.
Lo que el usuario confirmó se conserva.
"""

from __future__ import annotations

import hashlib
from typing import Any

from backend.core.integrations.types import JsonObject

LOSS_CAP = 0.25
TIDY_KINDS = frozenset({"fact", "preference"})
RETIRE_REASONS = frozenset({"stale", "done", "wrong", "not-a-lesson"})
MAX_FORGET = 20


def retirement_limit(total: int) -> int:
    return int(total * LOSS_CAP)


def _line(view: JsonObject) -> str:
    return f"{view.get('title') or ''} — {view.get('content') or ''}"


def _ref(index: int, text: str) -> str:
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:4]
    return f"L{index}#{digest}"


def _confirmed(store: Any, item: JsonObject) -> bool:
    return bool(store._user_confirmed(item))


def _secret(text: str) -> bool:
    from backend.core.agent.memory import _SECRET_RE
    from backend.core.agent.memory_safety import validate_reference

    try:
        validate_reference(text, _SECRET_RE)
    except ValueError:
        return True
    return False


def _candidates(store: Any, session_id: str) -> list[JsonObject]:
    rows = []
    for item in store._items.values():
        if item.get("kind") not in TIDY_KINDS or item.get("status") != "active":
            continue
        if ((item.get("pending_format") and item.get("confidence") != "confirmed")
                or store._expired(item) or not store._owned_for_work(item, session_id)):
            continue
        rows.append(item)
    return sorted(rows, key=lambda item: str(item["id"]))


def _snapshot(store: Any, session_id: str) -> list[JsonObject]:
    lines = []
    for index, item in enumerate(_candidates(store, session_id), 1):
        view = store._view(item)
        text = _line(view)
        lines.append(
            {
                "ref": _ref(index, text),
                "id": str(item["id"]),
                "kind": item["kind"],
                "text": text,
                "protected": _confirmed(store, item) or _secret(text),
            }
        )
    return lines


def forget(store: Any, session_id: str, params: JsonObject) -> JsonObject:
    raw_id = params.get("id")
    query = params.get("query")
    if raw_id is not None and not isinstance(raw_id, str):
        raise ValueError("id debe ser el identificador del recuerdo")
    if query is not None and not isinstance(query, str):
        raise ValueError("query debe ser texto")
    item_id = raw_id.strip() if isinstance(raw_id, str) else ""
    needle = query.strip() if isinstance(query, str) else ""
    if not item_id and not needle:
        raise ValueError("Indica id o query del hecho o la preferencia que quieres olvidar")
    from backend.core.agent.memory import _key, _now

    with store._lock:
        store._check_writable(session_id)
        rows = _candidates(store, session_id)
        if item_id:
            rows = [item for item in rows if str(item["id"]) == item_id]
            if not rows:
                raise ValueError("No encuentro ese recuerdo activo. memory_search lista los que sí puedes olvidar")
        else:
            folded = needle.casefold()
            key = _key(needle)
            rows = [
                item
                for item in rows
                if item.get("key") == key
                or folded in str(store._view(item).get("title") or "").casefold()
                or folded in str(store._view(item).get("content") or "").casefold()
            ]
            if len(rows) > MAX_FORGET:
                raise ValueError("Hay demasiados recuerdos con esa búsqueda. Indica el id")
        forgotten = []
        kept = []
        now = _now()
        for item in rows:
            view = store._view(item)
            if _confirmed(store, item) or _secret(_line(view)):
                kept.append({"id": item["id"], "title": view.get("title")})
                continue
            item.update(status="forgotten", reason="Olvidado con memory_forget", updated_at=now)
            forgotten.append({"id": item["id"], "title": view.get("title")})
        if forgotten:
            store._write()
    result: JsonObject = {"forgotten": forgotten, "kept_confirmed": kept}
    if kept:
        result["message"] = "El usuario confirmó estos recuerdos. Propón el cambio en el chat"
    return result


def _ops(params: JsonObject) -> list[JsonObject]:
    raw = params.get("ops")
    if not isinstance(raw, list) or not raw:
        raise ValueError("apply exige ops: merge, retire o demote sobre las referencias del snapshot")
    ops: list[JsonObject] = []
    for entry in raw:
        if not isinstance(entry, dict) or entry.get("op") not in {"merge", "retire", "demote"}:
            raise ValueError("Cada op es merge, retire o demote. tidy no añade líneas")
        if any(field in entry for field in ("title", "content", "text", "line")):
            raise ValueError("tidy no añade ni reescribe líneas. merge conserva una línea tal cual")
        ops.append(entry)
    return ops


def tidy(store: Any, session_id: str, params: JsonObject) -> JsonObject:
    action = params.get("action")
    if action not in {"snapshot", "apply"}:
        raise ValueError("memory_tidy admite action snapshot o apply")
    with store._lock:
        store._check_writable(session_id)
        lines = _snapshot(store, session_id)
        if action == "snapshot":
            return {"lines": [{key: line[key] for key in ("ref", "id", "kind", "text")} for line in lines]}
        by_ref = {line["ref"]: line for line in lines}
        planned: set[str] = set()
        skipped: list[JsonObject] = []
        changes: list[tuple[str, str, str]] = []
        for entry in _ops(params):
            if entry["op"] == "merge":
                keep = by_ref.get(str(entry.get("keep") or ""))
                drop = entry.get("drop")
                if keep is None or not isinstance(drop, list) or not drop:
                    raise ValueError("merge exige keep y drop con referencias L<n>#<hash> del snapshot")
                for ref in drop:
                    line = by_ref.get(str(ref))
                    if line is None or line["id"] == keep["id"]:
                        raise ValueError("drop tiene que ser otra referencia vigente del snapshot")
                    if line["protected"]:
                        skipped.append({"ref": line["ref"], "id": line["id"]})
                        continue
                    planned.add(line["id"])
                    changes.append(("superseded", line["id"], f"Fundido en {keep['id']}"))
                continue
            line = by_ref.get(str(entry.get("ref") or ""))
            if line is None:
                raise ValueError("La referencia no coincide con el snapshot actual. Pide action=snapshot otra vez")
            if line["protected"]:
                skipped.append({"ref": line["ref"], "id": line["id"]})
                continue
            if entry["op"] == "retire":
                reason = entry.get("reason")
                if reason not in RETIRE_REASONS:
                    raise ValueError("retire exige reason stale, done, wrong o not-a-lesson")
                planned.add(line["id"])
                changes.append(("retired", line["id"], str(reason)))
                continue
            topic = entry.get("topic")
            if topic is not None and (not isinstance(topic, str) or not topic.strip() or len(topic.strip()) > 40):
                raise ValueError("demote admite topic de hasta 40 caracteres")
            if isinstance(topic, str) and _secret(topic):
                raise ValueError("topic no puede contener secretos")
            planned.add(line["id"])
            changes.append(("archived", line["id"], topic.strip() if isinstance(topic, str) else ""))
        if len(planned) > retirement_limit(len(lines)):
            raise ValueError("tidy no puede retirar más del 25 % de las líneas de este snapshot")
        from backend.core.agent.memory import _now

        now = _now()
        for status, item_id, detail in changes:
            item = store._items[item_id]
            if status == "archived":
                item.update(status="archived", reason="Archivado con memory_tidy", updated_at=now)
                if detail:
                    item["topic"] = detail
            else:
                item.update(status=status, reason=detail, updated_at=now)
        if changes:
            store._write()
        fresh = _snapshot(store, session_id)
    return {
        "changed": len(changes),
        "kept_protected": skipped,
        "lines": [{key: line[key] for key in ("ref", "id", "kind", "text")} for line in fresh],
    }
