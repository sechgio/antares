from __future__ import annotations

import hashlib
import json
import logging
import ntpath
import os
import sqlite3
import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import TimeoutError as FutureTimeoutError
from datetime import date
from pathlib import Path
from typing import cast
from urllib.parse import urlsplit
from weakref import WeakValueDictionary

from backend.core.agent import (
    agent_tools,
    artifact_versions,
    drafts,
    leases,
    questions,
    resource_grants,
    subagent,
    tool_failure,
)
from backend.core.agent import progress as agent_progress
from backend.core.agent import undo as undo_journal
from backend.core.agent.agent_chat import replay_safe, result_failed, scrub_secrets, tool_specs
from backend.core.agent.cancel import RunCancelled, _CancelEvent, await_or_cancel
from backend.core.agent.profile_usage import ProfileUsage
from backend.core.exceptions import DatabaseError
from backend.core.integrations import mcp_servers
from backend.core.integrations.types import JsonObject
from backend.core.ipc_catalog import (
    allows_raw_output_path,
    file_tokens_for,
    lane_for,
    timeout_ms_for,
    write_path_keys_for,
)
from backend.core.json_store import backup_corrupt_file
from backend.core.scheduler import get_scheduler
from backend.utils.atomic_write import atomic_write_json
from backend.utils.paths import user_data_path

logger = logging.getLogger(__name__)


def _schema_values(value: object, segments: tuple[str, ...]) -> list[object]:
    if not segments:
        return [value]
    if segments[0] == "*":
        children = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
        return [item for child in children for item in _schema_values(child, segments[1:])]
    return _schema_values(value[segments[0]], segments[1:]) if isinstance(value, dict) and segments[0] in value else []


def read_resources(
    method: str, args: JsonObject, grants: dict[str, JsonObject], drafts_root: Path | None = None,
) -> list[JsonObject]:
    revisions: list[JsonObject] = []
    for schema in file_tokens_for(method):
        for value in _schema_values(args, schema):
            if not value or (isinstance(value, str) and value.startswith(("data:", "canvas-asset:"))):
                continue
            if not isinstance(value, str):
                raise ValueError("El archivo del paso no está autorizado; elígelo o usa la entrada de imágenes")
            draft = drafts.inside(drafts_root, value) if drafts_root is not None else None
            if draft is not None and draft.is_file():
                stat = draft.stat()
                revisions.append({"path": str(draft), "size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "value": value})
                continue
            revisions.append({**resource_grants.check(value, grants), "value": value})
    return sorted(revisions, key=lambda r: str(r["path"]))


def _write_keys(method: str) -> frozenset[str]:
    keys = write_path_keys_for(method) | {"outputPath", "output_path", "output_dir", "outputDir", "output_folder", "destino"}
    return keys | {"path"} if allows_raw_output_path(method) else keys


def _validate_action_paths(
    method: str, args: JsonObject, grants: dict[str, JsonObject] | None = None, drafts_root: Path | None = None,
) -> None:
    read_resources(method, args, grants or {}, drafts_root)
    for key in ("_resolved_file_token_path", "_resolved_output_path"):
        if args.get(key):
            raise ValueError("El agente no puede concederse permisos de archivos")
    for key in _write_keys(method):
        value = args.get(key)
        if not value:
            continue
        if not isinstance(value, str) or drafts_root is None or drafts.inside(drafts_root, value) is None:
            raise ValueError("El destino del paso no está autorizado; el agente escribe en sus borradores")

_MAX_TOOL_RESULT_CHARS = 6_000
_MAX_RECEIPT_CHARS = 2 * 1024 * 1024
_APPROVAL_TTL_MS = 24 * 3600 * 1000
_INTERRUPTED_RESULT = json.dumps(
    {"error": "Acción interrumpida: el resultado puede ser incierto. Compruébalo antes de repetirla."},
    ensure_ascii=False,
)


def _now_ms() -> float:
    return time.time() * 1000


COMPUTER_APP_GRANT_MAX_USES = 25


def fingerprint(method: str, params: object) -> str:
    canonical = json.dumps({"method": method, "params": params}, sort_keys=True, ensure_ascii=False,
                           separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _requires_manual_approval(approval: JsonObject) -> bool:
    return bool(approval.get("manual_only")) or approval.get("method") in {"mail_send", "slack_post"}


def _describe_change(method: str, approval: JsonObject) -> None:
    target = undo_journal.undo_target(str(method), approval["resources"])
    approval["undo_possible"] = bool(target and target.get("size", 0) <= undo_journal.MAX_SNAPSHOT_BYTES)
    if method in {"fs_edit", "fs_write"} and target:
        creating = target.get("exists") is False
        approval.update(risk="low" if creating else "medium",
                        risk_reason="Se creará un archivo" if creating else "Se modificará un archivo existente")
    if method in {"mail_send", "slack_post"}:
        approval.update(risk="high", risk_reason="Otras personas recibirán el contenido")


def temporary_scope(approval: JsonObject) -> str | None:
    if _requires_manual_approval(approval) or approval.get("risk") == "high":
        return None
    method = approval.get("method")
    resources = approval.get("resources") or []
    if method in {"fs_write", "fs_edit"} and len(resources) == 1:
        path = Path(str(resources[0].get("path", "")))
        if path.is_absolute():
            return str(path.parent)
    context = approval.get("context") or {}
    if method in {"web_click", "web_hover", "web_scroll", "web_read", "web_find"} and context.get("policy_blocked") is False:
        url = urlsplit(str(context.get("page_url") or ""))
        if url.scheme == "https" and url.hostname == context.get("domain") and not url.username and not url.password:
            return "https://" + url.netloc.lower()
    return None


def dispatch_key(session_id: str, call_id: str) -> str:
    """El ``call_id`` del proveedor solo es único dentro de su conversación."""
    return f"{session_id}:{call_id}"


def _approved_call(approval: JsonObject, session_id: str, call_id: str, method: str) -> bool:
    return (approval.get("status") == "approved" and approval.get("session_id") == session_id
            and approval.get("call_id") == call_id and approval.get("method") == method)


def summarize_result(full: str, op_id: str) -> str:
    if len(full) <= _MAX_TOOL_RESULT_CHARS:
        return full
    return _result_preview(full, op_id, result_failed(full))


def _result_preview(full: str, op_id: str, failed: bool) -> str:
    side = 2800
    while True:
        preview = json.dumps({"truncated": True, "total_chars": len(full), "preview": full[:side],
                              "tail": full[-side:], "output_id": f"result:{op_id}", "read_with": "shell_output",
                              **({"isError": True} if failed else {})}, ensure_ascii=False)
        if len(preview) <= _MAX_TOOL_RESULT_CHARS:
            return preview
        side //= 2


def _corrupt_store_error(path: Path, reason: str) -> DatabaseError:
    try:
        backup = backup_corrupt_file(path)
    except OSError:
        return DatabaseError(f"{reason} en {path.name}; el original no se modificó y no se pudo crear una copia")
    return DatabaseError(f"{reason} en {path.name}; copia de recuperación: {backup.name}")


def _read_store_payload(path: Path, expected: type[object], missing: object) -> object:
    try:
        value: object = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return missing
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _corrupt_store_error(path, "JSON corrupto") from exc
    except OSError as exc:
        raise DatabaseError(f"No se pudo leer el archivo {path.name}; no se modificó") from exc
    if not isinstance(value, expected):
        raise _corrupt_store_error(path, "Formato JSON incompatible")
    return value


class AgentStore:
    def __init__(self, base_dir: Path | None = None) -> None:
        base = base_dir or user_data_path("ai-agent")
        base.mkdir(parents=True, exist_ok=True)
        self.base_dir = base
        self.usage = ProfileUsage(base / "agent.sqlite")
        self._sessions_path = base / "sessions.json"
        self._approvals_path = base / "approvals.json"
        self._temporary: dict[str, dict[str, JsonObject]] = {}
        self._grants_path = base / "grants.json"
        self._drafts_root = base / "drafts"
        self._undo = undo_journal.UndoJournal(base)
        self._dispatches_path = base / "dispatches.json"
        self._messages_dir = base / "messages"
        self._messages_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._sessions: dict[str, JsonObject] = self._read(self._sessions_path)
        self._approvals: dict[str, JsonObject] = self._read(self._approvals_path)
        self._grants: dict[str, JsonObject] = self._read(self._grants_path)
        self._approvals_dirty = False
        self._grants_dirty = False
        self._publication_locks: WeakValueDictionary[tuple[str, str], threading.Lock] = WeakValueDictionary()
        self._artifacts_path = base / "artifacts.json"
        self._artifacts: dict[str, JsonObject] = self._read(self._artifacts_path)
        self._questions_path = base / "questions.json"
        self._questions: dict[str, JsonObject] = self._read(self._questions_path)
        self._panels_path = base / "panels.json"
        self._panels: dict[str, JsonObject] = self._read(self._panels_path)
        loaded = self._read(self._dispatches_path)
        for question in self._questions.values():
            if question.get("status") == "pending":
                question["status"] = "interrupted"
        atomic_write_json(self._questions_path, self._questions)
        self._dispatches: dict[str, JsonObject] = {
            (key if ":" in key or not isinstance(rec, dict) or not rec.get("session_id")
             else dispatch_key(str(rec["session_id"]), str(rec.get("call_id") or key))): rec
            for key, rec in loaded.items()
        }
        if self._dispatches.keys() != loaded.keys():
            self._write_dispatches()
        self.reconcile_stale_dispatches()
        consumed = False
        for record in self._dispatches.values():
            approval = self._approvals.get(str(record.get("approval_id") or ""))
            if approval is not None and not approval.get("consumed_by"):
                approval["consumed_by"] = record.get("op_id") or record.get("call_id")
                consumed = True
        if consumed:
            self._write_approvals()

    @staticmethod
    def _read(path: Path) -> dict[str, JsonObject]:
        return cast("dict[str, JsonObject]", _read_store_payload(path, dict, {}))

    def _write_sessions(self) -> None:
        atomic_write_json(self._sessions_path, self._sessions)

    def _write_approvals(self) -> None:
        self._approvals_dirty = True
        atomic_write_json(self._approvals_path, self._approvals)
        self._approvals_dirty = False

    def _commit_approval(self, approval: JsonObject) -> None:
        updated = {**self._approvals, approval["id"]: approval}
        atomic_write_json(self._approvals_path, updated)
        self._approvals = updated
        self._approvals_dirty = False

    def _write_grants(self) -> None:
        self._grants_dirty = True
        atomic_write_json(self._grants_path, self._grants)
        self._grants_dirty = False

    def _commit_session_grants(self, session_id: str, grants: JsonObject) -> None:
        updated = {**self._grants, session_id: grants}
        atomic_write_json(self._grants_path, updated)
        self._grants = updated
        self._grants_dirty = False

    def _write_dispatches(self) -> None:
        atomic_write_json(self._dispatches_path, self._dispatches)

    def _messages_path(self, session_id: str) -> Path:
        safe = "".join(ch for ch in session_id if ch.isalnum() or ch in "-_")[:64]
        return self._messages_dir / f"{safe}.json"

    def _read_messages(self, session_id: str) -> list[JsonObject]:
        return cast("list[JsonObject]", _read_store_payload(self._messages_path(session_id), list, []))

    def _write_messages(self, session_id: str, messages: list[JsonObject]) -> None:
        atomic_write_json(self._messages_path(session_id), messages)

    def get_session(self, session_id: str) -> JsonObject | None:
        with self._lock:
            session = self._sessions.get(session_id)
            return dict(session) if isinstance(session, dict) else None

    def mark_interrupted_turns(self) -> int:
        """Marca en disco los turnos interrumpidos de sesiones heredadas.

        ``sessions.json`` ya no recibe sesiones nuevas (la capa CRUD se eliminó;
        Electron persiste sus propias conversaciones): ``get_session`` y este
        método solo atienden datos preexistentes escritos por versiones anteriores.
        """
        marked = 0
        with self._lock:
            for session_id in list(self._sessions):
                pending = {a["call_id"] for a in self.pending_approvals(session_id)}
                messages = self._read_messages(session_id)
                changed = False
                for msg in messages:
                    for call in msg.get("tool_calls") or []:
                        if call.get("status") in ("queued", "running", "pending") and call["id"] not in pending:
                            call.update(status="interrupted", result=_INTERRUPTED_RESULT)
                            changed = True
                partial = self._sessions[session_id].pop("_partial_text", "")
                if (
                    partial and messages and messages[-1].get("role") == "assistant"
                    and not messages[-1].get("tool_calls")
                    and str(messages[-1].get("content") or "").startswith(partial)
                ):
                    partial = ""
                interrupted = bool(messages and (
                    messages[-1].get("role") in ("user", "tool_result")
                    or messages[-1].get("tool_calls")
                ))
                if not pending and (partial or interrupted):
                    messages.append({
                        "role": "assistant",
                        "content": (f"{partial}\n\n" if partial else "") + (
                            "⚠ El turno anterior quedó interrumpido al cerrar la aplicación. "
                            "Comprueba las acciones antes de continuar; no se han repetido automáticamente."
                        ),
                        "ts": _now_ms(),
                    })
                    marked += 1
                    changed = True
                if changed:
                    self._write_messages(session_id, messages)
            self._write_sessions()
        return marked

    def temporary_grants(self, session_id: str) -> list[JsonObject]:
        with self._lock:
            now = _now_ms()
            live = {k: v for k, v in self._temporary.get(session_id, {}).items() if v["expires_at"] > now}
            self._temporary[session_id] = live
            return [dict(v) for v in live.values()]

    def revoke_temporary(self, session_id: str, key: str) -> bool:
        with self._lock:
            return self._temporary.get(session_id, {}).pop(key, None) is not None

    def _add_temporary_grants(self, session_id: str, records: list[JsonObject]) -> None:
        with self._lock:
            for item in records:
                scope = temporary_scope(item)
                if not scope or item.get("session_id") != session_id or item.get("status") != "approved" or item.get("source") != "manual":
                    raise ValueError("La acción no admite un permiso temporal")
                key = fingerprint(item["method"], {"scope": scope})
                self._temporary.setdefault(session_id, {})[key] = {
                    "key": key, "method": item["method"], "scope": scope, "expires_at": _now_ms() + 900_000,
                }

    @staticmethod
    def _grant_key(record: JsonObject) -> str:
        return str(record["key"]) if record.get("key") else resource_grants.grant_key(record)

    def add_grants(self, session_id: str, records: list[JsonObject], *, temporary: bool = False) -> None:
        if temporary:
            self._add_temporary_grants(session_id, records)
            return
        with self._lock:
            session_grants = dict(self._grants.get(session_id, {}))
            for record in records:
                key = self._grant_key(record)
                if record.get("kind") == "computer_app" and not isinstance(record.get("max_uses"), int):
                    record = {**record, "uses": 0, "max_uses": COMPUTER_APP_GRANT_MAX_USES}
                session_grants[key] = record
            self._commit_session_grants(session_id, session_grants)

    def consume_computer_app_grant(self, session_id: str, key: str) -> bool:
        """Consume un uso del grant computer_app; False si no existe o agotó.

        Los grants de recursos (carpetas y archivos adjuntos por el usuario)
        no pasan por aquí: solo el auto-aprobado de lanzar una app del agente.
        """
        with self._lock:
            grant = (self._grants.get(session_id) or {}).get(key)
            if not isinstance(grant, dict) or grant.get("kind") != "computer_app":
                return False
            grant["uses"] = int(grant.get("uses") or 0) + 1
            max_uses = grant.get("max_uses")
            exhausted = isinstance(max_uses, int) and grant["uses"] > max_uses
            self._write_grants()
            return not exhausted

    def drafts_dir(self, session_id: str) -> Path:
        safe = "".join(ch for ch in session_id if ch.isalnum() or ch in "-_")[:64]
        if not safe:
            raise ValueError("Sesión de agente no válida")
        return self._drafts_root / safe

    def workspace_dir(self, session_id: str) -> Path:
        """Raíz de la conversación: la carpeta adjunta activa o, sin ella, los borradores."""
        for grant in self.grants_for(session_id).values():
            if grant.get("mode") == "folder" and grant.get("active"):
                try:
                    stat = os.stat(str(grant["path"]))
                except OSError:
                    break
                if (grant.get("dev"), grant.get("ino")) == (stat.st_dev, stat.st_ino) and Path(grant["path"]).is_dir():
                    return Path(str(grant["path"]))
                break
        return self.drafts_dir(session_id)

    def set_workspace(self, session_id: str, path: str | None) -> str | None:
        with self._lock:
            grants = self.grants_for(session_id)
            target = os.path.normcase(path) if path else None
            if target is not None and not any(
                    g.get("mode") == "folder" and os.path.normcase(str(g["path"])) == target for g in grants.values()):
                raise ValueError("La carpeta no está adjunta a esta conversación")
            active = None
            for grant in grants.values():
                if grant.get("mode") == "folder" and target is not None and os.path.normcase(str(grant["path"])) == target:
                    grant["active"] = True
                    active = str(grant["path"])
                else:
                    grant.pop("active", None)
            self._commit_session_grants(session_id, grants)
            return active

    def grants_for(self, session_id: str) -> dict[str, JsonObject]:
        with self._lock:
            return {key: dict(value) for key, value in (self._grants.get(session_id) or {}).items()}

    def all_grants(self) -> dict[str, JsonObject]:
        with self._lock:
            return {f"{session_id}:{key}": dict(value)
                    for session_id, grants in self._grants.items() for key, value in grants.items()}

    def revoke_grant(self, session_id: str, path: str) -> int:
        with self._lock:
            grants = self._grants.get(session_id) or {}
            keys = [key for key, record in grants.items() if str(record.get("path")) == path]
            for key in keys:
                del grants[key]
            self._flush_revocations(bool(keys))
            return len(keys)

    def _flush_revocations(self, changed: bool) -> None:
        if changed or self._grants_dirty:
            self._write_grants()

    def accounts_for(self, session_id: str) -> list[str]:
        with self._lock:
            found = {str((a.get("context") or {}).get("account")) for a in self._approvals.values()
                     if a.get("session_id") == session_id and a.get("status") == "approved"
                     and (a.get("context") or {}).get("account")}
            return sorted(found)

    def revoke_grants(self, session_id: str) -> int:
        with self._lock:
            self._temporary.pop(session_id, None)
            removed = self._grants.pop(session_id, None)
            self._flush_revocations(removed is not None)
            return len(removed or {})

    def add_artifact(self, session_id: str, artifact: JsonObject, *, expected_revision: str | None = None) -> JsonObject:
        key = (session_id, artifact["id"])
        with self._lock:
            publication = self._publication_locks.setdefault(key, threading.Lock())
        with publication:
            return self._publish_artifact(session_id, artifact, expected_revision)

    def _publish_artifact(self, session_id: str, artifact: JsonObject, expected_revision: str | None) -> JsonObject:
        record = {**artifact, "session_id": session_id, "created_at": _now_ms()}
        with self._lock:
            entry = self._artifacts.get(session_id, {"items": []})
            existing = next((item for item in entry["items"] if item["id"] == record["id"]), None)
            if expected_revision is not None:
                if existing is None or existing.get("kind") != "page" or existing["template_revision"] != expected_revision:
                    raise ValueError("La página cambió; lee artifacts_list antes de actualizarla")
                record["created_at"] = existing["created_at"]
                updated = {**entry, "items": [record if item is existing else item for item in entry["items"]]}
            elif existing is not None:
                return dict(existing)
            else:
                updated = {**entry, "items": [*entry["items"], record]}
            atomic_write_json(self._artifacts_path, {**self._artifacts, session_id: updated})
            self._artifacts[session_id] = updated
        self._record_artifact_revision(session_id, record)
        return dict(record)

    def _record_artifact_revision(self, session_id: str, record: JsonObject) -> None:
        try:
            artifact_versions.record(
                self.base_dir, session_id, record, self.drafts_dir(session_id), {"session_id": session_id},
            )
        except Exception as exc:
            raise artifact_versions.PublishedArtifactHistoryError(
                "El artefacto se guardó, pero no se pudo completar su historial de revisiones."
            ) from exc

    def update_artifact_file_hashes(self, session_id: str, artifact_id: str, hashes: dict[int, str]) -> None:
        """Apunta los archivos del artefacto a los bytes restaurados en borradores."""
        with self._lock:
            entry = self._artifacts.get(session_id, {})
            for position, item in enumerate(entry.get("items", [])):
                if item["id"] == artifact_id:
                    files = [{**file, "sha256": hashes[i]} if i in hashes else file
                             for i, file in enumerate(item.get("files", []))]
                    items = list(entry["items"])
                    items[position] = {**item, "files": files}
                    bucket = {**entry, "items": items}
                    atomic_write_json(self._artifacts_path, {**self._artifacts, session_id: bucket})
                    self._artifacts[session_id] = bucket
                    return
            raise ValueError("Artefacto no encontrado")

    def artifact_files_for(self, session_id: str) -> dict[Path, tuple[str, str]]:
        with self._lock:
            items = (self._artifacts.get(session_id) or {}).get("items", [])
            return {Path(file["path"]): (item["id"], file.get("sha256", ""))
                    for item in items for file in item.get("files", []) if file.get("path")}

    def artifacts_for(self, session_id: str) -> list[JsonObject]:
        with self._lock:
            items = [dict(item) for item in (self._artifacts.get(session_id) or {}).get("items", [])]
            if not items:
                return items
            receipts: dict[str | None, JsonObject] = {}
            for record in self._dispatches.values():
                if record.get("session_id") == session_id:
                    receipts.setdefault(record.get("artifact_id"), record)
            for item in items:
                match = receipts.get(item.get("id"))
                if match is not None:
                    item["receipt"] = {
                        "channel": match.get("channel"),
                        "approval_source": match.get("approval_source"),
                        "status": match.get("status"),
                    }
            return items

    def review_artifact(self, session_id: str, artifact_id: str, index: int, sha256: str) -> None:
        with self._lock:
            for item in (self._artifacts.get(session_id) or {}).get("items", []):
                if item["id"] == artifact_id:
                    item.setdefault("reviewed", {})[str(index)] = sha256
                    atomic_write_json(self._artifacts_path, self._artifacts)
                    return
            raise ValueError("Artefacto no encontrado")

    def dispatch_note(self, session_id: str, op_id: str, note: JsonObject) -> None:
        with self._lock:
            for record in self._dispatches.values():
                if record.get("op_id") == op_id and record.get("session_id") == session_id:
                    record.update(note)
                    self._write_dispatches()
                    return
            raise ValueError("La operación de impresión no está reservada")

    def profile_usage(self, profile_id: str, day: str) -> int:
        with self._lock:
            return sum(int((usage.get("days") or {}).get(day) or 0)
                       for record in self._dispatches.values()
                       if isinstance(usage := record.get("subagent_usage"), dict)
                       and usage.get("profile_id") == profile_id)

    def add_question(self, session_id: str, op_id: str, params: JsonObject, context: JsonObject | None = None) -> JsonObject:
        items = questions.validate(params)
        with self._lock:
            question = questions.prepare(session_id, op_id, items, context, reversed(self._questions.values()))
            self._questions[op_id] = question
            atomic_write_json(self._questions_path, self._questions)
            return dict(question)

    def questions_for(self, session_id: str) -> list[JsonObject]:
        with self._lock:
            return [{**item, "questions": questions.pending(item)} for item in self._questions.values()
                    if item.get("session_id") == session_id and item.get("status") == "pending"]

    def answer_question(self, session_id: str, question_id: str, answers: JsonObject) -> JsonObject:
        with self._lock:
            item = self._questions.get(question_id)
            if item is None or item.get("session_id") != session_id or item.get("status") != "pending":
                raise ValueError("La pregunta ya no está activa en esta conversación")
            questions.answer(item, answers)
            atomic_write_json(self._questions_path, self._questions)
            return dict(item)

    def add_panel(self, session_id: str, op_id: str, call_id: str, panel: JsonObject) -> JsonObject:
        from backend.core.agent.panels import revise, validate

        item = {"id": op_id, "session_id": session_id, "call_id": call_id, **validate(panel),
                "status": "open", "response": None, "created_at": _now_ms()}
        with self._lock:
            item = revise(self._panels, item)
            return self._save_panel(item["id"], item)

    def panels_for(self, session_id: str) -> list[JsonObject]:
        with self._lock:
            return [self._public_panel(item) for item in self._panels.values() if item.get("session_id") == session_id]

    @staticmethod
    def _public_panel(item: JsonObject) -> JsonObject:
        view = dict(item)
        view.pop("history", None)
        return view

    def respond_panel(self, session_id: str, panel_id: str, response: object, *, deliver: bool = False) -> tuple[JsonObject, str]:
        from backend.core.agent.panels import is_dismissal, response_message

        with self._lock:
            item = self._panels.get(panel_id)
            if item is None or item.get("session_id") != session_id:
                raise ValueError("El panel ya no está activo en esta conversación")
            if item.get("status") != "open":
                return self._replay_panel_response(item, response, deliver)
            message = response_message(item, response)
            status = "dismissed" if is_dismissal(item, response) else "answered"
            updated = {**item, "status": status, "response": response, **self._panel_delivery_fields(message, deliver)}
            return self._save_panel(panel_id, updated), message

    @staticmethod
    def _replay_panel_response(item: JsonObject, response: object, deliver: bool) -> tuple[JsonObject, str]:
        from backend.core.agent.panels import response_message

        if deliver and "delivery_pending" in item:
            saved = item["response"]
            if json.dumps(saved, sort_keys=True) == json.dumps(response, sort_keys=True):
                return dict(item), response_message(item, saved)
        raise ValueError("El panel ya no está activo en esta conversación")

    @staticmethod
    def _panel_delivery_fields(message: str, deliver: bool) -> JsonObject:
        if not deliver:
            return {}
        if len(message.encode("utf-16-le")) // 2 > 12_000:
            raise ValueError("La respuesta del panel supera 12.000 caracteres")
        return {"delivery_pending": True}

    def complete_panel_delivery(self, session_id: str, panel_id: str) -> JsonObject:
        with self._lock:
            item = self._panels.get(panel_id)
            if item is None or item.get("session_id") != session_id or "delivery_pending" not in item:
                raise ValueError("El panel no tiene una respuesta preparada en esta conversación")
            if not item["delivery_pending"]:
                return dict(item)
            return self._save_panel(panel_id, {**item, "delivery_pending": False})

    def _save_panel(self, panel_id: str, item: JsonObject) -> JsonObject:
        updated = {**self._panels, panel_id: item}
        atomic_write_json(self._panels_path, updated)
        self._panels = updated
        return dict(item)

    def attention(self) -> JsonObject:
        with self._lock:
            states = {str(record["session_id"]): "uncertain" for record in self._dispatches.values() if record["status"] == "uncertain"}
            states.update({str(item["session_id"]): "waiting_approval" for item in self.pending_approvals()})
            states.update({str(item["session_id"]): "waiting_input" for item in self._questions.values() if item["status"] == "pending"})
            return states

    @staticmethod
    def _pending_approval(session_id: str, call: JsonObject) -> JsonObject:
        params = call.get("params") or {}
        return {
            "id": uuid.uuid4().hex[:12],
            "session_id": session_id,
            "call_id": call["id"],
            "method": call["name"],
            "params": params,
            "fingerprint": call.get("fingerprint") or fingerprint(str(call["name"]), params),
            "status": "pending",
            "created_at": _now_ms(),
            "decided_at": None,
            "channel": call.get("channel") or None,
            "context": call.get("context") or {},
            "resources": call.get("resources") or [],
            **({"batch": call["batch"]} if call.get("batch") else {}),
            **({"rule_label": call["rule_label"]} if call.get("rule_label") else {}),
            **({"manual_only": True} if call.get("manual_only") else {}),
        }

    def create_approval(self, session_id: str, call: JsonObject) -> JsonObject:
        approval = self._pending_approval(session_id, call)
        with self._lock:
            _describe_change(call["name"], approval)
            for item in approval.get("batch", []):
                _describe_change(call["name"], item)
            scope = temporary_scope(approval)
            if scope and call.get("temporary_eligible") is not False:
                approval["temporary_scope"] = scope
            self._commit_approval(approval)
        return approval

    def _expire_stale_approvals(self) -> None:
        with self._lock:
            now = _now_ms()
            stale = [
                a for a in self._approvals.values()
                if a.get("status") in {"pending", "approved"} and not a.get("consumed_by")
                and now - float(a.get("created_at") or now) > _APPROVAL_TTL_MS
            ]
            if not stale:
                return
            for approval in stale:
                approval["status"] = "expired"
                approval["decided_at"] = now
            self._write_approvals()

    def pending_approvals(self, session_id: str | None = None) -> list[JsonObject]:
        self._expire_stale_approvals()
        with self._lock:
            out = [
                dict(a)
                for a in self._approvals.values()
                if a.get("status") == "pending" and (session_id is None or a.get("session_id") == session_id)
            ]
            return sorted(out, key=lambda a: a.get("created_at") or 0)

    def get_approval(self, approval_id: str) -> JsonObject | None:
        with self._lock:
            approval = self._approvals.get(approval_id)
            return dict(approval) if isinstance(approval, dict) else None

    def _approval_decision(self, approval: JsonObject, approved: bool, source: str, reason: str,
                           temporary: bool, selected: list[str] | None, revision: JsonObject | None) -> JsonObject | None:
        if approved and source != "manual" and _requires_manual_approval(approval):
            return None
        session = approval["session_id"]
        scope = temporary_scope(approval)
        if temporary and (not approved or source != "manual" or not scope or scope != approval.get("temporary_scope")):
            return None
        if source == "temporary" and (not scope or approval.get("temporary_scope") != scope):
            return None
        if source == "temporary" and not self._has_temporary_grant(session, approval):
            return None
        if revision:
            if not approved or source != "manual" or approval["method"] not in {"mail_send", "slack_post"}:
                return None
            approval = {**approval, "params": revision["params"], "context": revision["context"],
                        "original_params": approval["params"], "fingerprint": fingerprint(approval["method"], revision)}
        decision = {**approval, "status": "approved" if approved else "denied",
                    "source": source, "decided_at": _now_ms()}
        if selected is not None:
            if not approval.get("batch") or source != "manual" or approved != (approval["call_id"] in selected):
                return None
            ids = {approval["call_id"], *(item["call_id"] for item in approval["batch"])}
            if not selected or len(selected) != len(set(selected)) or not ids.issuperset(selected):
                return None
            decision["selected"] = selected
        if not approved and reason:
            decision["reason"] = reason
        return decision

    def decide_approval(self, approval_id: str, approved: bool, source: str = "manual", *,
                        reason: str = "", temporary: bool = False, selected: list[str] | None = None,
                        revision: JsonObject | None = None) -> JsonObject | None:
        self._expire_stale_approvals()
        with self._lock:
            approval = self._approvals.get(approval_id)
            if approval is None or approval.get("status") != "pending":
                return None
            decision = self._approval_decision(approval, approved, source, reason, temporary, selected, revision)
            if decision is None:
                return None
            self._commit_approval(decision)
            if temporary:
                self.add_grants(approval["session_id"], [decision], temporary=True)
            return dict(decision)

    def note_approval_risk(self, approval_id: str, risk: str, reason: str) -> None:
        """Anota el veredicto del guard en una aprobación pendiente.

        Deja rastro observable de por qué se auto-aprobó o se escaló, sin cambiar
        el estado de la aprobación.
        """
        with self._lock:
            approval = self._approvals.get(approval_id)
            if not isinstance(approval, dict) or approval.get("status") != "pending":
                return
            approval["risk"] = risk
            approval["risk_reason"] = reason
            self._write_approvals()

    def approval_for_call(self, session_id: str, call_id: str) -> JsonObject | None:
        self._expire_stale_approvals()
        with self._lock:
            latest = None
            for approval in self._approvals.values():
                if approval.get("session_id") == session_id and approval.get("call_id") == call_id:
                    latest = approval
            return dict(latest) if latest is not None else None

    def _renew_mail_approval(self, session_id: str, call_id: str, call: JsonObject, replaces: str) -> JsonObject:
        previous = self._approvals.get(replaces)
        if (previous and previous.get("session_id") == session_id and previous.get("call_id") == call_id
                and previous.get("method") == "mail_send" and previous.get("status") == "approved"
                and not previous.get("consumed_by") and previous.get("params") == call["params"]
                and previous.get("fingerprint") != call["fingerprint"]
                and self.get_dispatch(session_id, call_id) is None):
            previous["status"] = "expired"
            previous["decided_at"] = _now_ms()
            return self.create_approval(session_id, call)
        raise ValueError("La aprobación anterior ya no se puede renovar")

    def ensure_approval(self, session_id: str, call: JsonObject, replaces: str | None = None) -> JsonObject:
        with self._lock:
            call_id = str(call["id"])
            if replaces is not None and call["name"] == "mail_send":
                return self._renew_mail_approval(session_id, call_id, call, replaces)
            current = self.approval_for_call(session_id, call_id)
            if (current and current["method"] == call["name"] and call["name"] in {"fs_write", "fs_edit"}
                    and current["status"] == "approved" and not current.get("consumed_by")
                    and current["fingerprint"] != call.get("fingerprint", current["fingerprint"])
                    and self.get_dispatch(session_id, call_id) is None):
                self._commit_approval({**current, "status": "expired", "decided_at": _now_ms()})
                call = {**call, "manual_only": True, "batch": [], "rule_label": "El archivo o los parámetros cambiaron"}
                current = None
            return current or self.create_approval(session_id, call)

    def expire_approval(self, approval_id: str) -> None:
        with self._lock:
            approval = self._approvals.get(approval_id)
            if isinstance(approval, dict) and approval.get("status") == "pending":
                approval["status"] = "expired"
                approval["decided_at"] = _now_ms()
                self._write_approvals()

    def deny_pending_approvals(self, session_id: str) -> list[str]:
        self._expire_stale_approvals()
        with self._lock:
            denied: list[str] = []
            for approval in self._approvals.values():
                if approval.get("session_id") == session_id and approval.get("status") == "pending":
                    approval["status"] = "denied"
                    approval["source"] = "cancel"
                    approval["decided_at"] = _now_ms()
                    denied.append(str(approval["id"]))
            self._flush_denials(denied)
            return denied

    def _flush_denials(self, denied: list[str]) -> None:
        if denied or self._approvals_dirty:
            self._write_approvals()

    def reconcile_stale_dispatches(self) -> None:
        """Reconcilia los dispatches ``running`` heredados de un proceso anterior.

        Llamada desde ``__init__`` antes de aceptar ejecuciones nuevas: todo
        registro ``running`` leído de disco pertenece a una ejecución que ya no
        puede terminar y pasa a ``uncertain``, salvo que el recibo verifique el
        efecto (escritura aplicada o impresión enviada).
        """
        with self._lock:
            dirty = False
            for record in self._dispatches.values():
                if record.get("status") == "running":
                    record["status"] = "uncertain"
                    record["result"] = _INTERRUPTED_RESULT
                    record["summary"] = _INTERRUPTED_RESULT
                    if record.get("method") == "artifact_print":
                        from backend.core.printing import printer_job_status

                        print_approval = self._approvals.get(str(record.get("approval_id"))) or {}
                        printer = record.get("printer_name") or (print_approval.get("params") or {}).get("printer_name")
                        try:
                            receipt = printer_job_status(str(printer or ""), f"Antares-{record['op_id']}")
                            record["status"] = "submitted" if receipt.get("submitted") else "uncertain"
                            record["result"] = json.dumps({**receipt, "recovered": True, "interrupted": not receipt.get("submitted")}, ensure_ascii=False)
                            record["summary"] = record["result"]
                        except Exception:
                            logger.warning("No se pudo verificar el trabajo de impresión %s", record.get("op_id"), exc_info=True)
                    dirty = True
            self._undo.prune()
            for record in self._dispatches.values():
                undo = record.get("undo")
                if not isinstance(undo, dict) or not undo.get("available"):
                    continue
                directory = undo.get("dir")
                if not isinstance(directory, str) or not Path(directory).is_dir():
                    undo["available"] = False
                    undo["reason"] = "La copia de seguridad expiró"
                    dirty = True
            for record in self._dispatches.values():
                if record.get("status") != "uncertain":
                    continue
                undo = record.get("undo")
                if not isinstance(undo, dict) or not undo.get("available"):
                    continue
                if self._undo.matches_after(undo):
                    record["status"] = "succeeded"
                    recovered_result = json.dumps(
                        {"recovered": True, "detail": "La escritura terminó antes de que la aplicación se cerrara"},
                        ensure_ascii=False,
                    )
                    record["result"] = recovered_result
                    record["summary"] = recovered_result
                    record.setdefault("finished_at", _now_ms())
                    dirty = True
                else:
                    undo["available"] = False
                    undo["reason"] = (
                        "La escritura quedó sin confirmar; no hay un resultado verificado que deshacer"
                        if not undo.get("after_sha256")
                        else "El archivo no coincide con el resultado esperado; no se puede deshacer con seguridad"
                    )
                    dirty = True
            if dirty:
                self._write_dispatches()

    def dispatches_for(self, session_id: str) -> list[JsonObject]:
        with self._lock:
            return [{k: v for k, v in record.items() if k != "result"}
                    for record in self._dispatches.values() if record.get("session_id") == session_id]

    def get_dispatch(self, session_id: str, call_id: str) -> JsonObject | None:
        with self._lock:
            record = self._dispatches.get(dispatch_key(session_id, call_id))
            return dict(record) if isinstance(record, dict) else None

    def _has_temporary_grant(self, session_id: str, approval: JsonObject) -> bool:
        scope = temporary_scope(approval)
        return any(g["scope"] == scope and g["method"] == approval["method"] for g in self.temporary_grants(session_id))

    def dispatch_claim(
        self, session_id: str, call_id: str, method: str, params: JsonObject, approval_id: str | None,
        *, channel: str | None = None, approval_source: str | None = None,
    ) -> tuple[str, JsonObject]:
        intent = fingerprint(method, params)
        key = dispatch_key(session_id, call_id)
        with self._lock:
            existing = self._dispatches.get(key)
            if isinstance(existing, dict):
                same = existing.get("method") == method and existing.get("fingerprint") in (None, intent)
                if not (same and existing.get("status") == "uncertain" and replay_safe(method)):
                    return ("existing" if same else "conflict"), dict(existing)
            approval = None
            if approval_id is not None:
                self._expire_stale_approvals()
                approval = self._approvals.get(approval_id)
                error = None
                if approval is None or not _approved_call(approval, session_id, call_id, method):
                    error = "La herramienta requiere una aprobación aprobada para esta llamada"
                elif (approval.get("fingerprint")
                      or fingerprint(str(approval.get("method")), approval.get("params") or {})) != intent:
                    return "rejected", {"error": "Los parámetros no coinciden con los aprobados; vuelve a pedir aprobación",
                                        "changed": True}
                elif approval.get("source") == "temporary" and not self._has_temporary_grant(session_id, approval):
                    error = "El permiso temporal expiró o se revocó. Vuelve a pedir aprobación"
                elif method in {"mail_send", "slack_post"} and approval.get("source") != "manual":
                    error = {
                        "mail_send": "El envío de correo requiere aprobación individual",
                        "slack_post": "Publicar en Slack requiere aprobación individual",
                    }[method]
                elif approval.get("consumed_by"):
                    error = "Esta aprobación ya se usó en otra ejecución"
                if error:
                    return "rejected", {"error": error}
            record: JsonObject = {
                "op_id": uuid.uuid4().hex,
                "call_id": call_id,
                "session_id": session_id,
                "method": method,
                "fingerprint": intent,
                "approval_id": approval_id,
                "approval_source": approval_source
                or (approval.get("source") if approval is not None else None)
                or ("manual" if approval is not None else "none"),
                "channel": channel or (approval.get("channel") if approval is not None else None),
                "status": "running",
                "started_at": _now_ms(),
                "result": None,
                "summary": None,
            }
            self._dispatches[key] = record
            self._write_dispatches()
            if approval is not None:
                approval["consumed_by"] = record["op_id"]
                self._write_approvals()
            return "new", dict(record)

    def result_output(self, session_id: str, op_id: str) -> str:
        with self._lock:
            record = next((item for item in self._dispatches.values()
                           if item.get("session_id") == session_id and item.get("op_id") == op_id), None)
            if not record or not record.get("summary"):
                raise ValueError("La salida no existe en esta conversación")
            result = record["result"]
            if record.get("result_ref"):
                receipt = self._dispatches_path.parent / "receipts" / f"{op_id}.json"
                result = json.loads(receipt.read_text(encoding="utf-8"))["result"]
            if not isinstance(result, str) or len(result) <= _MAX_TOOL_RESULT_CHARS:
                raise ValueError("El resultado no tiene una salida extensa")
            return result

    def dispatch_finish(self, session_id: str, call_id: str, op_id: str, status: str, result: str) -> None:
        with self._lock:
            record = self._dispatches.get(dispatch_key(session_id, call_id))
            if record is None or record.get("status") not in {"running", "uncertain"} or record.get("op_id") != op_id:
                return
            record["status"] = status
            if len(result) > _MAX_RECEIPT_CHARS:
                receipt = self._dispatches_path.parent / "receipts" / f"{op_id}.json"
                atomic_write_json(receipt, {"result": result})
                record["result_ref"] = str(receipt)
                record["result"] = summarize_result(result, op_id)
            else:
                record["result"] = result
            record["summary"] = result if record.get("method") == "mail_draft" and len(result) <= 50_000 else summarize_result(result, op_id)
            record["finished_at"] = _now_ms()
            approval_id = record.get("approval_id")
            approval = self._approvals.get(approval_id) if isinstance(approval_id, str) else None
            if (isinstance(approval, dict) and approval.get("status") == "approved"
                    and approval.get("consumed_by") == op_id):
                approval["status"] = "done"
                self._write_approvals()
            self._write_dispatches()

    def undo_prepare(self, session_id: str, call_id: str, op_id: str, method: str, resources: list[JsonObject]) -> None:
        undo = self._undo.prepare(op_id, method, resources)
        if undo is None:
            return
        with self._lock:
            record = self._dispatches.get(dispatch_key(session_id, call_id))
            if record is None or record.get("op_id") != op_id:
                self._undo.discard(undo)
                return
            record["undo"] = undo
            self._write_dispatches()

    def undo_finish(self, session_id: str, call_id: str, op_id: str) -> None:
        with self._lock:
            record = self._dispatches.get(dispatch_key(session_id, call_id))
            if record is None or record.get("op_id") != op_id or record.get("undo") is None:
                return
            record["undo"] = self._undo.finish(record.get("undo"))
            self._write_dispatches()

    def undo_effect(self, session_id: str, call_id: str) -> JsonObject:
        with self._lock:
            record = self._dispatches.get(dispatch_key(session_id, call_id))
            if record is None:
                raise ValueError("La acción ya no está disponible en esta conversación")
            undo = record.get("undo")
            if not isinstance(undo, dict) or not undo.get("available"):
                raise ValueError((undo or {}).get("reason") or "Esta acción no se puede deshacer")
            if undo.get("undone_at"):
                raise ValueError("Esta acción ya se deshizo")
            if record.get("status") != "succeeded":
                raise ValueError("Solo se pueden deshacer acciones completadas")
            self._undo.restore(undo)
            undo["undone_at"] = _now_ms()
            self._undo.discard(undo)
            self._write_dispatches()
            return {"undone": True, "path": undo.get("path"), "call_id": call_id}


def _subagent_approval_tools(offered: list[JsonObject], profile: JsonObject) -> set[str]:
    gated = {str(spec.get("name") or "") for spec in offered if spec.get("gated")}
    gated.update(profile.get("manual_tools") or [])
    return gated


class AgentRunner:
    def __init__(
        self,
        store: AgentStore,
        handler_getter: Callable[[str], Callable[[JsonObject], JsonObject] | None],
    ) -> None:
        self._store = store
        self._handler_getter = handler_getter
        self._store.mark_interrupted_turns()

    def _subagent_approval(
        self,
        session_id: str,
        name: str,
        params: JsonObject,
        agent_name: str,
        token: _CancelEvent | None,
    ) -> str | None:
        approval = self._store.ensure_approval(
            session_id,
            {
                "id": f"sub-{uuid.uuid4().hex[:12]}",
                "name": name,
                "params": params,
                "manual_only": True,
                "context": {"subagent": agent_name, "subagent_role": "worker"},
            },
        )
        approval_id = str(approval["id"])
        try:
            while True:
                if token is not None and token.cancelled:
                    raise RunCancelled()
                current = self._store.get_approval(approval_id)
                status = str((current or {}).get("status") or "expired")
                if status != "pending":
                    break
                if token is None:
                    time.sleep(0.2)
                elif token.wait(0.2):
                    raise RunCancelled()
        except RunCancelled:
            self._store.expire_approval(approval_id)
            raise
        if status == "approved":
            return None
        if status == "denied":
            return self._tool_failure(PermissionError("El usuario rechazó esta acción del subagente"))
        return json.dumps({"error": "La aprobación del subagente expiró; vuelve a intentarlo"}, ensure_ascii=False)

    def _run_subagent(self, call: JsonObject, token: _CancelEvent | None = None) -> str:
        profile = call.get("subagent")
        session_id = str(call.get("session_id") or "")
        raw_params = call.get("params")
        params: JsonObject = raw_params if isinstance(raw_params, dict) else {}
        session = self._store.get_session(session_id) if session_id else None
        if not isinstance(profile, dict) or not str(profile.get("name") or "").strip():
            return json.dumps({"error": "No hay un agente guardado disponible para esta delegación"}, ensure_ascii=False)
        provider = str(profile.get("provider") or (session or {}).get("provider") or "")
        model = str(profile.get("model") or (session or {}).get("model") or "")
        if session is None and (not provider or not model):
            return json.dumps({"error": "El subagente necesita una conversación activa"}, ensure_ascii=False)
        try:
            tasks = subagent.normalize_tasks(profile, params)
        except ValueError as err:
            return json.dumps({"error": str(err)[:300]}, ensure_ascii=False)
        specs = tool_specs()
        results: list[JsonObject] = []
        usage: JsonObject = {"input": 0, "output": 0}
        usage_days: dict[str, int] = {}

        def on_progress(event: JsonObject) -> None:
            if session_id:
                event_name = str(event.get("event") or "")
                fields = {key: value for key, value in event.items() if key != "event"}
                agent_progress.emit(session_id, "subagent", event_name, **fields)
            if token is not None:
                phase = {"start": "inicio", "step": "paso", "finish": "fin", "error": "error"}.get(
                    str(event.get("event") or ""), "progreso",
                )
                detail = str(
                    event.get("detail") or event.get("task") or event.get("tool") or event.get("status") or "",
                ).strip()
                label = str(event.get("name") or "Subagente")
                token.report(f"\n{label} · {phase}" + (f": {detail}" if detail else ""))

        def record_usage(current: JsonObject, metered: JsonObject) -> None:
            for key in usage:
                usage[key] += int(current.get(key) or 0)
            day = date.today().isoformat()
            usage_days[day] = usage_days.get(day, 0) + sum(int(current.get(key) or 0) for key in usage)
            if call.get("op_id"):
                self._store.dispatch_note(session_id, str(call["op_id"]), {
                    "subagent_usage": {"profile_id": profile.get("id"), "days": dict(usage_days)},
                })
            try:
                self._store.usage.record(
                    day=day, profile_id=str(profile.get("id") or ""), routine_id=str(profile.get("routine_id") or ""),
                    private=profile.get("private_usage") is True, provider=provider, model=model, usage=metered,
                )
            except (OSError, sqlite3.Error):
                logger.warning("No se pudo registrar el uso diario del subagente")

        def budget_stop() -> tuple[str, str] | None:
            remaining = profile.get("remaining_tokens")
            if remaining is not None and sum(usage.values()) >= int(remaining):
                return "token_budget", "Este agente agotó su presupuesto diario de tokens; amplíalo o continúa mañana."
            limit = profile.get("daily_usd")
            if isinstance(limit, (int, float)) and self._store.usage.usd_for_day(
                str(profile.get("id") or ""), date.today().isoformat(),
            ) >= limit:
                return "usd_budget", "Este agente agotó su presupuesto diario en USD; amplíalo o continúa mañana."
            return None

        for task in tasks:
            allowed = set(
                subagent.allowed_tool_names(
                    profile.get("tools"),
                    profile.get("enabled"),
                    role=str(task["role"]),
                    exclude_tools=task["exclude_tools"],
                )
            )
            offered = [spec for spec in specs if str(spec.get("name") or "") in allowed]
            offered_names = {str(spec.get("name") or "") for spec in offered}
            gated = _subagent_approval_tools(offered, profile)

            def execute(name: str, args: JsonObject, *, _offered: set[str] = offered_names, _gated: set[str] = gated) -> str:
                if name not in _offered:
                    return json.dumps(
                        {"error": f"Herramienta no disponible para el subagente: {name}"},
                        ensure_ascii=False,
                    )
                if name in _gated:
                    rejected = self._subagent_approval(
                        session_id, name, args, str(profile.get("name") or "Subagente"), token,
                    )
                    if rejected is not None:
                        return rejected
                result = self._execute(
                    {"id": f"sub-{uuid.uuid4().hex[:12]}", "name": name, "params": args,
                     "session_id": session_id, "profile_id": profile.get("id"),
                     "memory_scope": profile.get("memory_scope")}, token,
                )
                return leases.redact(result)

            try:
                results.append(
                    subagent.run(
                        provider=provider,
                        model=model,
                        agent=profile,
                        task=str(task["task"]),
                        tools=offered,
                        execute=execute,
                        role=str(task["role"]),
                        output_schema=task.get("output_schema"),
                        cancelled=(lambda: token.cancelled) if token is not None else None,
                        budget_stop=budget_stop,
                        on_usage=record_usage,
                        on_event=on_progress,
                        progress_id=str(call.get("id") or ""),
                    )
                )
            except RunCancelled:
                raise
            except Exception as err:
                return json.dumps({"error": str(err)[:300], **({"usage": usage} if any(usage.values()) else {})}, ensure_ascii=False)
        receipt = results[0] if params.get("tasks") is None else subagent.group_receipt(profile, results)
        if any(usage.values()):
            receipt["usage"] = usage
        return json.dumps(scrub_secrets(receipt), ensure_ascii=False)

    @staticmethod
    def _tool_failure(err: Exception, *, writes: bool = False) -> str:
        desktop = agent_tools.computer_desktop.DesktopUncertain
        failure = tool_failure.describe(err, writes=writes, uncertain=isinstance(err, desktop))
        if isinstance(err, desktop) and err.active_window_id:
            failure["active_window_id"] = err.active_window_id
        return json.dumps(scrub_secrets(failure), ensure_ascii=False)

    def _execute(self, call: JsonObject, token: _CancelEvent | None = None) -> str:
        if replay_safe(str(call.get("name") or "")):
            return tool_failure.read_once_more(lambda: self._execute_once(call, token), token)
        return self._execute_once(call, token)

    def _execute_mcp(self, server: str, name: str, call: JsonObject, token: _CancelEvent | None) -> str:
        params = call.get("params")
        try:
            options = {"approved_context": call["approved_context"]} if "approved_context" in call else {}
            if token:
                options["cancelled"] = lambda: token.cancelled
            result = mcp_servers.call_tool(server, name, params if isinstance(params, dict) else {}, advertised=True,
                                           **options)
            return json.dumps(scrub_secrets(result), ensure_ascii=False, default=str)
        except (mcp_servers.mcp_client.McpCancelled, mcp_servers.mcp_client.McpUncertain):
            raise RunCancelled() from None
        except Exception as err:
            return self._tool_failure(err, writes=True)

    def _store_panel(self, session_id: str, call: JsonObject, result: JsonObject) -> None:
        panel = self._store.add_panel(session_id, str(call.get("op_id") or uuid.uuid4().hex),
                                      str(call.get("id") or ""), result["panel"])
        result["panel"] = {"id": panel["id"], "type": panel["type"]}
        if panel["type"] == "table" or panel["revision"] > 1:
            result["panel"]["revision"] = panel["revision"]

    def _execute_once(self, call: JsonObject, token: _CancelEvent | None = None) -> str:
        if token is not None and token.cancelled:
            raise RunCancelled()
        name = str(call.get("name") or "")
        if name == subagent.TOOL_NAME:
            return self._run_subagent(call, token)
        if name == "ask_user":
            question = self._store.add_question(str(call["session_id"]), str(call["op_id"]), call["params"],
                                                call.get("approved_context"))
            while True:
                with self._store._lock:
                    current = dict(self._store._questions.get(question["id"]) or {"status": "cancelled"})
                if current["status"] == "cancelled":
                    raise RunCancelled()
                if current["status"] == "answered":
                    return json.dumps({key: current[key] for key in ("answers", "omitted", "assumptions", "resolved")
                                       if key == "answers" or current.get(key)}, ensure_ascii=False)
                if token and token.wait(0.1):
                    with self._store._lock:
                        if question["id"] in self._store._questions:
                            self._store._questions[question["id"]]["status"] = "cancelled"
                        atomic_write_json(self._store._questions_path, self._store._questions)
                    raise RunCancelled()
                if token is None:
                    time.sleep(0.1)
        if name == "artifact_print":
            from backend.core.agent.artifacts import print_artifact

            try:
                return json.dumps(print_artifact(self._store, str(call["session_id"]), call["params"], str(call["op_id"]),
                                                cancelled=(lambda: token.cancelled) if token else None), ensure_ascii=False)
            except Exception:
                record = self._store.get_dispatch(str(call["session_id"]), str(call["id"]))
                if record and record.get("job_id"):
                    raise RunCancelled() from None
                raise
        mcp_ref = mcp_servers.parse_agent_tool(name)
        if mcp_ref is not None:
            return self._execute_mcp(mcp_ref[0], name, call, token)
        session_id = call.get("session_id")
        if name in agent_tools.SPECS:
            try:
                if not session_id:
                    raise ValueError("Esta herramienta requiere una conversación")
                raw_params = call.get("params")
                tool_args: JsonObject = dict(raw_params) if isinstance(raw_params, dict) else {}
                result = agent_tools.run(name, tool_args, self._store, str(session_id), token,
                                         profile_id=call.get("profile_id"), memory_scope=call.get("memory_scope"),
                                         skill_ids=call.get("skill_ids"),
                                         profile_skills=call.get("profile_skills"),
                                         memory_message_id=call.get("approved_context", {}).get("memory_message_id"),
                                         reflection_context=call.get("approved_context", {}).get("reflection"))
                if isinstance(result.get("panel"), dict):
                    self._store_panel(str(session_id), call, result)
                return json.dumps(scrub_secrets(result), ensure_ascii=False, default=str).encode(
                    "utf-8", errors="backslashreplace").decode("utf-8")
            except RunCancelled:
                raise
            except Exception as err:
                return self._tool_failure(err, writes=name in agent_tools.EFFECT_TOOLS)
        fn = self._handler_getter(name)
        if fn is None:
            return self._tool_failure(ValueError(f"Método desconocido: {name}"))
        params = call.get("params")
        try:
            args = dict(params) if isinstance(params, dict) else {}
            grants = self._store.grants_for(str(session_id)) if session_id else {}
            drafts_root = self._store.drafts_dir(str(session_id)) if session_id else None
            if drafts_root is not None:
                args = drafts.bind_outputs(args, _write_keys(name), drafts_root)
            granted = {str(r["value"]) for r in read_resources(name, args, grants, drafts_root)}
            granted |= {str(args[k]) for k in _write_keys(name) if isinstance(args.get(k), str) and args[k]}

            def check_paths(value: object) -> None:
                if isinstance(value, dict):
                    for key, child in value.items():
                        if key in ("_file_grants", "_flow_file_grants") or key.startswith("_resolved_"):
                            raise ValueError("El agente no puede concederse permisos de archivos")
                        check_paths(child)
                elif isinstance(value, list):
                    for child in value:
                        check_paths(child)
                elif isinstance(value, str) and ntpath.isabs(value) and value not in granted:
                    raise ValueError("Usa los diálogos de Antares para autorizar archivos; la aprobación no autoriza rutas")

            check_paths(args)
            _validate_action_paths(name, args, grants, drafts_root)
            lane = lane_for(name)
            if lane == "sync":
                result = fn(args)
            else:
                scheduler = get_scheduler()
                future = scheduler.submit_heavy(fn, args) if lane == "heavy" else scheduler.submit_light(fn, args)
                if future is None:
                    raise ValueError("No se pudo programar la herramienta")
                try:
                    result = await_or_cancel(lambda: future.result(timeout=timeout_ms_for(name) / 1000), token)
                except RunCancelled:
                    future.cancel()
                    raise
                except FutureTimeoutError:
                    future.cancel()
                    error = ValueError("La herramienta excedió su tiempo; puede seguir ejecutándose, comprueba el resultado antes de repetirla")
                    return json.dumps(tool_failure.describe(error, writes=not replay_safe(name), uncertain=True), ensure_ascii=False)
            if session_id and isinstance(result, dict):
                from backend.core.agent.artifacts import backend_pdf

                result = backend_pdf(self._store, str(session_id), name, result, str(call.get("op_id") or uuid.uuid4().hex))
            return json.dumps(scrub_secrets(result), ensure_ascii=False, default=str)
        except RunCancelled:
            raise
        except Exception as err:
            return self._tool_failure(err, writes=not replay_safe(name))

_store_lock = threading.RLock()
_store_singleton: AgentStore | None = None
_runner_singleton: AgentRunner | None = None


def get_agent_store() -> AgentStore:
    global _store_singleton
    with _store_lock:
        if _store_singleton is None:
            _store_singleton = AgentStore()
        return _store_singleton


def get_agent_runner() -> AgentRunner:
    global _runner_singleton
    with _store_lock:
        if _runner_singleton is None:
            from backend.handlers import HANDLERS

            _runner_singleton = AgentRunner(get_agent_store(), HANDLERS.get)
        return _runner_singleton
