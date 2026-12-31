"""Decisiones locales sobre propuestas y cambios de la consolidación."""

from __future__ import annotations

import hashlib
import json
import uuid
from typing import TYPE_CHECKING

from backend.core.integrations.types import JsonObject

if TYPE_CHECKING:
    from backend.core.agent.memory import MemoryStore

_FIELDS = ("version", "status", "reason", "confidence", "expires_at", "supersedes", "superseded_by",
           "pending_conflict", "consolidated_at", "shared_with_profiles", "shared_version", "essential")


def _stamp(item: JsonObject) -> str:
    data = {k: v for k, v in item.items() if k != "uses" and not k.startswith("last_used")}
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def track(action: JsonObject, items: list[JsonObject], before: dict[str, JsonObject] | None = None) -> None:
    action["id"] = uuid.uuid4().hex
    action["expected"] = {item["id"]: _stamp(item) for item in items}
    if before is not None:
        action["prior"] = {
            key: {k: before[key][k] for k in _FIELDS if k in before[key]} if key in before else None
            for key in action["expected"]
        }


def _sources_current(store: MemoryStore, action: JsonObject, profile: str) -> bool:
    return all((journal := store._items.get(key)) is not None and journal["kind"] == "journal"
               and journal["version"] == version and journal.get("profile_id") == profile
               and journal["status"] in ("active", "archived")
               for key, version in action.get("source_versions", {}).items())


def _events(store: MemoryStore, profile: str | None = None) -> list[JsonObject]:
    events = []
    for path in (store._path.parent / "profiles").glob("*/dreams.jsonl"):
        if profile and path != store._audit_path(store._path.parent, profile):
            continue
        rows = store._audit_events(path.parent.name)
        decisions = {row["target"]: row for row in rows if "target" in row}
        for row in rows:
            if "actions" not in row:
                continue
            for action in row["actions"]:
                expected = action.get("expected")
                decision = decisions.get(action.get("id"))
                state = decision["decision"] if decision else None
                if decision:
                    action["decided_at"] = decision["at"]
                if not state and expected:
                    current = all((item := store._items.get(key)) is not None
                                  and item.get("profile_id") == row["profile_id"] and _stamp(item) == digest
                                  for key, digest in expected.items())
                    if current and "prior" not in action:
                        current = _sources_current(store, action, row["profile_id"])
                    state = ("applied" if "prior" in action else "pending") if current else "stale"
                action["state"] = state or "readonly"
            events.append(row)
    return sorted(events, key=lambda event: event["at"], reverse=True)


def _safe(text: str) -> str:
    from backend.core.agent.memory import _safe_version
    return text if _safe_version(text, {}) else ""


def public_action(store: MemoryStore, action: JsonObject, profile: str | None) -> JsonObject:
    def retained(key: str) -> bool:
        item = store._items.get(key)
        return bool(item and item.get("profile_id") == profile and item["status"] != "forgotten")

    result: JsonObject = {key: action[key] for key in ("id", "action", "state", "memory_id", "superseded_id", "decided_at")
                          if key in action}
    targets = list(action.get("expected", {})) or [action[k] for k in ("memory_id", "superseded_id") if k in action]
    if not all(retained(key) for key in targets):
        return {**result, "state": "readonly", "title": "Recuerdo retirado", "evidence": []}
    for key in ("title", "reason", "previous", "content"):
        if action.get(key):
            result[key] = _safe(str(action[key]))
    if result["action"] == "discarded" and action.get("memory_id"):
        result["action"] = "suspended"
    result["evidence"] = [{"snippet": _safe(str(e.get("snippet", ""))), "date": _safe(str(e.get("date", "")))}
                          for e in action.get("evidence", []) if not e.get("journal_id") or retained(e["journal_id"])]
    return result


def history(store: MemoryStore) -> list[JsonObject]:
    with store._lock:
        return [{"id": event["id"], "at": event["at"], "profile_id": event["profile_id"],
                 **({"by_user": True} if event.get("target") else {}),
                 "counts": {**event["counts"], "archived": event.get("released", event["counts"].get("archived", 0))},
                 "actions": [public_action(store, action, event["profile_id"]) for action in event["actions"]]}
                for event in _events(store)]


def commit(store: MemoryStore, profile: str, event: JsonObject, changed: bool) -> None:
    path = store._audit_path(store._path.parent, profile)
    offset = path.stat().st_size if path.exists() else 0
    revision = store.revision
    try:
        store._append_audit(profile, event)
        if changed:
            store._write()
    except BaseException:
        if store.revision == revision:
            store._restore()
            if path.is_file():
                with path.open("r+b") as handle:
                    handle.truncate(offset)
        raise


def _undo(store: MemoryStore, action: JsonObject) -> None:
    from backend.core.agent.memory import _now, _safe_version

    if action["prior"].keys() != action["expected"].keys():
        raise ValueError("La auditoría de esta acción está incompleta")
    for key, prior in action["prior"].items():
        item = store._items[key]
        if prior is None:
            item.update(status="archived", supersedes=None, reason="Promoción revertida", updated_at=_now())
            continue
        if item["version"] != prior["version"]:
            version = next((v for v in item["versions"] if v["version"] == prior["version"]), None)
            if version is None or not _safe_version(item["title"], version):
                raise ValueError("La versión anterior ya no está disponible")
            data = {k: v for k, v in version.items() if k not in ("source", "created_at", "version")}
            store._add_version(item, data, {**version["source"], "reverted_to": version["version"]})
        for field in _FIELDS:
            if field != "version":
                item.pop(field, None)
        item.update({k: prior[k] for k in _FIELDS if k in prior and k != "version"}, updated_at=_now())


def decide(store: MemoryStore, action_id: str, decision: str) -> None:
    from backend.core.agent.memory import MAX_ITEMS, _now

    with store._lock:
        found = next(((event, action) for event in _events(store) for action in event["actions"]
                      if action_id and action.get("id") == action_id), None)
        if not found:
            raise ValueError("La acción ya no está disponible")
        event, action = found
        change: JsonObject = {"target": action_id, "at": _now(), "profile_id": event["profile_id"]}
        try:
            if decision == "undo" and action["state"] == "applied":
                _undo(store, action)
                change["decision"] = "undone"
            elif decision == "accept" and action["state"] == "pending":
                _accept(store, action, change)
            elif decision == "dismiss" and action["state"] == "pending":
                if action["action"] == "lesson":
                    store._discard(store._items[action["memory_id"]])
                if action.get("alternative"):
                    store._items[action["alternative"]].pop("pending_conflict", None)
                    _archive(store._items[action["alternative"]], "Se conservó el recuerdo anterior")
                change["decision"] = "dismissed"
            else:
                raise ValueError("El recuerdo cambió o la acción ya se resolvió. Revisa el historial.")
            if store._size() > MAX_ITEMS:
                raise ValueError("Libera espacio antes de restaurar este recuerdo")
            changed = decision != "dismiss" or bool(action.get("alternative")) or action["action"] == "lesson"
            commit(store, event["profile_id"], change, changed)
        except BaseException:
            store._restore()
            raise


def archivable(store: MemoryStore, item: JsonObject, profile: str | None) -> bool:
    if (item.get("profile_id") != profile or item.get("essential") or store._user_confirmed(item)
            or store._pending(item) or item.get("pending_conflict") or item.get("shared_with_profiles")):
        return False
    if item["kind"] == "journal":
        return item["status"] == "active" and bool(item.get("consolidated_at"))
    return item["kind"] in ("fact", "preference") and (
        item["status"] in ("suspended", "superseded", "retired") or
        (item["status"] == "active" and store._expired(item)))


def _archive(item: JsonObject, reason: str) -> None:
    from backend.core.agent.memory import _now
    item.update(status="archived", reason=reason, updated_at=_now())


class Suggestions:
    def __init__(self, store: MemoryStore, profile: str, entries: list[JsonObject]):
        from backend.core.agent import memory_index
        from backend.core.agent.memory import MAX_TEXT, _safe_version, _signature
        from backend.core.agent.memory_governance import retirement_limit

        self.store = store
        self.profile = profile
        self.budget = retirement_limit(sum(i.get("profile_id") == profile and i["status"] != "archived"
                                           for i in store._items.values()))
        reviewed = [a for event in _events(store, profile) if event["profile_id"] == profile
                    for a in event["actions"] if a["state"] in ("pending", "dismissed", "undone")]
        self.known = {(a["action"], a.get("memory_id"), a.get("content"), a.get("drop"), a.get("version"))
                      for a in reviewed}
        self.keep = {(a["memory_id"], a.get("version")) for a in reviewed
                     if a["action"] in ("archive", "archived") and a["state"] != "pending"}
        self.rows = [item for item in store._items.values()
                     if item.get("profile_id") == profile and item["kind"] in ("fact", "preference")
                     and store._available(item, None) and _safe_version(item["title"], item["versions"][-1])]
        self.rows.sort(key=lambda i: (store._user_confirmed(i) or i.get("essential", False),
                                     i.get("uses", 0), i["updated_at"]), reverse=True)
        texts = {item["versions"][-1]["content"] for item in self.rows}
        texts.update(str(e["content"]) for e in entries if e.get("content") and len(str(e["content"])) <= MAX_TEXT
                     and _safe_version(str(e.get("title", "")), e))
        self.words = {text: _signature(text) for text in texts}
        self.vectors: dict[str, list[float]] = {}
        embed = memory_index.active_embedder()
        if embed and len(texts) > 1:
            try:
                self.vectors = dict(zip(texts, embed(list(texts)), strict=True))
            except (OSError, ValueError, TypeError, KeyError) as err:
                memory_index.logger.warning("Sin embeddings en consolidación (%s), se comparan palabras", type(err).__name__)

    def matches(self, left: str, right: str) -> bool:
        from backend.core.agent.memory import _segment_signature_match
        from backend.core.agent.memory_index import _cosine

        if left == right:
            return True
        if self.vectors:
            return _cosine(self.vectors[left], self.vectors[right]) >= 0.92
        return _segment_signature_match(self.words[left], self.words[right])

    def propose(self, actions: list[JsonObject], action: JsonObject, item: JsonObject, *others: JsonObject) -> None:
        key = (action["action"], item["id"], action.get("content"), action.get("drop"), item["version"])
        if key in self.known:
            return
        self.known.add(key)
        action.update(memory_id=item["id"], version=item["version"])
        track(action, [item, *others])
        actions.append(action)

    def candidate(self, actions: list[JsonObject], base: JsonObject, entry: JsonObject, sources: list[str]) -> bool:
        from backend.core.agent.memory import _key

        text = entry.get("content")
        if not isinstance(text, str) or text not in self.words or not text.strip() or not base["title"].strip():
            return False
        same = next((i for i in self.rows if i["key"] == _key(base["title"])), None)
        replaced = next((i for i in self.rows if i["id"] == entry.get("supersedes")), None)
        if replaced and replaced is not same:
            return False
        if not same and any(_key(i["versions"][-1]["content"]) == _key(text) for i in self.rows):
            return False
        for item in ([same] if same else self.rows):
            if not self.store._available(item, None):
                continue
            old = item["versions"][-1]["content"]
            if item["kind"] != base["kind"] or _key(old) == _key(text):
                continue
            similar = self.matches(old, text)
            if not similar and not same:
                continue
            conflict = bool(replaced or not similar or item.get("essential") or self.store._user_confirmed(item))
            if self.store._blocked_candidate(base["title"], text, self.profile, lambda i: True):
                return False
            self.propose(actions, {**base, "action": "conflict" if conflict else "merge", "previous": old, "content": text,
                                   "source_versions": {key: self.store._items[key]["version"] for key in sources}}, item)
            return True
        return False

    def capacity(self, actions: list[JsonObject], *, reserve: bool = False) -> bool:
        from backend.core.agent.memory import AUTO_HEADROOM, MAX_ITEMS

        size = self.store._size()
        if reserve and size < MAX_ITEMS:
            return True
        if size < MAX_ITEMS - AUTO_HEADROOM:
            return False
        owned = [i for i in self.store._items.values() if i.get("profile_id") == self.profile and i["status"] != "archived"]
        candidates = sorted((i for i in owned if (i["id"], i["version"]) not in self.keep
                             and archivable(self.store, i, self.profile)),
                            key=lambda i: (i.get("last_used_at") or i["updated_at"], i.get("uses", 0)))
        released = False
        for item in candidates[:self.budget]:
            text = item["versions"][-1]["content"]
            reason = "Diario ya consolidado" if item["kind"] == "journal" else item.get("reason") or "Recuerdo caducado"
            action = {"title": item["title"], "previous": text, "reason": reason,
                      "evidence": [{"snippet": text[:240], "date": item["versions"][-1].get("date", "")}]}
            if size >= MAX_ITEMS:
                before = {item["id"]: dict(item)}
                _archive(item, reason)
                action.update(action="archived", memory_id=item["id"], version=item["version"])
                track(action, [item], before)
                actions.append(action)
                self.budget -= 1
                if reserve:
                    return True
                size -= 1
                released = True
            else:
                self.propose(actions, {**action, "action": "archive"}, item)
        return released

    def pairs(self, actions: list[JsonObject]) -> None:
        keepers: list[JsonObject] = []
        for item in self.rows:
            if not self.store._available(item, None):
                continue
            text = item["versions"][-1]["content"]
            keep = next((k for k in keepers if k["kind"] == item["kind"]
                         and self.matches(k["versions"][-1]["content"], text)), None)
            if keep is None or self.store._user_confirmed(item) or item.get("essential"):
                keepers.append(item)
                continue
            content = keep["versions"][-1]["content"]
            self.propose(actions, {"action": "merge", "title": keep["title"], "previous": text,
                                   "content": content, "drop": item["id"], "evidence": [
                                       {"snippet": item["title"]}, {"snippet": keep["title"]}]}, keep, item)


def _accept(store: MemoryStore, proposal: JsonObject, change: JsonObject) -> None:
    from backend.core.agent.memory import MAX_TEXT, _clean, _now

    item = store._items[proposal["memory_id"]]
    before = {key: dict(store._items[key]) for key in proposal["expected"]}
    action: JsonObject = {k: proposal[k] for k in ("title", "content", "previous", "evidence", "memory_id", "reason") if k in proposal}
    action["action"] = "merged"
    if proposal["action"] == "lesson":
        if not store._pending(item) or store._expired(item):
            raise ValueError("La lección ya no está pendiente")
        item.update(confidence="confirmed", expires_at=None, updated_at=_now())
        action["action"] = "promoted"
    elif proposal.get("alternative"):
        new = store._items[proposal["alternative"]]
        new.pop("pending_conflict", None)
        item.update(status="superseded", superseded_by=new["id"], reason="Reemplazado por tu decisión", updated_at=_now())
        new.update(status="active", reason=None, supersedes=item["id"], confidence="confirmed", expires_at=None,
                   updated_at=_now())
    elif proposal["action"] == "archive":
        if not archivable(store, item, change["profile_id"]):
            raise ValueError("Este recuerdo ya no se puede archivar")
        _archive(item, proposal["reason"])
        action.update(action="archived", version=item["version"])
    elif proposal.get("drop"):
        drop = store._items[proposal["drop"]]
        if store._user_confirmed(drop) or drop.get("essential"):
            raise ValueError("Este recuerdo está protegido")
        _archive(drop, f"Fusionado con {item['title']}")
    else:
        sources = list(proposal["source_versions"])
        text = _clean(proposal["content"], "el contenido", MAX_TEXT)
        if store._blocked_candidate(proposal["title"], text, change["profile_id"], lambda i: True):
            raise ValueError("El recuerdo ya no se puede guardar")
        data = {"content": text}
        if item["versions"][-1].get("memory_type"):
            data["memory_type"] = item["versions"][-1]["memory_type"]
        store._add_version(item, data, {"kind": "user", "via": "dreaming", "journal_ids": sources})
        item.update(confidence="confirmed", expires_at=None)
    if proposal["action"] == "conflict":
        action["action"] = "superseded"
        if proposal.get("alternative"):
            before[proposal["alternative"]].pop("pending_conflict", None)
            before[proposal["alternative"]].update(status="archived", reason="Reemplazo revertido")
    track(action, [store._items[key] for key in before], before)
    count = "updated" if action["action"] == "merged" else action["action"]
    change.update(id=uuid.uuid4().hex[:12], decision="accepted", counts={count: 1}, actions=[action])
