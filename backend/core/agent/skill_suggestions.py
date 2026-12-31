from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import yaml

from backend.core.agent import memory, skills
from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import _is_symlink_or_reparse, atomic_output_file, atomic_write_json

_SECTIONS = ("Cuándo usarla", "Entradas que necesita", "Pasos", "Reglas y restricciones",
             "Cómo verificar el resultado", "Errores conocidos y correcciones", "Origen")
_PRIVATE = re.compile(
    r"github_pat_[a-z0-9_]{40,}|AKIA[0-9A-Z]{16}|xapp-\d+-[a-z0-9-]{10,}|1//[a-z0-9_-]{30,}|"
    r"""(?:password|contraseña|clave|api[_ -]?key|token|secret|client[_ ]secret)["']\s*[:=]\s*\S+|"""
    r"<REDACTED>|\[REDACTED\]|"
    r"\.env\b|(?:[a-z]:[\\/]|\\\\|/Users/|/home/)|[\w.+-]+@[\w.-]+[.]\w+|"
    r"\b(?:dni|nis|ruc|teléfono|domicilio|paciente|titular)\s*[:#-]?\s*\d|"
    r"(?<!\d)(?!\d{4}-\d{2}-\d{2}\b)(?:\d[ -]?){8,}|(?:contraseña|clave|api[_ -]?key|secret|password|token)\s+(?:es\s+)?\S{6,}|"
    r"\[REDACTADO\]|\[recuerdo no disponible\]|<script\b|\x60{3}|<tool_output|\x00", re.I)
_PENDING = re.compile(r"\b(?:TODO|TBD|XXX)\b|(?i:lorem\s+ipsum|<insertar|\[pendiente\])|^\s*(?:\.{3}|…)\s*$", re.M)


def validate(content: str) -> JsonObject:
    if not isinstance(content, str) or len(content.encode("utf-8")) > skills._MAX_BYTES:
        raise ValueError("El borrador supera 64 KiB")
    if _PRIVATE.search(content) or memory._SECRET_RE.search(content) or _PENDING.search(content):
        raise ValueError("El borrador contiene información sensible o marcadores pendientes")
    header = re.match(r"\A---\r?\n(.*?)\r?\n---\r?\n", content, re.S)
    if not header or len(header[1]) > 8192:
        raise ValueError("Falta el encabezado de la habilidad")
    try:
        meta = skills._load_frontmatter(header[1])
    except (yaml.YAMLError, RecursionError):
        raise ValueError("Encabezado de habilidad inválido") from None
    if not isinstance(meta, dict) or set(meta) != {"name", "description"}:
        raise ValueError("El encabezado solo admite nombre y descripción")
    name = skills._skill_name(meta["name"])
    description = meta["description"]
    if not isinstance(description, str) or not description.strip() or len(description) > skills._MAX_DESCRIPTION:
        raise ValueError("La descripción debe tener entre 1 y 1024 caracteres")
    if _PRIVATE.search(description) or memory._SECRET_RE.search(description):
        raise ValueError("La descripción contiene información sensible")
    sections = re.split(r"^## (.+?)\r?$", content[header.end():], flags=re.M)
    if sections[0].strip() or tuple(sections[1::2]) not in (_SECTIONS, (*_SECTIONS, "Resultado")) or not all(s.strip() for s in sections[2::2]):
        raise ValueError("Completa las secciones en orden y deja Resultado al final")
    return {"name": name, "description": description.strip()}

_lock = threading.RLock()
logger = logging.getLogger(__name__)


def _path(library: Path) -> Path:
    return library.parent / "skill-reviews" / "suggestions.json"


def _load(library: Path) -> JsonObject:
    try:
        data = json.loads(_path(library).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"version": 1, "items": {}}
    if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("items"), dict):
        raise ValueError("Versión incompatible del registro de sugerencias")
    return data


def _target(library: Path, name: str) -> Path:
    folder = library / skills._skill_name(name)
    path = folder / "SKILL.md"
    if any(_is_symlink_or_reparse(p) for p in (library, folder, path)):
        raise ValueError("La ruta de la habilidad no admite enlaces")
    return path.resolve()


def _approved_text(library: Path, link: JsonObject) -> str | None:
    path = _target(library, link["name"])
    if not path.is_file() or skills._skill_id(path) != link["id"]:
        return None
    record = skills._read_review(library, link["id"])
    if not record or record["hash"] != link["hash"]:
        return None
    snapshot = skills._snapshot_tree(path.parent)
    if snapshot["hash"] != link["hash"]:
        return None
    return str(snapshot["files"]["SKILL.md"])


def known(library: Path, profile: str) -> list[JsonObject]:
    with _lock:
        return [row["evidence"] | {"status": row["status"]} for row in _load(library)["items"].values()
                if row["evidence"]["profile"] == profile]


def approval_source(library: Path, skill_id: str, digest: str) -> JsonObject:
    with _lock:
        for row in _load(library)["items"].values():
            link = row.get("link")
            if link and link["id"] == skill_id and link["hash"] == digest:
                if link.get("evidence_ids"):
                    return {key: link[key] for key in ("source_layer", "evidence_ids")}
                if row["status"] == "approved":
                    return _promotion(row["evidence"])
    return {}


def links(library: Path, profile: str, *, include_content: bool = False) -> list[JsonObject]:
    with _lock:
        result = []
        for row in _load(library)["items"].values():
            link = row.get("link")
            if not link or link["profile"] != profile:
                continue
            content = _approved_text(library, link)
            if content is not None:
                result.append({"layer": memory.LAYERS["skill"], **link, **({"content": content} if include_content else {})})
        return result


def _promotion(evidence: JsonObject) -> JsonObject:
    procedure = evidence.get("procedure")
    ids = ([procedure] if procedure else []) + evidence["runs"] + evidence.get("corrections", [])
    return {"source_layer": memory.LAYERS["procedure" if procedure else "journal"],
            "evidence_ids": list(dict.fromkeys(ids))}


def _public(row: JsonObject) -> JsonObject:
    evidence = row["evidence"]
    return {**_promotion(evidence), **validate(row["content"]), "content": row["content"], "key": evidence["key"],
            "hash": row["hash"], "frequency": evidence["frequency"], "last": evidence["last"],
            "sessions": len(evidence["sessions"]), "verified": 0 if row.get("base") else len(evidence["runs"]),
            "diff": row["diff"]}


def pending(library: Path) -> list[JsonObject]:
    with _lock:
        return [_public(row) for row in _load(library)["items"].values() if row["status"] == "pending"]


def _digest(row: JsonObject) -> str:
    payload = [row["content"], row["evidence"], row.get("link")]
    if row.get("base"):
        payload.append(row["base"])
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def _check_evidence(evidence: JsonObject) -> None:
    required = {"key", "profile", "version", "frequency", "last", "sessions", "runs"}
    allowed = required | {"procedure", "baseline", "grams", "corrections"}
    if not required <= evidence.keys() <= allowed or not re.fullmatch("[a-f0-9]{64}", str(evidence["key"])):
        raise ValueError("Evidencia de habilidad inválida")
    identifiers = [evidence["profile"]]
    if evidence.get("procedure"):
        identifiers.append(evidence["procedure"])
    for field in ("sessions", "runs", "corrections", "grams"):
        values = evidence.get(field, [])
        if not isinstance(values, list) or (field in ("sessions", "runs") and not values):
            raise ValueError("Faltan referencias de verificación")
        identifiers.extend(values)
    if any(not isinstance(v, str) or not re.fullmatch(r"[\w:>.-]{1,256}", v)
           or memory._SECRET_RE.search(v) or ".." in v for v in identifiers):
        raise ValueError("Referencia de evidencia inválida")
    if any(type(evidence.get(k, 0)) is not int or evidence.get(k, 0) < 0
           for k in ("frequency", "last", "version", "baseline")):
        raise ValueError("Las métricas de verificación no son válidas")


def _manual_base(library: Path, name: str, evidence: JsonObject, data: JsonObject) -> JsonObject:
    from backend.core.agent import skill_versions

    skill_id = skills._skill_id(_target(library, name))
    record = skills._read_review(library, skill_id)
    if not record or len(set(evidence["corrections"])) < 2 or len(record["entries"]) != 1:
        raise ValueError("Falta la versión aprobada o la evidencia de revisión")
    number = len(skill_versions.approvals(library, skill_id, record))
    ref = f"{evidence['profile']}:{skill_id}:{number}:{record['hash']}"
    if hashlib.sha256(ref.encode()).hexdigest() != evidence["key"]:
        raise ValueError("La habilidad cambió desde la ejecución")
    for row in data["items"].values():
        if (row.get("link") or row.get("base") or {}).get("id") == skill_id:
            raise ValueError("La habilidad ya tiene una sugerencia asociada")
    text = record["files"]["SKILL.md"]
    header = re.match(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n|$)", text, re.S)
    meta = skills._load_frontmatter(header[1]) if header else None
    if not isinstance(meta, dict) or set(meta) != {"name", "description"} or (
            _PRIVATE.search(text) or memory._SECRET_RE.search(text)):
        raise ValueError("La habilidad requiere edición manual")
    return {"id": skill_id, "name": name, "hash": record["hash"], "number": number}


def propose(library: Path, evidence: JsonObject, content: str) -> JsonObject:
    _check_evidence(evidence)
    meta = validate(content)
    key = evidence["key"]
    with _lock:
        data = _load(library)
        old = data["items"].get(key, {})
        if old and not (old.get("link") and len(set(evidence.get("corrections", []))) >= 2) and all(
                run.startswith("chat:") for run in evidence["runs"]):
            return {"skipped": True}
        if old.get("status") == "pending":
            raise ValueError("Ya hay una revisión pendiente")
        link = old.get("link")
        base = None
        if not link and evidence.get("corrections"):
            base = _manual_base(library, meta["name"], evidence, data)
        diff = ""
        target = link or base
        if target:
            previous = _approved_text(library, target)
            if meta["name"] != target["name"] or previous is None:
                raise ValueError("La habilidad cambió desde la aprobación")
            if link:
                validate(previous)
            if evidence.get("corrections") and _corrections(previous) == _corrections(content):
                raise ValueError("Añade la corrección a Errores conocidos y correcciones")
            diff = skills._diff_preview(previous, content)["preview"]
            if not diff:
                raise ValueError("La propuesta no contiene cambios")
        else:
            skills.create_target(meta["name"], library)
        row: JsonObject = {"status": "pending", "evidence": evidence, "content": content,
                           "link": link, "diff": diff}
        if base:
            row["base"] = base
        row["hash"] = _digest(row)
        data["items"][key] = row
        atomic_write_json(_path(library), data)
        return _public(row)


def _corrections(content: str) -> str:
    section = re.split(r"^## Errores conocidos y correcciones\r?$", content, maxsplit=1, flags=re.M)
    return section[1].split("\n## ", 1)[0].strip() if len(section) > 1 else ""


def _replace(target: Path, original: bytes, updated: bytes) -> None:
    with atomic_output_file(target, extension=".md", write_token=True, overwrite=True) as output:
        output.tmp_path.write_bytes(updated)
        if target.read_bytes() != original:
            raise ValueError("La habilidad cambió durante la revisión")


def _restore(library: Path, target: Path, original: bytes | None, updated: bytes,
             previous: JsonObject | None, expected: str) -> None:
    if _target(library, target.parent.name) != target or target.read_bytes() != updated:
        raise ValueError("La habilidad cambió durante la revisión. Se conservó el cambio externo.")
    skill_id = skills._skill_id(target)
    current = skills._read_review(library, skill_id)
    if current != previous and (not current or current["hash"] != expected):
        raise ValueError("La revisión cambió. Se conservó el cambio externo.")
    if original is None:
        target.unlink()
    else:
        _replace(target, updated, original)
    if current != previous:
        if previous is None:
            skills._review_file(library, skill_id).unlink()
        else:
            skills._write_review(library, skill_id, previous)


@contextmanager
def _publish(library: Path, row: JsonObject, content: str) -> Iterator[JsonObject]:
    meta = validate(content)
    target = _target(library, meta["name"])
    skill_id = skills._skill_id(target)
    review = skills._read_review(library, skill_id)
    link = row.get("link") or row.get("base")
    updated = content.encode("utf-8")
    original = None
    if link:
        previous = _approved_text(library, link)
        if meta["name"] != link["name"] or previous is None:
            raise ValueError("La habilidad cambió desde que se propuso la revisión")
        if row.get("base") and review:
            from backend.core.agent import skill_versions

            if len(skill_versions.approvals(library, skill_id, review)) != link["number"]:
                raise ValueError("La versión aprobada cambió desde la propuesta")
        original = previous.encode("utf-8")
        expected = skills._snapshot_tree(target.parent, content)["hash"]
        _replace(target, original, updated)
    else:
        skills.create_target(meta["name"], library)
        target.parent.mkdir(parents=True, exist_ok=True)
        skills._publish(target, updated)
        expected = ""
    try:
        snapshot = skills._snapshot_tree(target.parent)
        if len(snapshot["entries"]) != 1 or snapshot["files"].get("SKILL.md") != content:
            raise ValueError("La habilidad cambió durante la revisión")
        expected = expected or snapshot["hash"]
        evidence = row["evidence"]
        origin = "corrections" if evidence.get("corrections") else "repetition"
        result = skills.approve(skill_id, expected, {}, library, source={"origin": origin, **_promotion(evidence)})
        row["link"] = {**meta, **_promotion(evidence), "layer": memory.LAYERS["skill"], "id": skill_id, "hash": expected, "approved_at": int(time.time() * 1000),
                       **{k: evidence.get(k) for k in
                          ("key", "procedure", "version", "profile", "last", "baseline", "corrections")}}
        result["skill"].update(_promotion(evidence))
        if row.get("base"):
            row["link"] = None
        yield result
    except Exception:
        _restore(library, target, original, updated, review, expected)
        raise


def _finish(library: Path, data: JsonObject, row: JsonObject, status: str) -> None:
    row["status"] = status
    row.pop("base", None)
    del row["content"], row["diff"]
    atomic_write_json(_path(library), data)


def decide(library: Path, key: str, expected: str, action: str, content: str | None = None) -> JsonObject:
    with _lock:
        data = _load(library)
        row = data["items"].get(key)
        if not row or row["status"] != "pending" or _digest(row) != expected or row["hash"] != expected:
            raise ValueError("La sugerencia cambió. Vuelve a abrirla.")
        if action == "dismiss":
            result: JsonObject = {"approved": False}
            _finish(library, data, row, "dismissed")
        elif action in ("approve", "edit"):
            with _publish(library, row, row["content"] if action == "approve" else content or "") as result:
                _finish(library, data, row, "approved")
        else:
            raise ValueError("Decisión no válida")
        logger.info("agent.skill_decision status=%s key=%s", row["status"], key[:12])
        return result
