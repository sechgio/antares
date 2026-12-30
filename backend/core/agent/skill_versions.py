from __future__ import annotations

import hashlib
import json
import re
import time
from pathlib import Path

from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import atomic_write_json


def _archive(library: Path, skill_id: str) -> Path:
    return library.parent / "skill-reviews" / "history" / skill_id


def _metadata(record: JsonObject) -> JsonObject:
    return {"hash": record["hash"], "approved_at": record.get("approved_at"), "origin": "user"}


def _snapshot(path: Path) -> JsonObject:
    from backend.core.agent import skills

    record = skills._validate_review(json.loads(path.read_text(encoding="utf-8")))
    entries = record["entries"]
    digest = hashlib.sha256(json.dumps(entries, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    text = record["files"].get("SKILL.md")
    main = next((item for item in entries if item["path"] == "SKILL.md"), None)
    if digest != path.stem or record["hash"] != digest:
        raise ValueError("La copia de la habilidad no coincide con su revisión")
    if text is not None and (not main or main["sha256"] not in {
        hashlib.sha256(text.encode(encoding)).hexdigest() for encoding in ("utf-8", "utf-8-sig")
    }):
        raise ValueError("Las instrucciones archivadas no coinciden con la aprobación")
    return record


def _copy_path(library: Path, skill_id: str, digest: str) -> Path:
    if not re.fullmatch("[a-f0-9]{64}", digest):
        raise ValueError("Identificador de revisión inválido")
    return _archive(library, skill_id) / (digest + ".json")


def approvals(library: Path, skill_id: str, record: JsonObject) -> list[JsonObject]:
    if "approvals" in record:
        rows = record["approvals"]
        if not isinstance(rows, list) or not rows or rows[-1]["hash"] != record["hash"]:
            raise ValueError("Historial de habilidad inválido")
        return rows

    from backend.core.agent.skill_suggestions import approval_source

    older = [_metadata(_snapshot(path)) for path in _archive(library, skill_id).glob("*.json")
             if path.stem != record["hash"]]
    older.sort(key=lambda row: row["approved_at"] or 0)
    source = approval_source(library, skill_id, record["hash"])
    current = _metadata(record)
    if source:
        current.update(source, origin="repetition")
    return [*older, current]


def approved_record(library: Path, skill_id: str, previous: JsonObject | None, snapshot: JsonObject,
                    source: JsonObject | None = None) -> JsonObject:
    rows = []
    if previous:
        rows = approvals(library, skill_id, previous)
        if previous["hash"] == snapshot["hash"]:
            return previous
        path = _copy_path(library, skill_id, previous["hash"])
        if path.exists():
            _snapshot(path)
        else:
            atomic_write_json(path, {k: v for k, v in previous.items() if k != "approvals"})
    record = {"version": 1, **snapshot, "approved_at": int(time.time() * 1000)}
    record["approvals"] = [*rows, {**_metadata(record), **(source or {})}]
    return record


def history(library: Path, skill_id: str, record: JsonObject, editable: bool) -> list[JsonObject]:
    from backend.core.agent import memory, skills

    rows = approvals(library, skill_id, record)
    versions = []
    for number, row in enumerate(rows, 1):
        fields = ("hash", "approved_at", "origin", "source_layer", "evidence_ids", "restored_from")
        version: JsonObject = {key: row[key] for key in fields if key in row}
        version["number"] = number
        versions.append(version)
        if not editable or row["hash"] == record["hash"]:
            continue
        copy = _snapshot(_copy_path(library, skill_id, row["hash"]))
        text = copy["files"].get("SKILL.md", "")
        header = re.match(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n|$)", text, re.S)
        if not header or memory._SECRET_RE.search(text) or len(text.encode()) > skills._MAX_BYTES:
            continue
        meta = skills._load_frontmatter(header[1])
        if isinstance(meta, dict) and isinstance(meta.get("description"), str) and not memory._SECRET_RE.search(meta["description"]):
            version.update(description=meta["description"], body=text[header.end():])
    return versions
