from __future__ import annotations

import functools
from typing import TYPE_CHECKING, Any

from backend.core.agent import (
    artifacts,
    canvas_edit,
    computer_desktop,
    computer_files,
    computer_jobs,
    computer_shell,
    design_canvas,
    design_project,
    documents,
    drafts,
    memory,
    pages,
    panels,
    questions,
    skills,
    task_plan,
)
from backend.core.integrations import mcp_servers
from backend.core.integrations.types import JsonObject

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore

SPECS: dict[str, JsonObject] = {
    spec["name"]: spec
    for spec in (*drafts.TOOL_SPECS, *({**s, "module": "documents"} for s in documents.TOOL_SPECS),
                 *canvas_edit.TOOL_SPECS, *artifacts.TOOL_SPECS, *questions.TOOL_SPECS, *memory.TOOL_SPECS,
                 *computer_files.TOOL_SPECS, *computer_shell.TOOL_SPECS, *computer_jobs.TOOL_SPECS,
                 *computer_desktop.TOOL_SPECS,
                 *task_plan.TOOL_SPECS, *skills.TOOL_SPECS, *pages.TOOL_SPECS, *panels.TOOL_SPECS,
                 *design_canvas.TOOL_SPECS, *design_project.TOOL_SPECS)
}
SPECS["mcp_status"] = {
    "name": "mcp_status", "module": "connections", "gated": False,
    "description": "Conexiones · mcp_status (solo lectura): consulta servidores MCP configurados, última comprobación y errores sin secretos. "
                   "refresh=true vuelve a consultar sus catálogos; no modifica configuración ni credenciales.",
    "inputSchema": {"type": "object", "properties": {"refresh": {"type": "boolean"}}},
}
SPECS["task_schedule"] = {
    "name": "task_schedule", "module": "agenda", "gated": True,
    "description": "Gestiona encargos propios solo cuando el usuario lo pide. Requiere Antares abierto, incluso "
                   "en bandeja, y recupera pendientes al abrir. No concede permisos ni acceso a archivos. Las acciones "
                   "con efecto requieren aprobación; list es solo lectura. create: content y due_at ISO 8601 con zona "
                   "(every_minutes repite), at_local_time HH:MM (days_of_week 0-6, por defecto diario) o cron de cinco "
                   "campos. El calendario usa timezone IANA y excluye due_at/every_minutes. window_minutes (0-120) fija "
                   "el retraso. enqueue usa una cola FIFO; pause/resume la controlan; cancel cancela por id.",
    "inputSchema": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["create", "list", "cancel", "enqueue", "pause", "resume"]},
            "content": {"type": "string", "minLength": 1, "maxLength": 12000},
            "due_at": {"type": "string"},
            "every_minutes": {"type": "integer", "minimum": 1, "maximum": 525600},
            "at_local_time": {"type": "string"},
            "days_of_week": {"type": "array", "items": {"type": "integer"}},
            "cron": {"type": "string"},
            "timezone": {"type": "string"},
            "window_minutes": {"type": "integer", "minimum": 0, "maximum": 120},
            "id": {"type": "string"},
        },
        "required": ["action"],
    },
}
READ_TOOLS = frozenset(name for name, spec in SPECS.items() if not spec["gated"])
EFFECT_TOOLS = frozenset(name for name, spec in SPECS.items() if spec["gated"])


def run(name: str, args: JsonObject, store: AgentStore, session_id: str, token: Any = None,
        *, profile_id: str | None = None, memory_scope: str | None = None,
        profile_skills: list[JsonObject] | None = None, memory_message_id: object = None) -> JsonObject:
    root = store.drafts_dir(session_id)
    if name == "mcp_status":
        return {"servers": mcp_servers.server_statuses(refresh=args.get("refresh") is True)}
    if name in {"skills_list", "skills_read", "skill_create"}:
        return skills.run(name, args, store.grants_for(session_id), root, store.base_dir / "skills",
                          agent_id=profile_id, profile_skills=profile_skills)
    if name.startswith("fs_"):
        return computer_files.fit(computer_files.run(name, args, store.grants_for(session_id),
                                                     store.workspace_dir(session_id)))
    if name == "shell_run":
        return computer_files.fit(computer_shell.run(
            args, store.grants_for(session_id), root, token, workspace=store.workspace_dir(session_id),
            adopt=functools.partial(computer_jobs.adopt, root=root, session_id=session_id)))
    if name == "shell_output":
        return computer_shell.read_output(args, root)
    if name == "shell_job_start":
        return computer_jobs.start(args, store.grants_for(session_id), root, session_id, token,
                                   workspace=store.workspace_dir(session_id))
    if name == "shell_job_status":
        return computer_jobs.status(args, root, session_id)
    if name == "shell_job_cancel":
        return computer_jobs.cancel(args, root, session_id)
    if name.startswith("desktop_"):
        return computer_desktop.run(name, args, root, token)
    if name in {"task_plan", "status_set"}:
        return _run_task_plan(name, args)
    if name == "task_reflect":
        return task_plan.reflect(args)
    if name == "drafts_list":
        return drafts.list_drafts(root)
    if name == "drafts_save":
        return drafts.save_draft(root, args)
    if name == "templates_catalog":
        family = args.get("family")
        return documents.catalog(str(family) if family else None)
    if name == "template_describe":
        return documents.describe(args)
    if name == "document_prepare":
        return documents.prepare(args, store.grants_for(session_id), root)
    if name == "document_generate":
        result, artifact = documents.generate(args, store.grants_for(session_id), root)
        if artifact is not None:
            result["artifact"] = store.add_artifact(session_id, artifact)
        return result
    if name == "file_read":
        return documents.read_file(args, store.grants_for(session_id), root)
    if name == "canvas_fill_fields":
        return canvas_edit.fill_fields(args)
    if name == "canvas_apply_layers":
        return canvas_edit.apply_layers(args)
    if name == "artifacts_list":
        return {"artifacts": store.artifacts_for(session_id)}
    if name == "images_show":
        return artifacts.show_images(store, session_id, args)
    if name in {"page_create", "living_ui_render"}:
        return pages.create(args, store, session_id, living=name == "living_ui_render")
    if name in _DESIGN_TOOLS:
        return _run_design(name, args, store, session_id)
    if name == "panel_show":
        if args.get("type") not in {"choice", "form", "table"}:
            raise ValueError("panel_show admite choice, form o table; para páginas usa page_create")
        return {"panel": panels.validate(args)}
    if name in {"memory_search", "memory_explain", "memory_remember", "procedure_learn", "memory_forget", "memory_tidy"}:
        return memory.run(name, args, store, session_id, profile_id=profile_id, memory_scope=memory_scope,
                          memory_message_id=memory_message_id)
    raise ValueError(f"Herramienta no disponible para el agente: {name}")


def _run_task_plan(name: str, args: JsonObject) -> JsonObject:
    return task_plan.update(args) if name == "task_plan" else task_plan.set_status(args)


_DESIGN_CANVAS_TOOLS = {
    "design_canvas_write": design_canvas.write,
    "design_canvas_read": design_canvas.read,
}
_DESIGN_TOOLS = {*_DESIGN_CANVAS_TOOLS, *design_project.NAMES}


def _run_design(name: str, args: JsonObject, store: AgentStore, session_id: str) -> JsonObject:
    canvas_tool = _DESIGN_CANVAS_TOOLS.get(name)
    if canvas_tool is not None:
        return canvas_tool(args, store, session_id)
    return design_project.run(name, args, store, session_id)
