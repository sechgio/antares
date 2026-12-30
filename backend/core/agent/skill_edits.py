from __future__ import annotations

import re
import time
from pathlib import Path

import yaml

from backend.core.agent import skill_suggestions as suggestions
from backend.core.agent import skill_versions, skills
from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import atomic_write_json


class RevisionConflict(ValueError):
    pass


def prepare(library: Path, params: JsonObject) -> tuple[Path, bytes, bytes, JsonObject]:
    name = skills._skill_name(params.get("name"))
    target = suggestions._target(library, name)
    expected = params.get("expected_revision_id")
    record = skills._read_review(library, skills._skill_id(target))
    snapshot = skills._snapshot_tree(target.parent)
    if not record or record["hash"] != expected or snapshot["hash"] != expected:
        raise RevisionConflict("La habilidad cambió. Vuelve a abrirla para revisar la versión actual.")
    original = target.read_bytes()
    before = original.decode("utf-8-sig")
    header = re.match(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n|$)", before, re.S)
    if not header or snapshot["files"].get("SKILL.md") != before:
        raise RevisionConflict("La habilidad cambió durante la lectura")
    meta = skills._load_frontmatter(header[1])
    if not isinstance(meta, dict) or meta.get("name") != name:
        raise ValueError("La habilidad no coincide con su carpeta")
    description = params.get("description")
    manifest = header[1]
    if description != meta.get("description"):
        manifest = yaml.safe_dump({**meta, "description": description}, allow_unicode=True, sort_keys=False).strip()
    if len(manifest) > 8192:
        raise ValueError("El encabezado de la habilidad supera los 8192 caracteres")
    updated = skills.encode_skill(name, description, params.get("content"), header=manifest)
    diff = skills._diff_preview(before, updated.decode())
    if not diff["preview"]:
        raise ValueError("La propuesta no contiene cambios")
    return target, original, updated, {**diff, "unchanged": False}


def save(library: Path, params: JsonObject) -> JsonObject:
    with suggestions._lock:
        target, original, updated, _ = prepare(library, params)
        skill_id = skills._skill_id(target)
        previous = skills._read_review(library, skill_id)
        if not previous or previous["hash"] != params["expected_revision_id"]:
            raise RevisionConflict("La revisión cambió")
        text = updated.decode()
        snapshot = skills._snapshot_tree(target.parent, text)
        revision = snapshot["hash"]
        versions = skill_versions.approvals(library, skill_id, previous)
        restored = next((n for n in range(len(versions), 0, -1) if versions[n - 1]["hash"] == revision), None)
        source: JsonObject = {}
        if restored:
            source = {key: versions[restored - 1][key] for key in ("source_layer", "evidence_ids")
                      if key in versions[restored - 1]}
            source["restored_from"] = restored
        data = suggestions._load(library)
        linked = [row for row in data["items"].values() if (row.get("link") or row.get("base") or {}).get("id") == skill_id]
        for row in linked:
            if row["status"] == "pending":
                raise ValueError("Resuelve primero la sugerencia pendiente de esta habilidad")
            row["link"].update(suggestions.validate(text), hash=revision, approved_at=int(time.time() * 1000))
            if restored and "evidence_ids" in source:
                row["link"].update({key: source[key] for key in ("source_layer", "evidence_ids")})
        if skills._snapshot_tree(target.parent)["hash"] != previous["hash"]:
            raise RevisionConflict("La habilidad cambió durante la revisión")
        suggestions._replace(target, original, updated)
        try:
            result = skills.approve(skill_id, revision, {}, library, source=source)
            if linked:
                atomic_write_json(suggestions._path(library), data)
            return {**result["skill"], "revision_id": revision}
        except Exception:
            suggestions._restore(library, target, original, updated, previous, revision)
            raise
