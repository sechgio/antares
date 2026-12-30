from __future__ import annotations

import json
import logging
import os
import threading
from datetime import date
from pathlib import Path

from backend.core.agent import agent as _agent
from backend.core.agent import agent_chat as _agent_chat
from backend.core.agent import (
    agent_tools,
    approval_guard,
    artifacts,
    canvas_edit,
    computer_files,
    computer_jobs,
    design_project,
    documents,
    draft_revisions,
    drafts,
    file_preview,
    leases,
    memory_embeddings,
    memory_index,
    resource_grants,
    skill_edits,
    skill_suggestions,
    skills,
    starter_skills,
)
from backend.core.agent import memory as _memory_store
from backend.core.agent import modules as _agent_modules
from backend.core.agent import subagent as _subagent
from backend.core.agent.cancel import RunCancelled, _CancelEvent
from backend.core.agent.undo import UndoJournal
from backend.core.computer_use import driver as _computer_driver
from backend.core.exceptions import NotFoundError, ValidationError
from backend.core.integrations import ai_providers as _ai_providers
from backend.core.integrations import mcp_servers as _mcp_servers
from backend.core.integrations.types import JsonObject
from backend.core.ipc_catalog import input_schema_for
from backend.handlers.common import validate_params, with_locale
from backend.ipc_protocol import send_notification

logger = logging.getLogger(__name__)


def _store() -> _agent.AgentStore:
    return _agent.get_agent_store()


def _memory() -> _memory_store.MemoryStore:
    return _memory_store.memory_for(_store())


def _record_outcome(session_id: str, name: str, status: str) -> None:
    try:
        _memory().record_outcome(session_id, name, status)
    except Exception:
        logger.warning("No se pudo registrar el resultado del efecto %s", name, exc_info=True)


_inflight: dict[str, _CancelEvent] = {}
_inflight_lock = threading.Lock()
_resource_locks: dict[str, threading.Lock] = {}
_native_leases: dict[str, list[threading.Lock]] = {}
_NATIVE_PREFIXES = ("autoimg_", "technical_reports_export_pdf", "informes_v2_export_pdf", "fichas_tecnicas_export_pdf",
                    "document_generate", "padron_", "volantes_", "espacios_", "canvas_fill_fields", "canvas_apply_layers",
                    "gdrive_", "gsheets_", "onedrive_", "gmail_", "outlook_", "github_",
                    "excel_", "web_", "cua_", "mail_draft", "mail_send", "slack_", "profile_onboarding_save",
                    "design_board_screenshot", "design_board_measure")
_APP_SCOPED_PREFIXES = ("cua_",)
_CLOUD_UPLOADS = frozenset({"gdrive_upload", "onedrive_upload"})
_META_METHODS = frozenset({"task_schedule"})
_LEASE_TOOLS = frozenset({"lease_issue", "http_request"})
_GUARD_AUTOAPPROVE_METHODS: frozenset[str] = frozenset()


def _native_tool(name: str) -> bool:
    return name in _LEASE_TOOLS or name.startswith(_NATIVE_PREFIXES)


def _always_gated_native(name: str) -> bool:
    return name in _LEASE_TOOLS or name in {"mail_send", "slack_post"}


def _resource_keys(params: JsonObject) -> list[str]:
    keys: set[str] = set()
    document = params.get("document")
    remote = [params.get(name) for name in ("file_id", "replace_file_id", "spreadsheet_id", "item_id", "replace_item_id")]
    for value in (params.get("id"), document.get("id") if isinstance(document, dict) else None, *remote):
        if isinstance(value, (str, int)) and str(value):
            keys.add(f"id:{value}")
    for name in ("output_path", "outputPath", "pdf_path", "path"):
        value = params.get(name)
        if isinstance(value, str) and value:
            keys.add(f"path:{value.casefold()}")
    return sorted(keys)


def _resource_lock_keys(params: JsonObject, resources: object) -> list[str]:
    keys = set(_resource_keys(params))
    if isinstance(resources, list):
        for resource in resources:
            path = resource.get("path") if isinstance(resource, dict) else None
            if isinstance(path, str) and path:
                keys.add(f"path:{path.casefold()}")
    return sorted(keys)


def _locks_for(keys: list[str]) -> list[threading.Lock]:
    with _inflight_lock:
        return [_resource_locks.setdefault(key, threading.Lock()) for key in keys]


def _context_keys(context: object) -> list[str]:
    if not isinstance(context, dict):
        return []
    for field, prefix in (("sheet_id", "sheet"), ("account_id", "account")):
        value = context.get(field)
        if isinstance(value, str) and value:
            return [f"{prefix}:{value}"]
    return []


def _try_locks(keys: list[str]) -> list[threading.Lock] | None:
    acquired: list[threading.Lock] = []
    for lock in _locks_for(keys):
        if not lock.acquire(blocking=False):
            _release(acquired)
            return None
        acquired.append(lock)
    return acquired


def _release(locks: list[threading.Lock]) -> None:
    for lock in reversed(locks):
        lock.release()


@with_locale
def _tools(params: JsonObject) -> JsonObject:
    revision = _mcp_servers.catalog_revision()
    if revision is not None and params.get("revision") == revision:
        return {"unchanged": True, "revision": revision, "credential_redaction": True}
    return {"tools": _tool_catalog(), "credential_redaction": True, **({"revision": revision} if revision else {})}


def _tool_catalog() -> list[JsonObject]:
    tools = []
    for spec in _agent_chat.tool_specs():
        name = str(spec.get("name") or "")
        replay_safe = _agent_chat.replay_safe(name)
        is_mcp = spec.get("mcp_server_id") or _mcp_servers.parse_agent_tool(name) is not None
        tools.append({**spec, "kind": "mcp" if is_mcp else "backend",
                      "replay_safe": replay_safe, "delegable": replay_safe})
    return tools


@with_locale
@validate_params("provider")
def _provider(params: JsonObject) -> JsonObject:
    provider = str(params["provider"])
    try:
        spec = _ai_providers.get_provider(provider)
    except ValueError as err:
        raise ValidationError(str(err)) from err
    chat_spec = spec.get("chat")
    if not isinstance(chat_spec, dict) or not chat_spec.get("style"):
        raise ValidationError(f"El proveedor {provider} no soporta chat")
    config = _ai_providers.get_config(provider) or {}
    auth = spec.get("auth") or {}
    api_key = config.get("api_key")
    if auth.get("type") == "api_key" and not (isinstance(api_key, str) and api_key):
        raise ValidationError("Configura la clave del proveedor en Proveedores IA")
    base = config.get("base_url") or spec.get("base_url")
    style = str(chat_spec.get("style") or "")
    endpoint = ""
    if isinstance(base, str) and base:
        endpoint = _ai_providers.endpoint_url(base, str(chat_spec.get("path") or ""))
    suffix = {"anthropic_messages": "/v1/messages", "openai_responses": "/responses"}.get(style, "/chat/completions")
    wire_base = endpoint[: -len(suffix)] if endpoint.endswith(suffix) else endpoint
    return {
        "provider": provider,
        "style": chat_spec.get("style"),
        "base_url": wire_base,
        "api_key": api_key if isinstance(api_key, str) and api_key else None,
        "auth_type": str(auth.get("type") or "none"),
        "extra_headers": {
            str(k): str(v) for k, v in (auth.get("extra_headers") or {}).items()
        },
        "default_model": config.get("model") or chat_spec.get("default_model", ""),
        "custom": bool(spec.get("custom")),
        "capabilities": spec.get("capabilities") or {},
    }


@with_locale
@validate_params("profile_id", "day")
def _profile_usage(params: JsonObject) -> JsonObject:
    store = _store()
    profile_id, day = str(params["profile_id"]), str(params["day"])
    result: JsonObject = {"tokens": store.profile_usage(profile_id, day)}
    if params.get("include_usd") is True:
        result["used_usd"] = store.usage.usd_for_day(profile_id, day)
    return result


def _record_profile_usage(params: JsonObject) -> JsonObject:
    _store().usage.record(
        day=date.today().isoformat(), profile_id=params["profile_id"], routine_id=params["routine_id"],
        private=params["private"], provider=params["provider"], model=params["model"], usage=params["usage"],
    )
    return {}


def _usage_list(_params: JsonObject) -> JsonObject:
    return {"rows": _store().usage.recent(date.today())}


def _skill_resources(library: Path, params: JsonObject, resources: list[JsonObject], artifact_context: JsonObject) -> None:
    if "expected_revision_id" in params:
        target, _, _, diff = skill_edits.prepare(library, params)
        resources.append(resource_grants.revision(str(target)))
        artifact_context["write_diff"] = diff
    else:
        target = skills.create_target(params.get("name"), library)
        resources.append({"path": str(target), "exists": False})


def _intent(session_id: str, method: str, params: JsonObject, context: JsonObject | None = None) -> JsonObject:
    try:
        artifact_context: JsonObject = {}
        store = _store()
        resources = _agent.read_resources(method, params, store.grants_for(session_id), store.drafts_dir(session_id))
        resources = [{**record, **resource_grants.revision(str(record["path"]))} for record in resources]
        if method == "skill_create":
            _skill_resources(store.base_dir / "skills", params, resources, artifact_context)
        if method == "drafts_save":
            root = store.drafts_dir(session_id)
            source = drafts.inside(root, str(root / str(params.get("name") or "")))
            if source is None:
                raise ValueError("El borrador no está autorizado")
            resources.append(resource_grants.revision(str(source)))
            folder_path = str(params.get("destination_folder") or "")
            if Path(folder_path).exists():
                folder = resource_grants.folder_record(folder_path, None)
                resources.append({k: folder[k] for k in ("path", "dev", "ino")})
                target = Path(str(folder["path"])) / drafts.safe_name(params.get("filename") or source.name)
                resources.append(resource_grants.revision(str(target)) if target.exists() else {"path": str(target), "exists": False})
            else:
                resources.append({"path": folder_path, "exists": False})
        if method == "artifact_print":
            artifact, file, path = artifacts.verified_file(store, session_id, params)
            if (artifact.get("reviewed") or {}).get(str(params.get("file_index", 0))) != file["sha256"]:
                raise ValueError("Revisa el PDF en el chat antes de imprimirlo")
            resources.append(resource_grants.revision(str(path)))
            artifact_context = {"filename": file["name"], "sha256": file["sha256"]}
        if method in computer_files.WRITE_TOOLS:
            resources.extend(computer_files.resources(params, store.grants_for(session_id), store.workspace_dir(session_id)))
            if method == "fs_write":
                preview = computer_files.write_diff_preview(params, store.grants_for(session_id), store.workspace_dir(session_id))
                if preview is not None:
                    artifact_context["write_diff"] = preview
        if method in {"shell_run", "shell_job_start"}:
            workspace = store.workspace_dir(session_id)
            cwd = computer_files.resolve(params.get("cwd") or str(workspace), store.grants_for(session_id), workspace)
            folder = resource_grants.folder_record(str(cwd), None)
            artifact_context["shell"] = {"workspace": str(workspace), "cwd": str(cwd),
                                         "dev": folder["dev"], "ino": folder["ino"]}
            params = {**params, "cwd": str(cwd)}
        if method in _CLOUD_UPLOADS:
            root = store.drafts_dir(session_id)
            source = drafts.inside(root, str(root / str(params.get("draft") or "")))
            if source is None or not source.is_file():
                raise ValueError("El borrador que se quiere subir no existe en esta conversación")
            resources.append(resource_grants.revision(str(source)))
        tool = agent_tools.SPECS.get(method) or {"inputSchema": input_schema_for(method)}
        current_context = dict(context or {})
        current_context.update(artifact_context)
        params, lease_context = leases.approval_intent(method, params)
        current_context.update(lease_context)
        mcp = _mcp_servers.parse_agent_tool(method)
        if mcp is not None:
            current_context = _mcp_servers.approval_context(mcp[0], method)
    except ValueError as err:
        raise ValidationError(str(err)) from err
    return {"params": json.loads(json.dumps(params)), "resources": resources,
            "tool_version": _agent.fingerprint("tool-policy-v1", tool), "context": current_context}


def _intent_fingerprint(session_id: str, method: str, params: JsonObject, context: JsonObject | None = None) -> str:
    return _agent.fingerprint(method, _intent(session_id, method, params, context))


@with_locale
@validate_params("session_id", "paths")
def _grants_add(params: JsonObject) -> JsonObject:
    session_id = str(params["session_id"])
    paths = params["paths"]
    folders = params.get("folders") or []
    if not isinstance(paths, list) or not isinstance(folders, list):
        raise ValidationError("paths y folders deben ser listas")
    request_id = params.get("request_id")
    granted: list[str] = []
    rejected: list[JsonObject] = []
    records: list[JsonObject] = []
    items = [(raw, False) for raw in paths] + [(raw, True) for raw in folders]
    for raw, is_folder in items[: resource_grants.MAX_GRANTS_PER_MESSAGE]:
        try:
            make = resource_grants.folder_record if is_folder else resource_grants.grant_record
            record = make(str(raw), str(request_id) if request_id else None)
        except ValueError as err:
            rejected.append({"path": str(raw), "reason": str(err)})
            continue
        records.append(record)
        granted.append(str(record["path"]))
    if records:
        _store().add_grants(session_id, records)
    result: JsonObject = {"granted": granted, "rejected": rejected}
    folders_granted = [str(record["path"]) for record in records if record.get("mode") == "folder"]
    if folders_granted:
        result["workspace"] = _store().set_workspace(session_id, folders_granted[-1])
    return result


@with_locale
@validate_params("session_id")
def _workspace_set(params: JsonObject) -> JsonObject:
    path = params.get("path")
    try:
        return {"workspace": _store().set_workspace(str(params["session_id"]), path if isinstance(path, str) and path else None)}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "path")
def _path_status(params: JsonObject) -> JsonObject:
    store = _store()
    session_id = str(params["session_id"])
    try:
        return computer_files.stat_path(params["path"], store.grants_for(session_id), store.workspace_dir(session_id))
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id")
def _file_preview(params: JsonObject) -> JsonObject:
    store = _store()
    session_id = str(params["session_id"])
    try:
        if params.get("selected_file"):
            target = Path(str(resource_grants.grant_record(params["selected_file"], None)["path"]))
        else:
            target = _resource_target(store, session_id, params.get("resource"))
        return file_preview.render_file(target, params)
    except (ValueError, OSError) as err:
        raise ValidationError(str(err)) from err


def _resource_target(store, session_id: str, value: object) -> Path:
    draft = drafts.inside(store.drafts_dir(session_id), value) if isinstance(value, str) else None
    return computer_files.resolve(value, store.grants_for(session_id),
                                  store.drafts_dir(session_id) if draft else store.workspace_dir(session_id))


_FILE_INFO_LIMIT = 20


@with_locale
@validate_params("session_id", "resources")
def _file_info(params: JsonObject) -> JsonObject:
    store = _store()
    session_id = str(params["session_id"])
    resources = params["resources"]
    if not isinstance(resources, list) or len(resources) > _FILE_INFO_LIMIT or not all(isinstance(v, str) and v for v in resources):
        raise ValidationError(f"Indica hasta {_FILE_INFO_LIMIT} rutas de archivo")
    registered = {Path(file["path"]): (item["id"], file.get("sha256", "")) for item in store.artifacts_for(session_id)
                  for file in item.get("files", []) if file.get("path")}
    files: list[JsonObject] = []
    for value in resources:
        try:
            target = _resource_target(store, session_id, value)
            stat = target.stat()
            if not target.is_file():
                raise ValueError(value)
        except (ValueError, OSError):
            files.append({"resource": value, "exists": False})
            continue
        files.append({"resource": value, "exists": True, "name": target.name, "size": stat.st_size,
                      "mtime_ms": stat.st_mtime_ns // 1_000_000,
                      **draft_revisions.metadata(store, session_id, target, registered)})
    return {"files": files}


@with_locale
@validate_params("session_id", "resource")
def _file_resolve(params: JsonObject) -> JsonObject:
    store = _store()
    try:
        target = _resource_target(store, str(params["session_id"]), params["resource"])
        if not target.is_file():
            raise ValueError(params["resource"])
    except (ValueError, OSError) as err:
        raise ValidationError("El archivo ya no existe o no está autorizado") from err
    return {"path": str(target), "name": target.name}


@with_locale
@validate_params("session_id", "job_id")
def _shell_job_status(params: JsonObject) -> JsonObject:
    store = _store()
    session_id = str(params["session_id"])
    try:
        return computer_jobs.status({"job_id": params["job_id"]}, store.drafts_dir(session_id), session_id)
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "job_id")
def _shell_job_cancel(params: JsonObject) -> JsonObject:
    store = _store()
    session_id = str(params["session_id"])
    try:
        return computer_jobs.cancel({"job_id": params["job_id"]}, store.drafts_dir(session_id), session_id)
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id")
def _shell_jobs_cancel_session(params: JsonObject) -> JsonObject:
    return {"cancelled": computer_jobs.cancel_session(str(params["session_id"]))}


@with_locale
@validate_params("text")
def _mentions(params: JsonObject) -> JsonObject:
    result = _agent_modules.resolve_mentions(str(params["text"]))
    result["labels"] = {module: _agent_modules.label_for(module) for module in result["modules"]}
    servers = _mcp_servers.mentioned_servers(result["unknown"]) if result["unknown"] else []
    mentioned = {server["mention"] for server in servers}
    result["unknown"] = [token for token in result["unknown"] if token not in mentioned]
    result["mcp_tools"] = [name for server in servers for name in server["tools"]]
    context = []
    if result["modules"]:
        native = params.get("native_tools")
        names = [str(spec["name"]) for spec in _agent_chat.local_tool_specs()]
        names += [str(n) for n in native if isinstance(n, str)] if isinstance(native, list) else []
        context.append(_agent_modules.mention_context(result["modules"], names))
    if servers:
        context.append("El usuario mencionó estos servidores MCP; sus herramientas piden aprobación antes de cada llamada:\n"
                       + "\n".join(f"- {server['name']}: " + (f"no disponible, {server['error']}" if server["error"]
                                   else f"herramientas {', '.join(server['tools']) or '(ninguna habilitada)'}")
                                   for server in servers))
    if context:
        result["context"] = "\n\n".join(context)
    return result


@with_locale
@validate_params("session_id")
def _grants_revoke(params: JsonObject) -> JsonObject:
    if "temporary_key" in params:
        return {"revoked": _store().revoke_temporary(str(params["session_id"]), str(params["temporary_key"]))}
    return _revoke_resource_grants(str(params["session_id"]), params.get("path"))


def _revoke_resource_grants(session_id: str, path: object) -> JsonObject:
    if isinstance(path, str) and path:
        return {"revoked": _store().revoke_grant(session_id, path)}
    return {"revoked": _store().revoke_grants(session_id)}


@with_locale
@validate_params("session_id", "path")
def _grants_check(params: JsonObject) -> JsonObject:
    try:
        info = resource_grants.check(str(params["path"]), _store().grants_for(str(params["session_id"])))
    except ValueError as err:
        raise ValidationError(str(err)) from err
    return {"granted": True, **info}


@with_locale
@validate_params("session_id", "action")
def _field_report(params: JsonObject) -> JsonObject:
    from backend.core.agent import field_reports

    session_id = str(params["session_id"])
    store = _store()
    grants = store.grants_for(session_id)
    action = params["action"]
    try:
        folder = resource_grants.check_folder(str(store.workspace_dir(session_id)), grants)
        record = grants[resource_grants.grant_key({"path": folder})]
        binding = f"{record['dev']}:{record['ino']}"
        if action != "prepare" and (params.get("folder"), params.get("binding")) != (folder, binding):
            raise ValueError("La carpeta autorizada cambió. Vuelve a ensayar la rutina.")
        if action == "check":
            return {"folder": folder, "binding": binding}
        candidate = Path(str(params.get("path") or ""))
        if candidate.suffix.lower() != ".pdf" or candidate.parent != Path(folder):
            raise ValueError("Elige un PDF dentro de la carpeta autorizada, sin subcarpetas.")
        file_path = str(resource_grants.check(str(candidate), grants)["path"])
        if action == "prepare":
            return {"folder": folder, "binding": binding, "path": file_path}
        fields, page = params.get("fields"), params.get("page")
        if action != "review" or not isinstance(page, int) or page < 1 or not isinstance(fields, list) or not all(
            isinstance(field, str) for field in fields
        ) or not fields:
            raise ValueError("El procedimiento de revisión no está disponible.")
        return field_reports.review(Path(file_path), page, fields)
    except (OSError, ValueError) as err:
        raise ValidationError(str(err)) from err


def _approval_error(approval: JsonObject | None) -> ValidationError:
    if approval is not None and approval.get("status") == "expired":
        return ValidationError("La aprobación expiró; vuelve a pedírselo al agente")
    return ValidationError("Aprobación inexistente o ya decidida")


@with_locale
@validate_params("session_id", "call_id", "method")
def _approval_ensure(params: JsonObject) -> JsonObject:
    session_id = str(params["session_id"])
    call_id = str(params["call_id"])
    method = str(params["method"])
    call_params = params.get("params") or {}
    if _native_tool(method) and not (params.get("context") or {}).get("tool_version"):
        raise ValidationError("La herramienta nativa necesita su contexto actual antes de pedir aprobación")
    store = _store()
    snapshot = _intent(session_id, method, call_params, params.get("context"))
    intent = _agent.fingerprint(method, snapshot)
    batch = []
    if method in {"fs_write", "fs_edit"} and not params.get("manual_only"):
        parent = Path(snapshot["resources"][0]["path"]).parent
        for item in (params.get("batch") or [])[:49]:
            try:
                other = _intent(session_id, method, item["arguments"])
            except ValidationError:
                break
            if Path(other["resources"][0]["path"]).parent != parent:
                break
            batch.append({"call_id": item["id"], "params": other["params"], "resources": other["resources"],
                          "fingerprint": _agent.fingerprint(method, other)})
    try:
        approval = store.ensure_approval(
            session_id, {"id": call_id, "name": method, "params": snapshot["params"], "fingerprint": intent,
                         "channel": str(params.get("channel") or "")[:24] or None,
                         "manual_only": params.get("manual_only") is True, "batch": batch,
                         "rule_label": params.get("rule_label"), "temporary_eligible": params.get("temporary_eligible"),
                         "context": snapshot["context"], "resources": snapshot["resources"]},
            replaces=str(params["replaces"]) if method == "mail_send" and params.get("replaces") else None,
        )
    except ValueError as err:
        raise ValidationError(str(err)) from err
    if approval.get("method") != method or approval.get("fingerprint") != intent:
        raise ValidationError("Esta llamada ya tiene una aprobación con otros parámetros o archivos")
    if method.startswith(_APP_SCOPED_PREFIXES) and approval.get("status") == "pending":
        approval = _apply_app_grant(store, session_id, params, approval)
    if approval.get("status") == "pending":
        approval = _guard_decision(store, approval, method, snapshot["params"]) or approval
    active = any(g["scope"] == _agent.temporary_scope(approval) and g["method"] == method
                 for g in store.temporary_grants(session_id))
    return {"approval": approval, "temporary_active": active, **leases.approval_metadata(method, snapshot)}


def _apply_app_grant(
    store: _agent.AgentStore, session_id: str, params: JsonObject, approval: JsonObject,
) -> JsonObject:
    unattended_apps = params.get("unattended_apps")
    app = str(((approval.get("context") or {}).get("computer") or {}).get("app") or "")
    manual = params.get("manual_only") or approval.get("manual_only")
    if isinstance(unattended_apps, list) and unattended_apps:
        allowed = {os.path.normcase(_computer_driver.normalize_app(str(raw))) for raw in unattended_apps}
        if not app or os.path.normcase(_computer_driver.normalize_app(app)) not in allowed:
            raise ValidationError("Esta aplicación no está en la lista blanca del encargo programado")
        if manual:
            return approval
    elif manual or not store.consume_computer_app_grant(session_id, f"app:{os.path.normcase(app)}"):
        return approval
    return store.decide_approval(str(approval["id"]), True, "rule") or approval


def _guard_verdict(method: str, params: JsonObject) -> JsonObject | None:
    command = approval_guard.command_of(method, params)
    if command is None:
        return None
    verdict = approval_guard.classify(command)
    if verdict["decision"] != "approve":
        verdict["reason"] = f"Requiere revisión: {verdict['reason']}"
    return verdict


def _guard_decision(
    store: _agent.AgentStore, approval: JsonObject, method: str, params: JsonObject
) -> JsonObject | None:
    """Anota el riesgo del comando y auto-aprueba solo si la política lo permite.

    La clasificación se anota SIEMPRE, para dejar rastro observable. La
    auto-aprobación respeta la garantía existente de que los comandos de shell no
    se conceden solos: solo se auto-aprueba un método declarado apto.
    """
    verdict = _guard_verdict(method, params)
    if verdict is None:
        return None
    approval_id = str(approval["id"])
    store.note_approval_risk(approval_id, str(verdict["risk"]), str(verdict["reason"]))
    if verdict["decision"] != "approve" or method not in _GUARD_AUTOAPPROVE_METHODS:
        return store.get_approval(approval_id)
    return store.decide_approval(approval_id, True, "smart")


@with_locale
@validate_params("approval_id")
def _approval_status(params: JsonObject) -> JsonObject:
    return {"approval": _store().get_approval(str(params["approval_id"]))}


def _grant_approved_app(params: JsonObject, approval: JsonObject) -> None:
    if (params.get("grant_app") is True or params.get("remember") is True) and approval.get("status") == "approved" \
            and str(approval.get("method") or "").startswith(_APP_SCOPED_PREFIXES):
        app = str(((approval.get("context") or {}).get("computer") or {}).get("app") or "")
        if app:
            _store().add_grants(str(approval["session_id"]), [
                {"kind": "computer_app", "app": app, "key": f"app:{os.path.normcase(app)}"},
            ])


@with_locale
@validate_params("approval_id", "approve")
def _approval_decide(params: JsonObject) -> JsonObject:
    approval_id = str(params["approval_id"])
    source = str(params.get("source") or "manual")[:16]
    revision = None
    if params.get("revision"):
        current = _store().get_approval(approval_id)
        if not current or current["method"] not in {"mail_send", "slack_post"}:
            raise ValidationError("Solo puedes editar un mensaje pendiente")
        changed = params["revision"]
        revision = _intent(current["session_id"], current["method"], changed["params"], changed["context"])
    approval = _store().decide_approval(approval_id, bool(params["approve"]), source,
                                        reason=str(params.get("reason") or "").strip()[:1000],
                                        temporary=params.get("temporary") is True, selected=params.get("selected"),
                                        revision=revision)
    if approval is None:
        raise _approval_error(_store().get_approval(approval_id))
    _grant_approved_app(params, approval)
    return {"approval": approval}


@with_locale
@validate_params("session_id")
def _approvals_pending(params: JsonObject) -> JsonObject:
    approvals = _store().pending_approvals(str(params["session_id"]))
    for approval in approvals:
        command_params = approval.get("params")
        if approval.get("risk") == "low" and isinstance(command_params, dict):
            verdict = _guard_verdict(str(approval.get("method")), command_params)
            if verdict is not None and verdict["decision"] != "approve":
                approval.update(risk=verdict["risk"], risk_reason=verdict["reason"])
    return {"approvals": approvals, "temporary_grants": _store().temporary_grants(str(params["session_id"]))}


@with_locale
@validate_params("session_id")
def _approvals_deny_session(params: JsonObject) -> JsonObject:
    return {"denied": _store().deny_pending_approvals(str(params["session_id"]))}


def _dispatch_profile(context: object) -> JsonObject | None:
    candidate = context.get("subagent") if isinstance(context, dict) else None
    if not isinstance(candidate, dict) or not str(candidate.get("name") or "").strip():
        return None
    return candidate


def _dispatch_error(message: str) -> JsonObject:
    return {"result": json.dumps({"error": message}, ensure_ascii=False)}


def _execution_status(name: str, result: str) -> str:
    if not _agent.result_failed(result):
        return "submitted" if name == "artifact_print" else "succeeded"
    if json.loads(result).get("uncertain") is True:
        return "uncertain"
    return "failed"


@with_locale
@validate_params("session_id", "call_id", "name")
def _dispatch(params: JsonObject) -> JsonObject:
    session_id = str(params["session_id"])
    call_id = str(params["call_id"])
    name = str(params["name"])
    call_params = params.get("params")
    if not isinstance(call_params, dict):
        call_params = {}

    native = params.get("native") is True
    meta = params.get("meta") is True
    if meta:
        if name not in _META_METHODS:
            return _dispatch_error(f"Herramienta no disponible para el agente: {name}")
        gated = params.get("gated") is not False
    elif native:
        if not _native_tool(name):
            return _dispatch_error(f"Herramienta no disponible para el agente: {name}")
        gated = _always_gated_native(name) or params.get("gated") is not False
        if gated and not (params.get("context") or {}).get("tool_version"):
            return _dispatch_error("La herramienta nativa necesita revalidar la cuenta y sus permisos")
    else:
        is_mcp = _mcp_servers.parse_agent_tool(name) is not None
        gated = is_mcp or name in _agent_chat.gated_methods()
        if not gated and name not in _agent_chat.readonly_methods() and name != _subagent.TOOL_NAME:
            return _dispatch_error(f"Herramienta no disponible para el agente: {name}")
    subagent_profile: JsonObject | None = None
    if name == _subagent.TOOL_NAME:
        subagent_profile = _dispatch_profile(params.get("context"))
        if subagent_profile is None:
            return _dispatch_error("El agente indicado no está disponible para delegar")
    approval_id = params.get("approval_id")
    if gated and not isinstance(approval_id, str):
        return _dispatch_error("La herramienta requiere una aprobación aprobada para esta llamada")

    channel = str(params.get("channel") or "")[:24] or None
    store = _store()
    leased: list[threading.Lock] = []
    if native and gated and store.get_dispatch(session_id, call_id) is None:
        held = _try_locks(_resource_keys(call_params) + _context_keys(params.get("context")))
        if held is None:
            return {"result": None, "busy": True}
        leased = held
    try:
        intent = _intent(session_id, name, call_params, params.get("context"))
        outcome, record = store.dispatch_claim(
            session_id, call_id, name, intent, str(approval_id) if gated else None, channel=channel,
        )
    except ValidationError as err:
        _release(leased)
        return _dispatch_error(str(err))
    except Exception:
        _release(leased)
        raise
    if outcome == "new" and native:
        with _inflight_lock:
            _native_leases[str(record["op_id"])] = leased
    else:
        _release(leased)
    if outcome == "rejected":
        response = _dispatch_error(str(record["error"]))
        if record.get("changed") and name in {"fs_write", "fs_edit"}:
            response["approval_changed"] = True
        return response
    if outcome == "conflict":
        return {**_dispatch_error("El identificador de la llamada ya se usó con otra intención en esta conversación"),
                "dispatch": record}
    if outcome == "existing":
        return {"result": (record.get("summary") or record.get("result")) if record.get("status") != "running" else None,
                "dispatch": record}

    op_id = str(record["op_id"])
    if meta:
        return {"result": None, "dispatch": record, "execute": "meta"}
    if native:
        return {"result": None, "dispatch": record, "execute": "native"}
    token = _CancelEvent()
    with _inflight_lock:
        _inflight[op_id] = token
    locks = _locks_for(_resource_lock_keys(call_params, intent.get("resources"))) if gated else []
    call_params = intent["params"]

    def _run() -> None:
        acquired: list[threading.Lock] = []
        try:
            for lock in locks:
                lock.acquire()
                acquired.append(lock)
            if _intent_fingerprint(session_id, name, call_params, params.get("context")) != _agent.fingerprint(name, intent):
                raise ValidationError("Los parámetros o recursos cambiaron después de reservar la operación")
            resources = intent.get("resources")
            try:
                store.undo_prepare(session_id, call_id, op_id, name, resources if isinstance(resources, list) else [])
            except Exception:
                logger.warning("No se pudo preparar el Undo de %s", name, exc_info=True)
            try:
                result = _agent.get_agent_runner()._execute(
                    {"id": call_id, "name": name, "params": call_params, "session_id": session_id, "op_id": op_id,
                     "approved_context": intent["context"], "profile_id": intent["context"].get("profile_id"),
                     "skill_ids": intent["context"].get("skill_ids"),
                     "profile_skills": intent["context"].get("profile_skills"),
                     **({"subagent": subagent_profile} if subagent_profile else {})},
                    token,
                )
                status = _execution_status(name, result)
                if status == "succeeded":
                    try:
                        payload = json.loads(result)
                    except (json.JSONDecodeError, TypeError):
                        payload = None
                    artifact = payload.get("artifact") if isinstance(payload, dict) else None
                    artifact_id = artifact.get("id") if isinstance(artifact, dict) else None
                    if isinstance(artifact_id, str) and artifact_id:
                        store.dispatch_note(session_id, op_id, {"artifact_id": artifact_id})
            finally:
                try:
                    store.undo_finish(session_id, call_id, op_id)
                except Exception:
                    logger.warning("No se pudo cerrar el Undo de %s", name, exc_info=True)
        except RunCancelled:
            result = _agent._INTERRUPTED_RESULT
            status = "uncertain"
        except Exception as err:
            result = json.dumps({"error": str(err)[:500]}, ensure_ascii=False)
            status = "failed"
        finally:
            for lock in reversed(acquired):
                lock.release()
        store.dispatch_finish(session_id, call_id, op_id, status, leases.redact(str(result)))
        token.finish_step()
        _record_outcome(session_id, name, status)
        with _inflight_lock:
            _inflight.pop(op_id, None)
        send_notification("agent.dispatch_finished", {"session_id": session_id, "call_id": call_id})

    threading.Thread(target=_run, name=f"agent-dispatch-{op_id}", daemon=True).start()
    return {"result": None, "dispatch": record}


@with_locale
@validate_params("session_id", "call_id")
def _dispatch_result(params: JsonObject) -> JsonObject:
    session_id, call_id = str(params["session_id"]), str(params["call_id"])
    record = _store().get_dispatch(session_id, call_id)
    if record is None:
        raise NotFoundError(f"Dispatch no encontrado: {call_id}")
    result = (record.get("summary") or record.get("result")) if record.get("status") != "running" else None
    response: JsonObject = {"dispatch": {k: v for k, v in record.items() if k != "result"}, "result": result}
    with _inflight_lock:
        token = _inflight.get(str(record.get("op_id")))
    if result is None and token is not None and token.progress:
        response["output"] = leases.redact(token.progress)
    return response


def _undo_summary(record: JsonObject, check: bool = False) -> JsonObject | None:
    raw = record.get("undo")
    if not isinstance(raw, dict):
        return None
    return _undo_availability(raw, check)


def _undo_availability(raw: JsonObject, check: bool) -> JsonObject:
    if check and raw.get("available") and not raw.get("undone_at"):
        reason = UndoJournal.unavailable_reason(raw)
        if reason:
            return {"available": False, "reason": reason}
    return {key: raw[key] for key in ("available", "kind", "reason", "undone_at") if key in raw}


def _recovered(record: JsonObject) -> bool:
    raw = record.get("result") or record.get("summary")
    if not isinstance(raw, str):
        return False
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return False
    return isinstance(data, dict) and data.get("recovered") is True


def _effect_receipt(record: JsonObject, check: bool) -> JsonObject:
    source = record.get("approval_source")
    return {
        "call_id": record.get("call_id"),
        "method": record.get("method"),
        "channel": record.get("channel"),
        "approval_source": None if source == "none" else source,
        "status": record.get("status"),
        "recovered": _recovered(record),
        "undo": _undo_summary(record, check),
    }


@with_locale
@validate_params("session_id")
def _effects(params: JsonObject) -> JsonObject:
    check = set(params.get("check_undo") or [])
    records = _store().dispatches_for(str(params["session_id"]))
    return {"dispatches": [_effect_receipt(record, record.get("call_id") in check) for record in records]}


@with_locale
@validate_params("session_id", "call_id")
def _effect_undo(params: JsonObject) -> JsonObject:
    session_id, call_id = str(params["session_id"]), str(params["call_id"])
    record = _store().get_dispatch(session_id, call_id)
    if record is None:
        raise NotFoundError(f"Acción no encontrada: {call_id}")
    raw_undo = record.get("undo")
    undo = raw_undo if isinstance(raw_undo, dict) else {}
    locks = _locks_for(_resource_lock_keys({}, [undo] if undo.get("path") else []))
    acquired: list[threading.Lock] = []
    try:
        for lock in locks:
            lock.acquire()
            acquired.append(lock)
        return _store().undo_effect(session_id, call_id)
    except ValueError as err:
        raise ValidationError(str(err)) from err
    except OSError as err:
        raise ValidationError(f"No se pudo deshacer la acción: {err}") from err
    finally:
        _release(acquired)


@with_locale
@validate_params("session_id", "call_id", "op_id", "result")
def _dispatch_finish(params: JsonObject) -> JsonObject:
    try:
        return _finish_native(params)
    finally:
        with _inflight_lock:
            leased = _native_leases.pop(str(params["op_id"]), [])
        _release(leased)


def _finish_native(params: JsonObject) -> JsonObject:
    session_id, call_id = str(params["session_id"]), str(params["call_id"])
    result = leases.redact(str(params["result"]))
    store = _store()
    record = store.get_dispatch(session_id, call_id)
    if record is None or record.get("op_id") != params["op_id"]:
        raise NotFoundError(f"Dispatch no encontrado: {call_id}")
    if record.get("status") in {"running", "uncertain"}:
        try:
            payload = json.loads(result)
            if isinstance(payload, dict) and not _agent.result_failed(result):
                artifact = documents.native_artifact(payload, store.drafts_dir(session_id), str(params["op_id"]))
                if artifact is not None:
                    added = store.add_artifact(session_id, artifact)
                    payload["artifact"] = added
                    store.dispatch_note(session_id, str(params["op_id"]), {"artifact_id": added["id"]})
                    result = json.dumps(payload, ensure_ascii=False)
        except (ValueError, OSError) as err:
            result = json.dumps({"error": str(err)}, ensure_ascii=False)
    status = "failed" if _agent.result_failed(result) else "succeeded"
    if params.get("uncertain") is True:
        status = "uncertain"
    _store().dispatch_finish(session_id, call_id, str(params["op_id"]), status, result)
    if record.get("status") in {"running", "uncertain"}:
        _record_outcome(session_id, str(record.get("method") or ""), status)
    record = _store().get_dispatch(session_id, call_id)
    if record is None or record.get("op_id") != params["op_id"]:
        raise NotFoundError(f"Dispatch no encontrado: {call_id}")
    return {"result": (record.get("summary") or record.get("result")) if record.get("status") != "running" else None}


@with_locale
@validate_params("session_id", "params")
def _document_plan(params: JsonObject) -> JsonObject:
    session_id = str(params["session_id"])
    store = _store()
    plan = documents.render_plan(params["params"], store.grants_for(session_id), store.drafts_dir(session_id))
    if plan.get("artifact"):
        plan["result"]["artifact"] = store.add_artifact(session_id, plan.pop("artifact"))
    return plan


@with_locale
@validate_params("session_id", "name")
def _design_board(params: JsonObject) -> JsonObject:
    try:
        return design_project.board_document(
            str(params["session_id"]), str(params["name"]), params.get("review") is True
        )
    except ValueError as err:
        raise ValidationError(str(err)) from err


def _workspace_path(session_id: str) -> str | None:
    store = _store()
    workspace = store.workspace_dir(session_id)
    return None if workspace == store.drafts_dir(session_id) else str(workspace)


@with_locale
@validate_params("session_id")
def _artifacts(params: JsonObject) -> JsonObject:
    session_id = str(params["session_id"])
    if params.get("include_outputs") is True:
        from backend.core.agent.deliverables import inventory

        return {"deliverables": inventory(_store(), session_id)}
    return _session_artifacts(session_id)


def _session_artifacts(session_id: str) -> JsonObject:
    files = [{"path": str(record["path"]), "folder": record.get("mode") == "folder"}
             for record in _store().grants_for(session_id).values() if record.get("kind") != "computer_app"]
    return {"artifacts": _store().artifacts_for(session_id),
            "questions": _store().questions_for(session_id),
            "panels": _store().panels_for(session_id),
            "context": {"files": sorted(files, key=lambda f: f["path"]), "accounts": _store().accounts_for(session_id),
                        **({"temporary_grants": grants} if (grants := _store().temporary_grants(session_id)) else {}),
                        "workspace": _workspace_path(session_id),
                        "design_project": design_project.project_title(session_id)}}


@with_locale
@validate_params("session_id", "path")
def _grant_remove(params: JsonObject) -> JsonObject:
    return {"removed": _store().revoke_grant(str(params["session_id"]), str(params["path"]))}


def _memory_revision(params: JsonObject) -> JsonObject:
    return {"revision": _memory().current_revision()}


def _memory_templates(memory: _memory_store.MemoryStore, params: JsonObject) -> set[str] | None:
    if not params.get("incognito") and params.get("memory_scope") != "none" and memory.uses_templates():
        try:
            return {str(t["template_id"]) for t in documents.catalog()["templates"]}
        except Exception:
            logger.warning("No se pudo leer el catálogo de plantillas; la suspensión por plantilla queda desactivada", exc_info=True)
    return None


def _memory_access(params: JsonObject) -> tuple[str | None, str | None]:
    profile_id = params.get("profile_id")
    if profile_id is not None and (not isinstance(profile_id, str) or not profile_id or len(profile_id) > 120):
        raise ValidationError("El perfil de memoria no es válido")
    memory_scope = params.get("memory_scope")
    if memory_scope is not None and memory_scope not in ("shared-read", "own", "none"):
        raise ValidationError("El alcance de memoria no es válido")
    return profile_id, memory_scope


def _session_memory_options(params: JsonObject) -> tuple[bool | None, bool, str | None]:
    incognito = params.get("incognito")
    if incognito is not None and not isinstance(incognito, bool):
        raise ValidationError("El modo incógnito debe ser verdadero o falso")
    private_memory = params.get("private_memory", True)
    if not isinstance(private_memory, bool):
        raise ValidationError("private_memory debe ser verdadero o falso")
    session_mode = params.get("session_mode")
    if session_mode not in (None, "own", "read-only", "none"):
        raise ValidationError("El alcance de memoria de la conversación no es válido")
    return incognito, private_memory, session_mode


@with_locale
@validate_params("session_id", "text")
def _memory_context(params: JsonObject) -> JsonObject:
    raw = params.get("tools")
    tools = raw if isinstance(raw, list) else []
    versions = {str(t["name"]): str(t.get("version") or "") for t in tools if isinstance(t, dict) and t.get("name")}
    memory = _memory()
    raw_accounts = params.get("accounts")
    accounts = {str(k): str(v) for k, v in raw_accounts.items() if v} if isinstance(raw_accounts, dict) else {}
    profile_id, memory_scope = _memory_access(params)
    incognito, private_memory, session_mode = _session_memory_options(params)
    links = _active_skills(profile_id, memory_scope, incognito, private_memory, tools)
    feedback = params.get("feedback")
    if feedback and feedback.get("scope") == "format" and not incognito and memory_scope != "none" and private_memory:
        from backend.core.agent.memory_feedback import delivery_change
        feedback = {**feedback, **delivery_change(_store().artifacts_for(params["session_id"]), feedback)}
    result = memory.context(str(params["session_id"]), str(params["text"]), versions, _memory_templates(memory, params),
                            accounts, profile_id, memory_scope, incognito, private_memory, params.get("work_session_ids"),
                            linked={(s["procedure"], s["version"]) for s in links if s["procedure"]}, feedback=feedback,
                            session_mode=session_mode)
    if not incognito and private_memory and memory_scope != "none" and memory_embeddings.configuration()["enabled"]:
        result["semantic_search"] = True
    if links:
        result["skill_links"] = links
    return result


def _active_skills(profile_id: str | None, scope: str | None, incognito: bool | None,
                   private: bool, tools: list[object]) -> list[JsonObject]:
    if not profile_id or scope == "none" or incognito or not private:
        return []
    if not any(isinstance(t, dict) and t.get("name") == "skills_read" and t.get("available", True) is True
               for t in tools):
        return []
    return skill_suggestions.links(_store().base_dir / "skills", profile_id)


@with_locale
@validate_params("session_id")
def _memory_feedback(params: JsonObject) -> JsonObject:
    try:
        return _memory().feedback(params["session_id"], params.get("id", ""), params.get("action", ""),
                                  profile_id=params.get("profile_id"))
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "refs")
def _memory_consulted(params: JsonObject) -> JsonObject:
    edit = params.get("edit")
    if edit and edit.get("action") not in ("edit", "disable"):
        raise ValidationError("Acción de memoria no válida")
    try:
        return {"items": _memory().consulted(
            params["refs"], session_id=params["session_id"], profile_id=params.get("profile_id"),
            memory_scope=params.get("memory_scope"), edit=edit,
        )}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "items")
def _memory_promote(params: JsonObject) -> JsonObject:
    try:
        return _memory().promote(str(params["session_id"]), list(params["items"]))
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "query", "session_ids", "limit")
def _memory_episodes(params: JsonObject) -> JsonObject:
    profile, scope = _memory_access(params)
    return {"episodes": _memory().episodes(str(params["session_id"]), str(params["query"]),
                                          set(params["session_ids"]), profile, scope, int(params["limit"]),
                                          params.get("matched_sessions"))}


@with_locale
@validate_params("session_id", "entries")
def _memory_flush(params: JsonObject) -> JsonObject:
    try:
        return _memory().flush_journal(str(params["session_id"]), params.get("entries"))
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("profile_id", "days")
def _memory_dream_input(params: JsonObject) -> JsonObject:
    half_life = params.get("recency_half_life_days", 14)
    if not isinstance(half_life, int) or isinstance(half_life, bool) or not 1 <= half_life <= 365:
        raise ValidationError("recency_half_life_days debe ser un entero entre 1 y 365")
    profile = str(params["profile_id"])
    result = _memory().dream_input(profile, int(params["days"]), half_life)
    library = _store().base_dir / "skills"
    result["skill_history"] = skill_suggestions.known(library, profile)
    result["skill_links"] = skill_suggestions.links(library, profile, include_content=True)
    return result


@with_locale
@validate_params("session_id")
def _memory_capture_input(params: JsonObject) -> JsonObject:
    return _memory().capture_input(str(params["session_id"]), params.get("memory_scope"))


def _capture_facts(params: JsonObject) -> JsonObject:
    return _memory().capture(str(params["session_id"]), params.get("memory_scope"),
                             list(params.get("facts") or []), list(params.get("preferences") or []),
                             int(params["up_to_ts"]))


def _capture_reflection(params: JsonObject) -> JsonObject:
    from backend.core.agent.memory_reflections import record

    profile, scope = _memory_access(params)
    if not isinstance(params["reflection"], dict):
        raise ValueError("Reflexión inválida")
    turn = {**params["reflection"], "profile_id": profile, "private": scope == "none"}
    result = record(_store(), str(params["session_id"]), turn)
    return {"saved": int(result == "saved"), "rejected": int(result == "rejected"),
            "deduplicated": int(result == "deduplicated")}


@with_locale
@validate_params("session_id", "up_to_ts")
def _memory_capture(params: JsonObject) -> JsonObject:
    try:
        if "reflection" in params:
            return _capture_reflection(params)
        return _capture_facts(params)
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("profile_id", "journal_ids")
def _memory_consolidate(params: JsonObject) -> JsonObject:
    try:
        half_life = params.get("recency_half_life_days", 14)
        if not isinstance(half_life, int) or isinstance(half_life, bool) or not 1 <= half_life <= 365:
            raise ValidationError("recency_half_life_days debe ser un entero entre 1 y 365")
        return _memory().consolidate(str(params["profile_id"]), params.get("memory_scope"),
                                     list(params["journal_ids"]), list(params.get("facts") or []),
                                     list(params.get("preferences") or []), list(params.get("obsolete") or []),
                                     half_life_days=half_life,
                                     light=params.get("light") if isinstance(params.get("light"), dict) else None,
                                     deep=params.get("deep") if isinstance(params.get("deep"), dict) else None)
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
def _memory_list(params: JsonObject) -> JsonObject:
    return {"items": _memory().history_items()}


@with_locale
def _memory_consolidations(params: JsonObject) -> JsonObject:
    try:
        return {"events": _memory_store.memory_review.history(_memory())}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("id", "decision")
def _memory_decide(params: JsonObject) -> JsonObject:
    try:
        _memory_store.memory_review.decide(_memory(), str(params["id"]), str(params["decision"]))
        return {"ok": True}
    except ValueError as err:
        raise ValidationError(str(err)) from err


def _skill_catalog(store: _agent.AgentStore, library: Path, manage: bool) -> JsonObject:
    if manage:
        return {**skills.management_catalog(library, store.all_grants()), "suggestions": skill_suggestions.pending(library)}
    return skills.library_catalog(library)


@with_locale
def _skills_list(params: JsonObject) -> JsonObject:
    store = _store()
    library = store.base_dir / "skills"
    manage = params.get("include_reviewable") is True
    result = _skill_catalog(store, library, manage)
    if params.get("include_starters") is True:
        result["skills"].extend(starter_skills.catalog(library, manage=manage))
    return result


@with_locale
@validate_params("skill_id")
def _skill_review(params: JsonObject) -> JsonObject:
    store = _store()
    try:
        return {"review": skills.review_detail(params["skill_id"], store.all_grants(), store.base_dir / "skills",
                                               portable=params.get("portable") is True)}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("evidence", "content")
def _skill_suggest(params: JsonObject) -> JsonObject:
    try:
        return skill_suggestions.propose(_store().base_dir / "skills", params["evidence"], params["content"])
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("key", "hash", "action")
def _skill_decide(params: JsonObject) -> JsonObject:
    try:
        return skill_suggestions.decide(_store().base_dir / "skills", params["key"], params["hash"],
                                        params["action"], params.get("content"))
    except ValueError as err:
        raise ValidationError(str(err)) from err


def _approve_skill_source(store: _agent.AgentStore, params: JsonObject) -> JsonObject:
    if "enabled" in params:
        return starter_skills.toggle(store.base_dir / "skills", params["skill_id"], params["hash"], params["enabled"])
    return skills.approve(params["skill_id"], params["hash"], store.all_grants(), store.base_dir / "skills")


@with_locale
@validate_params("skill_id", "hash")
def _skill_approve(params: JsonObject) -> JsonObject:
    store = _store()
    try:
        return _approve_skill_source(store, params)
    except ValueError as err:
        raise ValidationError(str(err)) from err


def _save_skill(library: Path, params: JsonObject) -> JsonObject:
    if "expected_revision_id" in params:
        return skill_edits.save(library, {**params, "content": params.get("body", "")})
    return skills.create(library, params["name"], params["description"], params.get("body") or "")


@with_locale
@validate_params("name", "description")
def _skill_create(params: JsonObject) -> JsonObject:
    library = _store().base_dir / "skills"
    try:
        return {"skill": _save_skill(library, params)}
    except skill_edits.RevisionConflict as err:
        raise ValidationError(str(err), details={"status": 409, "reason": "revision_conflict"}) from err
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "skill_id")
def _skill_resolve(params: JsonObject) -> JsonObject:
    session_id = str(params["session_id"])
    profile_id = params.get("profile_id")
    if profile_id is not None and (not isinstance(profile_id, str) or not profile_id or len(profile_id) > 120):
        raise ValidationError("El perfil del agente no es válido")
    store = _store()
    try:
        return {"skill": skills.resolve(params["skill_id"], store.grants_for(session_id), store.drafts_dir(session_id),
                                        store.base_dir / "skills", agent_id=profile_id)}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("id", "action")
def _memory_update(params: JsonObject) -> JsonObject:
    try:
        mem = _memory()
        return {"item": mem.history_view(mem.update(str(params["id"]), params))}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("id", "version", "profile_ids")
def _memory_share(params: JsonObject) -> JsonObject:
    try:
        mem = _memory()
        return {"item": mem.history_view(mem.share(str(params["id"]), params["version"], params["profile_ids"]))}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("id")
def _memory_explain(params: JsonObject) -> JsonObject:
    try:
        return _memory().explain(str(params["id"]))
    except ValueError as err:
        raise NotFoundError(str(err)) from err


@with_locale
@validate_params("id")
def _memory_delete(params: JsonObject) -> JsonObject:
    if not _memory().delete(str(params["id"])):
        raise NotFoundError("El recuerdo ya no existe")
    return {"deleted": True}


@with_locale
def _activity(params: JsonObject) -> JsonObject:
    return {"attention": _store().attention()}


@with_locale
@validate_params("session_id", "question_id", "answers")
def _question_answer(params: JsonObject) -> JsonObject:
    try:
        return {"question": _store().answer_question(str(params["session_id"]), str(params["question_id"]), params["answers"])}
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "panel_id", "response")
def _panel_respond(params: JsonObject) -> JsonObject:
    try:
        panel, message = _store().respond_panel(str(params["session_id"]), str(params["panel_id"]), params["response"])
    except ValueError as err:
        raise ValidationError(str(err)) from err
    return {"panel": panel, "message": message}


@with_locale
@validate_params("session_id", "panel_id", "response")
def _panel_prepare_delivery(params: JsonObject) -> JsonObject:
    try:
        panel, message = _store().respond_panel(
            str(params["session_id"]), str(params["panel_id"]), params["response"], deliver=True
        )
    except ValueError as err:
        raise ValidationError(str(err)) from err
    return {"panel": panel, "message": message}


@with_locale
@validate_params("session_id", "panel_id")
def _panel_complete_delivery(params: JsonObject) -> JsonObject:
    try:
        panel = _store().complete_panel_delivery(str(params["session_id"]), str(params["panel_id"]))
    except ValueError as err:
        raise ValidationError(str(err)) from err
    return {"panel": panel}


@with_locale
@validate_params("session_id", "artifact_id", "action")
def _artifact_action(params: JsonObject) -> JsonObject:
    try:
        return artifacts.action(_store(), str(params["session_id"]), params)
    except ValueError as err:
        raise ValidationError(str(err)) from err


@with_locale
@validate_params("session_id", "call_id", "method", "params")
def _artifact_effect(params: JsonObject) -> JsonObject:
    if params["method"] not in {"artifact_print", "drafts_save"}:
        raise ValidationError("Efecto de artefacto no permitido")
    if params["method"] == "artifact_print":
        try:
            artifacts.validate_print(_store(), str(params["session_id"]), params["params"])
        except ValueError as err:
            raise ValidationError(str(err)) from err
    return {"approval": _approval_ensure({**params, "channel": "documents"})["approval"]}


@with_locale
@validate_params("session_id", "call_id")
def _dispatch_cancel(params: JsonObject) -> JsonObject:
    record = _store().get_dispatch(str(params["session_id"]), str(params["call_id"]))
    with _inflight_lock:
        token = _inflight.get(str(record.get("op_id"))) if record else None
    if token is None:
        return {"cancelled": False}
    mode = params.get("mode", "hard")
    token.cancel(mode)
    return {"cancelled": True, "stopping": True, "mode": mode}


@validate_params("query", "texts")
def _memory_similarity(params: JsonObject) -> JsonObject:
    try:
        return {"scores": memory_index.session_similarity(params["query"], params["texts"])}
    except (OSError, ValueError, KeyError, TypeError, OverflowError) as err:
        logger.warning("No se pudo calcular la similitud de chats (%s)", type(err).__name__)
        raise ValidationError("Proveedor de búsqueda semántica no disponible") from None


def _embeddings_get(params: JsonObject) -> JsonObject:
    return memory_embeddings.public_settings()


@validate_params("enabled", "provider", "url", "model")
def _embeddings_set(params: JsonObject) -> JsonObject:
    try:
        return memory_embeddings.save(params)
    except (OSError, ValueError) as err:
        raise ValidationError(str(err)) from err


@validate_params("secret_name", "hosts", "parent")
def _credential_save(params: JsonObject) -> JsonObject:
    try:
        return {"saved": leases.prompt_save(params["secret_name"], params["hosts"], int(params["parent"]))}
    except (OSError, TypeError, ValueError) as err:
        raise ValidationError(str(err)) from err


@validate_params("action", "session_id")
def _lease(params: JsonObject) -> JsonObject:
    action, session_id = params["action"], str(params["session_id"])
    run_id = str(params.get("run_id") or "")
    try:
        if action == "issue":
            record = _store().get_dispatch(session_id, str(params.get("call_id") or ""))
            if not record or record.get("method") != "lease_issue" or record.get("status") != "running" \
                    or record["op_id"] != params.get("op_id") or not record.get("approval_id"):
                raise ValueError("El pase requiere una aprobación para este encargo")
            approval = _store().get_approval(str(record["approval_id"]))
            if not approval or approval.get("consumed_by") != record["op_id"]:
                raise ValueError("La aprobación del pase ya no está vigente")
            return {"handle": leases.issue(session_id, run_id, approval["params"], approval["context"]["lease_revision"],
                                           manual=approval.get("source") == "manual")}
        if action == "redeem":
            host = str(params.get("host") or "")
            name, value = leases.redeem(session_id, run_id, str(params.get("handle") or ""), host,
                                        str(params.get("scope") or ""))
            return {"value": value, "audit": leases.redact(f"Credencial {name} usada en host {host}")}
        if action == "list":
            return {"passes": leases.active(session_id)}
        if action == "revoke":
            leases.revoke(session_id, lease_id=str(params.get("id") or ""), run_id=run_id)
            return {}
        if action == "redact":
            return {"text": leases.redact(str(params.get("text") or ""))}
    except ValueError as err:
        raise ValidationError(str(err)) from err
    raise ValidationError("Acción de pases no disponible")


HANDLERS = {
    "agent_internal_memory_similarity": _memory_similarity,
    "agent_embeddings_get": _embeddings_get,
    "agent_internal_embeddings_set": _embeddings_set,
    "agent_internal_credential_save": _credential_save,
    "agent_internal_lease": _lease,
    "agent_internal_tools": _tools,
    "agent_internal_provider": _provider,
    "agent_internal_profile_usage": _profile_usage,
    "agent_internal_profile_usage_record": _record_profile_usage,
    "agent_usage_list": _usage_list,
    "agent_internal_approval_ensure": _approval_ensure,
    "agent_internal_approval_status": _approval_status,
    "agent_internal_approval_decide": _approval_decide,
    "agent_internal_approvals_pending": _approvals_pending,
    "agent_internal_approvals_deny_session": _approvals_deny_session,
    "agent_internal_dispatch": _dispatch,
    "agent_internal_dispatch_result": _dispatch_result,
    "agent_internal_dispatch_cancel": _dispatch_cancel,
    "agent_dispatch_cancel": _dispatch_cancel,
    "agent_internal_dispatch_finish": _dispatch_finish,
    "agent_internal_effects": _effects,
    "agent_internal_effect_undo": _effect_undo,
    "agent_internal_grants_add": _grants_add,
    "agent_internal_grants_check": _grants_check,
    "agent_internal_field_report": _field_report,
    "agent_internal_grants_revoke": _grants_revoke,
    "agent_internal_path_status": _path_status,
    "agent_internal_file_preview": _file_preview,
    "agent_internal_file_info": _file_info,
    "agent_internal_file_resolve": _file_resolve,
    "agent_internal_shell_job_status": _shell_job_status,
    "agent_shell_job_cancel": _shell_job_cancel,
    "agent_internal_shell_jobs_cancel_session": _shell_jobs_cancel_session,
    "agent_internal_mentions": _mentions,
    "agent_internal_document_plan": _document_plan,
    "agent_internal_design_board": _design_board,
    "agent_canvas_fill": canvas_edit.fill_fields,
    "agent_canvas_apply_layers": canvas_edit.apply_layers,
    "agent_internal_artifacts": _artifacts,
    "agent_internal_artifact_action": _artifact_action,
    "agent_internal_artifact_effect": _artifact_effect,
    "agent_internal_activity": _activity,
    "agent_question_answer": _question_answer,
    "agent_panel_respond": _panel_respond,
    "agent_internal_panel_prepare_delivery": _panel_prepare_delivery,
    "agent_internal_panel_complete_delivery": _panel_complete_delivery,
    "agent_internal_memory_context": _memory_context,
    "agent_internal_memory_feedback": _memory_feedback,
    "agent_internal_memory_consulted": _memory_consulted,
    "agent_internal_memory_revision": _memory_revision,
    "agent_internal_memory_promote": _memory_promote,
    "agent_internal_memory_flush": _memory_flush,
    "agent_internal_memory_episodes": _memory_episodes,
    "agent_internal_memory_capture_input": _memory_capture_input,
    "agent_internal_memory_capture": _memory_capture,
    "agent_internal_memory_dream_input": _memory_dream_input,
    "agent_internal_memory_consolidate": _memory_consolidate,
    "agent_internal_grant_remove": _grant_remove,
    "agent_internal_workspace_set": _workspace_set,
    "agent_memory_list": _memory_list,
    "agent_memory_consolidations": _memory_consolidations,
    "agent_memory_decide": _memory_decide,
    "agent_skills_list": _skills_list,
    "agent_skill_create": _skill_create,
    "agent_skill_review": _skill_review,
    "agent_internal_skill_suggest": _skill_suggest,
    "agent_skill_decide": _skill_decide,
    "agent_skill_approve": _skill_approve,
    "agent_internal_skill_resolve": _skill_resolve,
    "agent_memory_update": _memory_update,
    "agent_internal_memory_share": _memory_share,
    "agent_memory_explain": _memory_explain,
    "agent_memory_delete": _memory_delete,
}
