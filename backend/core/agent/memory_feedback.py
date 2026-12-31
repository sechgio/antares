from __future__ import annotations

import hashlib
import json
import re
from typing import TYPE_CHECKING

from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import atomic_write_text
from backend.utils.secondary_errors import report_secondary_failure

from .memory import (
    _TEMPORARY_PREFERENCE,
    INFERRED_DAYS,
    MAX_TITLE,
    _key,
    _now,
    _safe_version,
    _segment_signature_match,
    _signature,
)

if TYPE_CHECKING:
    from .memory import MemoryStore

_SAVE = re.compile(
    r"^(?:por favor[, ]+)?(?:guarda|recuerda|memoriza|anota)\s+"
    r"(?:(?:esta|como) (?:regla|preferencia)(?: en (?:la )?memoria)?|en (?:la )?memoria|que\b)"
    r"[:,\s]*(?:que\s+)?", re.I,
)
_FRAME = re.compile(r"^(?:de ahora en adelante|en adelante|a partir de ahora|from now on)[,\s]+", re.I)
_LOCAL = re.compile(r"\b(?:este (?:encargo|expediente|informe|proyecto|archivo|chat)|esta (?:tarea|entrega|conversacion))\b")
_TOPICS = {
    "Fechas": r"\bfechas?\b",
    "Idioma de respuesta": r"\b(?:idioma|espanol|ingles|frances|castellano)\b",
    "Formato de entrega": r"\b(?:pdf|excel|xlsx|docx|word|csv|pptx|formato de entrega)\b",
    "Extensión de respuesta": r"\b(?:breves?|cort[oa]s?|detallad[oa]s?|concis[oa]s?|extension de respuesta)\b",
    "Trato": r"\b(?:usted|tuteame|de tu)\b",
}


def _topic(text: str) -> str:
    return next((title for title, pattern in _TOPICS.items() if re.search(pattern, _key(text))), "")


def _match(mem: MemoryStore, session: str, text: str) -> JsonObject | None:
    topic = _topic(text)
    candidates = []
    for item in mem._items.values():
        if item["kind"] != "preference" or not mem._owned_for_work(item, session):
            continue
        content = item["versions"][-1]["content"]
        if _key(content) == _key(text):
            return item
        if (topic and topic == _topic(item["title"] + " " + content)) or (
            _segment_signature_match(_signature(text), _signature(content))
        ):
            candidates.append(item)
    return candidates[0] if len(candidates) == 1 else None


def _load(mem: MemoryStore) -> list[JsonObject]:
    try:
        data = json.loads(mem._path.with_name("memory-feedback.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    events = data.get("events") if isinstance(data, dict) and data.get("version") == 1 else None
    if not isinstance(events, list) or not all(isinstance(event, dict) for event in events):
        raise ValueError("Formato de propuestas de memoria incompatible")
    return events


def _write(mem: MemoryStore, rows: list[JsonObject]) -> None:
    atomic_write_text(mem._path.with_name("memory-feedback.json"),
                      json.dumps({"version": 1, "events": rows[-500:]}, ensure_ascii=False))


def _save(mem: MemoryStore, row: JsonObject, existing: JsonObject | None) -> None:
    if not _safe_version(row["title"], row) or _TEMPORARY_PREFERENCE.match(_key(row["content"])):
        raise ValueError("Esta propuesta no se puede guardar en memoria")
    source = {"kind": "user", "session_id": row["session_id"], "message_id": str(row["message_id"]),
              "feedback_id": row["id"]}
    data = {"content": row["content"]}
    if existing:
        source["previous"] = {k: existing.get(k) for k in ("confidence", "essential", "expires_at")}
        mem._add_version(existing, data, source)
        existing.update(confidence="confirmed", expires_at=None)
        item = existing
    else:
        item = mem._create("preference", row["title"], data, source)
    item["essential"] = True
    mem._write()


def _base(item: JsonObject | None) -> list[object]:
    return [item["id"], item["version"], item["status"], item["confidence"]] if item else []


def _save_previous(mem: MemoryStore, session: str, message: int) -> None:
    proposals = [c for c in cards(mem, session, "", "")["cards"]
                 if c["status"] == "proposal" and c["message_id"] < message]
    if len(proposals) != 1:
        return
    proposal = proposals[0]
    match = _match(mem, session, proposal["content"])
    if not match or not mem._user_confirmed(match):
        cards(mem, session, proposal["id"], "save")


def delivery_change(artifacts: list[JsonObject], signal: JsonObject) -> JsonObject:
    prior = [a for a in artifacts if signal["since"] <= a["created_at"] <= signal["at"]]
    if not prior:
        return {}
    last = max(prior, key=lambda a: a["created_at"])
    formats = {file["path"].rsplit(".", 1)[-1].upper() for file in last.get("files", []) if file.get("path")}
    if signal["target"] in formats or not formats.intersection({"PDF", "XLSX", "DOCX", "CSV", "PPTX"}):
        return {}
    return {"delivery": last["id"]}


def _infer_format(mem: MemoryStore, rows: list[JsonObject], row: JsonObject, signal: JsonObject) -> None:
    target = signal["target"]
    row.update(delivery=signal["delivery"], target=target)
    deliveries = {(r["session_id"], r["delivery"]) for r in rows
                  if r["profile"] == row["profile"] and r.get("target") == target}
    text = f"Prefiere recibir los entregables en {target}."
    title = "Formato de entrega"
    if (len(deliveries) != 3 or _match(mem, row["session_id"], text)
            or mem._is_rejected(title, text, row["profile"])):
        return
    item = mem._create("preference", title, {"content": text}, {
        "kind": "agent", "via": "format", "session_id": row["session_id"],
        "message_id": str(row["message_id"]), "feedback_id": row["id"],
    })
    item.update(pending_format=True, expires_at=item["versions"][-1]["created_at"] + INFERRED_DAYS * 86400000)
    mem._write()


def _review(mem: MemoryStore, same: list[JsonObject], row: JsonObject, skill: str, content: str) -> None:
    session = row["session_id"]
    if skill and re.fullmatch(r"[\w.-]{1,120}", skill) and _safe_version(skill, {}):
        target = "Habilidad · " + skill
        row["link"] = "skill:" + skill
    else:
        procedure = next((mem._items[i] for i in reversed(mem._applied.get(session, []))
                          if i in mem._items and mem._available(mem._items[i], session)
                          and mem._visible(mem._items[i], session)), None)
        if not procedure:
            return
        row["link"] = f"procedure:{procedure['id']}:{procedure['version']}"
        target = "Procedimiento · " + procedure["title"]
    if sum(r.get("link") == row["link"] for r in same) == 1:
        row.update(review=target, correction=content)


def observe(mem: MemoryStore, session: str, signal: JsonObject) -> None:
    text = signal["text"].strip()
    if not text or len(text) > 500 or _TEMPORARY_PREFERENCE.match(_key(text)) or signal["scope"] == "turn":
        return
    request = _SAVE.match(text)
    content = _FRAME.sub("", text[request.end():] if request else text).strip()
    if not _safe_version("", {"content": content}) or _TEMPORARY_PREFERENCE.match(_key(content)):
        return
    rows = _load(mem)
    profile = mem._profiles.get(session)
    message = signal["message_id"]
    event_id = hashlib.sha256(json.dumps([profile, session, message]).encode()).hexdigest()[:24]
    if any(r["id"] == event_id for r in rows):
        return
    digest = hashlib.sha256(_key(content).encode()).hexdigest()
    row: JsonObject = {"session_id": session, "message_id": message, "profile": profile, "id": event_id,
                       "digest": digest, "at": _now()}
    if not _key(content):
        if request:
            _write(mem, [*rows, row])
            _save_previous(mem, session, message)
        return
    if signal["scope"] == "format":
        if signal.get("delivery"):
            rows.append(row)
            _infer_format(mem, rows, row, signal)
            _write(mem, rows)
        return
    same = [r for r in rows if r["profile"] == profile and r["digest"] == digest and not r.get("delivery")]
    _review(mem, same, row, signal.get("skill", ""), content)
    repeated = any(r["session_id"] != session for r in same)
    if (signal["scope"] == "durable" or repeated) and not _LOCAL.search(_key(content)):
        existing = _match(mem, session, content)
        title = existing["title"] if existing else _topic(content) or content[:MAX_TITLE]
        if (not existing or (existing["status"] == "active" and
                             _key(existing["versions"][-1]["content"]) != _key(content))) and (
            request or not mem._is_rejected(title, content, profile)
        ):
            row.update(title=title, content=content, base=_base(existing), requested=bool(request))
            if request and (not existing or not mem._user_confirmed(existing)):
                _save(mem, row, existing)
                row.pop("content")
                row.pop("title")
    rows.append(row)
    _write(mem, rows)


def _committed_decisions(mem: MemoryStore, session: str, profile: str | None) -> dict[str, str]:
    decisions = {r["memory_id"]: "reject" for r in mem._rejections.values()
                 if r.get("memory_id") and r.get("profile_id") == profile}
    for item in mem._items.values():
        if item.get("profile_id") != profile or item["status"] != "active":
            continue
        source = item["versions"][-1]["source"]
        key = source.get("feedback_id")
        if key and source.get("session_id") == session and source.get("kind") == "user" and not mem._expired(item):
            decisions[key] = "save"
    return decisions


def _retire(mem: MemoryStore, rows: list[JsonObject], row: JsonObject, action: str) -> None:
    row.pop("content")
    row.pop("title")
    if action in ("save", "reject"):
        with report_secondary_failure("La decisión se guardó, pero no se pudo retirar la propuesta de memoria."):
            _write(mem, rows)
    else:
        _write(mem, rows)


def _decision_result(mem: MemoryStore, rows: list[JsonObject], row: JsonObject, action: str) -> JsonObject:
    result = _cards(mem, row["session_id"], "", "", rows)
    if action in ("once", "save"):
        result["retire_message"] = row["message_id"]
    return result


def cards(mem: MemoryStore, session: str, card_id: str, action: str) -> JsonObject:
    return _cards(mem, session, card_id, action, _load(mem))


def _cards(mem: MemoryStore, session: str, card_id: str, action: str, rows: list[JsonObject]) -> JsonObject:
    profile = mem._profiles.get(session)
    visible = [r for r in rows if r["session_id"] == session and r["profile"] == profile]
    needs_decisions = any(row.get("content") or row["id"] == card_id for row in visible)
    decisions = _committed_decisions(mem, session, profile) if needs_decisions else {}
    result = []
    for row in visible:
        key = row["id"]
        card = {"id": key, "message_id": row["message_id"]}
        if row.get("review"):
            review_id = key + "-review"
            if card_id == review_id and action == "once":
                row.pop("review")
                row.pop("correction")
                _write(mem, rows)
                return cards(mem, session, "", "")
            result.append({**card, "id": review_id, "status": "review", "content": row["correction"],
                           "title": row["review"]})
        committed = decisions.get(key)
        if committed and "base" in row:
            if row.get("content"):
                undoing = key == card_id and action == "undo" and committed == "save"
                _retire(mem, rows, row, "undo" if undoing else committed)
            if key == card_id and action == committed:
                return _decision_result(mem, rows, row, action)
            continue
        if row.get("content") and _safe_version(row["title"], row):
            if not row.get("requested") and mem._is_rejected(row["title"], row["content"], profile):
                continue
            existing = _match(mem, session, row["content"])
            if row["base"] != _base(existing):
                continue
            if key == card_id and action in ("save", "once", "reject"):
                if action == "save":
                    _save(mem, row, existing)
                elif action == "reject":
                    mem._reject(profile, row["title"], row["content"], key)
                    mem._write()
                _retire(mem, rows, row, action)
                return _decision_result(mem, rows, row, action)
            result.append({**card, "status": "proposal", "content": row["content"], "title": row["title"],
                           "previous": existing["versions"][-1]["content"] if existing else None})
    return _stored_cards(mem, session, card_id, action, result)


def _stored_cards(mem: MemoryStore, session: str, card_id: str, action: str, result: list[JsonObject]) -> JsonObject:
    profile = mem._profiles.get(session)
    for item in mem._items.values():
        version = item["versions"][-1]
        source = version["source"]
        key = source.get("feedback_id")
        if not key or source.get("session_id") != session or item.get("profile_id") != profile:
            continue
        if item["status"] != "active" or mem._expired(item):
            continue
        pending = item.get("pending_format") and item["confidence"] != "confirmed"
        if pending and key == card_id and action in ("save", "once", "reject"):
            if action == "once":
                mem.delete(item["id"])
            elif action == "reject":
                mem.update(item["id"], {"action": "discard"})
            else:
                mem.update(item["id"], {"action": "confirm"})
            return cards(mem, session, "", "")
        if key == card_id and action == "undo":
            if item["version"] == 1:
                mem.delete(item["id"])
            else:
                mem.update(item["id"], {"action": "revert", "version": item["version"] - 1, "session_id": session})
            return {**cards(mem, session, "", ""), "retire_message": int(source["message_id"])}
        result.append({"id": key, "message_id": int(source["message_id"]), "status": "inferred" if pending else "saved",
                       "title": item["title"], "content": version["content"]})
    if action:
        raise ValueError("La memoria cambió. Vuelve a revisar la propuesta.")
    return {"cards": result}
