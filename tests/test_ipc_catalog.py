from __future__ import annotations

import json
import pathlib

import pytest

CATALOG_PATH = pathlib.Path(__file__).resolve().parent.parent / "shared" / "ipc-method-catalog.json"


def _catalog() -> dict:
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))


def test_printer_paper_query_is_optional_and_validated():
    import jsonschema

    schema = _catalog()["methods"]["printers_list"]["inputSchema"]
    jsonschema.validate({}, schema)
    query = {"printer_name": "Prueba", "duplex": "none", "orientation": "portrait"}
    jsonschema.validate(query, schema)
    jsonschema.validate({**query, "include_modes": True}, schema)
    mode = {"paper_size": "A4", "color": "color", "duplex": "short_edge"}
    jsonschema.validate({**query, "quality_for": mode}, schema)
    for bad_mode in ({}, {**mode, "color": "other"}, {**mode, "xml": "raw"}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**query, "quality_for": bad_mode}, schema)
    for invalid in ({"printer_name": ""}, {"duplex": True}, {"orientation": "auto"}, {"include_modes": "true"}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**query, **invalid}, schema)


def test_print_pdf_layout_is_optional_and_validated():
    import jsonschema

    schema = _catalog()["methods"]["print_pdf"]["inputSchema"]
    legacy = {"pdf_path": "document.pdf", "printer_name": "Prueba", "pages": [1], "copies": 2}
    margins = {"top": 0, "right": 12.5, "bottom": 10, "left": 100}
    options = {"color": "monochrome", "paper_size": "Letter", "orientation": "landscape", "margins_mm": margins}
    jsonschema.validate(legacy, schema)
    jsonschema.validate({**legacy, **options}, schema)
    jsonschema.validate({**legacy, **options, "driver_quality": "quality-HighQuality"}, schema)
    jsonschema.validate({**legacy, "quality": "draft"}, schema)
    for invalid in (
        {"driver_quality": ""}, {"driver_quality": "a" * 129}, {"driver_quality": 300},
        {"color": "sepia"}, {"paper_size": "A0"}, {"orientation": "auto"},
        {"margins_mm": {"top": 5}}, {"margins_mm": {**margins, "right": -1}},
        {"margins_mm": {**margins, "left": 101}}, {"margins_mm": {**margins, "extra": 0}},
    ):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**legacy, **invalid}, schema)


def test_ot_requires_photo_indexes_and_destination():
    import jsonschema

    schema = _catalog()["methods"]["informes_ot_start"]["inputSchema"]
    params = {"template": "t", "cuadro": "c", "files": ["p"], "items": [{"row": 7, "revision": "r", "photos": [0]}],
              "format": "xlsx", "mode": "both", "zip": False, "limit": 24, "output_folder": "out"}
    jsonschema.validate(params, schema)
    for method, key in (("informes_ot_start", "live_preview"), ("informes_ot_preview", "full_document")):
        ot_schema = _catalog()["methods"][method]["inputSchema"]
        inputs = {k: params[k] for k in ot_schema["required"]}
        jsonschema.validate(inputs, ot_schema)
        jsonschema.validate({**inputs, key: True}, ot_schema)
        jsonschema.validate({**inputs, key: True, "pdf_preview": True}, ot_schema)
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**inputs, "pdf_preview": "true"}, ot_schema)
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**inputs, key: "true"}, ot_schema)
    for change in ({"items": [{"row": 7, "revision": "r", "photos": ["path"]}]}, {"output_folder": ""}, {"limit": -1}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**params, **change}, schema)


def test_hall_pass_keeps_secret_collection_and_redemption_private():
    import jsonschema

    methods = _catalog()["methods"]
    public = methods["agent_credentials"]
    assert public["handler"] == "native:agent" and public["validateNativeInput"]
    assert not public.get("orchestratable") and not public.get("idempotent")
    schema = public["inputSchema"]
    save = {"action": "save", "session_id": "chat", "secret_name": "api", "hosts": ["api.ejemplo.com"]}
    jsonschema.validate(save, schema)
    for invalid in ({**save, "value": "synthetic"}, {"action": "redeem", "session_id": "chat"},
                    {"action": "revoke", "session_id": "chat"}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate(invalid, schema)
    for name in ("agent_internal_credential_save", "agent_internal_lease"):
        assert methods[name]["handler"] == "backend:agent_internal" and methods[name]["internal"]
        assert not methods[name].get("orchestratable")


def test_agent_inbox_only_retries_reads():
    import jsonschema

    methods = _catalog()["methods"]
    inbox = methods["agent_inbox_list"]
    dismiss = methods["agent_suggestion_dismiss"]
    assert inbox["handler"] == dismiss["handler"] == "native:agent"
    assert inbox["idempotent"] is True
    assert dismiss["idempotent"] is False
    jsonschema.validate({}, inbox["inputSchema"])
    jsonschema.validate({"id": "s1"}, dismiss["inputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({}, dismiss["inputSchema"])


def test_external_triggers_extend_task_save_without_a_renderer_secret():
    import jsonschema

    schema = _catalog()["methods"]["agent_tasks_save"]["inputSchema"]
    task = {"session_id": "s1", "content": "Describe el evento"}
    jsonschema.validate(task, schema)
    for trigger in (
        {"type": "file_changed", "path": "C:/datos"},
        {"type": "task_completed", "task_id": "t1"},
        {"type": "task_result_new", "task_id": "t1"},
        {"type": "task_result_verified", "task_id": "t1"},
        {"type": "email_received", "provider": "google", "query": "from:ventas@example.com"},
        {"type": "drive_file_added", "provider": "microsoft", "folder_id": "carpeta"},
        {"type": "webhook", "path": "/pedidos"},
    ):
        jsonschema.validate({**task, "trigger": trigger}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({**task, "trigger": {"type": "webhook", "path": "/pedidos", "token": "no"}}, schema)


def test_task_verification_preserves_the_legacy_request():
    import jsonschema

    schema = _catalog()["methods"]["agent_tasks_verify"]["inputSchema"]
    jsonschema.validate({"id": "task"}, schema)
    jsonschema.validate({"id": "task", "run_id": "run"}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"id": "task", "run_id": ""}, schema)


def test_field_report_uses_the_existing_public_trial_and_private_reader():
    import jsonschema

    methods = _catalog()["methods"]
    save = methods["agent_tasks_save"]["inputSchema"]
    jsonschema.validate({"kind": "queue", "session_id": "chat", "content": "Ensayo", "field_report_trial": True}, save)
    profile = methods["agent_profile_save"]["inputSchema"]
    jsonschema.validate({"name": "Revisor", "instructions": "", "routine_template": "field_report"}, profile)
    assert methods["agent_internal_field_report"]["internal"]
    assert methods["agent_internal_field_report"]["lane"] == "heavy"


def test_decision_origin_uses_the_existing_message_lookup():
    import jsonschema

    schema = _catalog()["methods"]["agent_message_origin"]["inputSchema"]
    for kind in ("artifact", "task", "decision"):
        jsonschema.validate({"session_id": "chat", "kind": kind, "ref": "reference"}, schema)


def test_mcp_stdio_approval_is_internal_and_public_inputs_remain_compatible():
    import jsonschema

    methods = _catalog()["methods"]
    prepare = methods["mcp_server_stdio_prepare"]
    assert prepare["internal"] is True and prepare["handler"] == "backend:mcp"
    jsonschema.validate({"server": "registered"}, prepare["inputSchema"])
    jsonschema.validate({"command": "node", "args": ["server.js"]}, prepare["inputSchema"])
    for method, legacy_params in (
        ("mcp_server_add", {"name": "Local", "transport": "stdio", "command": "node"}),
        ("mcp_server_tools", {"server": "registered"}),
    ):
        schema = methods[method]["inputSchema"]
        jsonschema.validate(legacy_params, schema)
        jsonschema.validate({**legacy_params, "stdio_approval": "receipt"}, schema)


def test_agent_keep_awake_validates_the_renderer_setting():
    import jsonschema

    entry = _catalog()["methods"]["agent_settings_set"]
    assert entry["validateNativeInput"] is True
    schema = entry["inputSchema"]
    for enabled in (True, False):
        jsonschema.validate({"keep_awake": enabled}, schema)
    for invalid in ({}, {"keep_awake": "false"}, {"keep_awake": True, "rules": {}}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate(invalid, schema)

def test_agent_proactive_adds_optional_profile_settings_and_idea_actions():
    import jsonschema

    methods = _catalog()["methods"]
    profile = methods["agent_profile_save"]["inputSchema"]
    original = {"name": "Bot", "instructions": ""}
    jsonschema.validate(original, profile)
    jsonschema.validate({**original, "proactive": {"level": "active", "quiet_start": "22:00", "checkin_minutes": 60}}, profile)
    for value in ({"level": "always"}, {"brief_at": "25:00"}, {"checkin_minutes": 0}, {"tools": []}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**original, "proactive": value}, profile)
    settings = methods["agent_settings_set"]["inputSchema"]
    jsonschema.validate({"proactive_daily_turns": 4}, settings)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"proactive_daily_turns": 31}, settings)
    for method in ("agent_tasks_run", "agent_tasks_cancel"):
        schema = methods[method]["inputSchema"]
        jsonschema.validate({"id": "task"}, schema)
        jsonschema.validate({"id": "idea", "idea": True}, schema)
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({"id": "idea", "idea": "true"}, schema)

def test_task_controls_require_an_explicit_pause_or_run_id() -> None:
    import jsonschema

    methods = _catalog()["methods"]
    for method, payload in (
        ("agent_tasks_pause", {"id": "task", "paused": False}),
        ("agent_tasks_stop", {"id": "task", "run_id": "run"}),
    ):
        entry = methods[method]
        assert entry["handler"] == "native:agent" and entry["validateNativeInput"]
        jsonschema.validate(payload, entry["inputSchema"])
        for invalid in ({"id": "task"}, {**payload, "session_id": "other"}):
            with pytest.raises(jsonschema.ValidationError):
                jsonschema.validate(invalid, entry["inputSchema"])


def test_supabase_admin_invoke_allows_only_the_two_admin_functions() -> None:
    import jsonschema

    entry = _catalog()["methods"]["supabase_admin_invoke"]
    assert entry["handler"] == "native:supabase_admin"
    assert entry["validateNativeInput"] is True
    assert not entry.get("idempotent")
    params = {"authorization": "Bearer user-token", "api_key": "public-key", "body": "{}"}
    for name in ("admin-create-user", "admin-delete-user"):
        jsonschema.validate({**params, "function_name": name}, entry["inputSchema"])
    for extra in ({"function_name": "other"}, {"url": "https://example.test"}, {"authorization": "user-token"}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**params, "function_name": "admin-create-user", **extra}, entry["inputSchema"])


@pytest.mark.parametrize("method", ["agent_summary_resume", "agent_compact"])
def test_agent_compaction_is_native_and_requires_a_session(method):
    import jsonschema

    entry = _catalog()["methods"][method]
    assert entry["handler"] == "native:agent"
    assert entry.get("idempotent") is not True
    jsonschema.validate({"session_id": "s1"}, entry["inputSchema"])
    for invalid in ({}, {"session_id": ""}, {"session_id": "s1", "model": "otro"}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate(invalid, entry["inputSchema"])


def test_agent_session_activity_is_optional_for_existing_clients():
    import jsonschema

    spec = _catalog()["methods"]["agent_sessions_list"]
    jsonschema.validate({}, spec["inputSchema"])
    jsonschema.validate({"include_profile_activity": True}, spec["inputSchema"])
    jsonschema.validate({"sessions": [{"id": "s1"}]}, spec["outputSchema"])
    jsonschema.validate({"sessions": [{"last_reply": {"text": "Listo", "at": 1}}]}, spec["outputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"sessions": [{"last_reply": {"text": "x" * 241, "at": 1}}]}, spec["outputSchema"])


def test_agent_transcript_attachments_are_optional_and_describe_files():
    import jsonschema

    spec = _catalog()["methods"]["agent_messages_list"]
    assert spec["handler"] == "native:agent" and spec["idempotent"] is True
    schema = spec["outputSchema"]
    jsonschema.validate({"messages": [{"role": "user", "content": "Anterior"}]}, schema)
    jsonschema.validate({"messages": [{"attachments": [{"path": "C:/datos.xlsx", "folder": False}]}]}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"messages": [{"attachments": [{"path": "C:/datos.xlsx", "folder": "false"}]}]}, schema)


def test_image_previews_share_the_existing_artifact_contract():
    import jsonschema

    from backend.core.agent import agent_tools, modules

    methods = _catalog()["methods"]
    public, private = (methods[name] for name in ("agent_artifact_action", "agent_internal_artifact_action"))
    assert public["handler"] == "native:agent" and private["internal"] is True
    assert public["inputSchema"]["properties"]["full_size"] == private["inputSchema"]["properties"]["full_size"]
    for spec in (public, private):
        assert spec["timeout"] == "long" and not spec.get("idempotent")
        jsonschema.validate({"session_id": "s1", "artifact_id": "a1", "action": "preview", "full_size": True}, spec["inputSchema"])
        jsonschema.validate({"session_id": "s1", "artifact_id": "a1", "action": "preview"}, spec["inputSchema"])
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({"full_size": "true"}, spec["inputSchema"])
    assert agent_tools.SPECS["images_show"]["gated"] is False and modules.module_for("images_show") == "documents"


def test_page_open_reuses_artifact_action_contract():
    import jsonschema

    entry = _catalog()["methods"]["agent_artifact_action"]
    snapshot = {"session_id": "s1", "artifact_id": "a", "action": "save_living_ui", "panel_id": "p", "state_json": "{}"}
    jsonschema.validate(snapshot, entry["inputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({**snapshot, "state_json": "a" * 16385}, entry["inputSchema"])
    assert entry["handler"] == "native:agent" and entry["timeout"] == "long"
    jsonschema.validate({"session_id": "s1", "artifact_id": "page", "action": "open", "sha256": "revision"},
                        entry["inputSchema"])
    jsonschema.validate({"session_id": "s1", "artifact_id": "pdf", "action": "open_in_browser", "sha256": "revision"},
                        entry["inputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"session_id": "s1", "artifact_id": "page", "action": "execute"}, entry["inputSchema"])
    for scheme in ("light", "dark"):
        jsonschema.validate({"session_id": "s1", "artifact_id": "page", "action": "preview", "color_scheme": scheme},
                            entry["inputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"session_id": "s1", "artifact_id": "page", "action": "open", "color_scheme": "custom"},
                            entry["inputSchema"])


def test_file_preview_requires_one_resource_and_keeps_selected_paths_private():
    import jsonschema

    methods = _catalog()["methods"]
    entry = methods["agent_file_preview"]
    assert entry["handler"] == "native:agent" and entry["idempotent"] is True
    assert methods["agent_internal_file_preview"]["internal"] is True
    assert methods["agent_internal_file_preview"]["lane"] == "heavy"
    for target in ({"resource": "informe.pdf"}, {"attachment_id": "a1"}):
        jsonschema.validate({"session_id": "s1", **target, "page": 0, "sheet": 0}, entry["inputSchema"])
    for target in ({}, {"resource": "a.pdf", "attachment_id": "a1"}, {"selected_file": "C:\\secret.pdf"},
                   {"resource": "a.pdf", "page": -1}, {"resource": "a.pdf", "sheet": True}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({"session_id": "s1", **target}, entry["inputSchema"])


def test_html_open_requires_a_conversation_and_resource():
    import jsonschema

    entry = _catalog()["methods"]["agent_file_open_html"]
    assert entry["handler"] == "native:agent" and entry["validateNativeInput"] and not entry.get("idempotent")
    schema = entry["inputSchema"]
    params = {"session_id": "s1", "resource": "informe.html"}
    jsonschema.validate(params, schema)
    for invalid in ({"resource": "a.html"}, {**params, "resource": ""}, {**params, "selected_file": "otro.html"}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate(invalid, schema)


def test_agent_workspace_selection_uses_native_dialog_contract():
    import jsonschema

    entry = _catalog()["methods"]["agent_workspace_set"]
    assert entry["handler"] == "native:agent" and not entry.get("idempotent")
    assert entry["timeout"] == "long"
    schema = entry["inputSchema"]
    for params in ({"session_id": "s1", "select": True}, {"session_id": "s1", "path": "C:\\proyecto"},
                   {"session_id": "s1"}):
        jsonschema.validate(params, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"session_id": "s1", "select": "C:\\proyecto"}, schema)


def test_subagent_memory_scope_and_budget_are_private_dispatch_context():
    import jsonschema

    entry = _catalog()["methods"]["agent_internal_dispatch"]
    assert entry["internal"] is True
    schema = entry["inputSchema"]
    request = {"session_id": "parent", "call_id": "c1", "name": "subagent_run",
               "context": {"subagent": {"memory_scope": "own", "remaining_tokens": 10}}}
    jsonschema.validate(request, schema)
    request["context"]["subagent"]["remaining_tokens"] = -1
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(request, schema)
    usage = _catalog()["methods"]["agent_internal_profile_usage"]
    assert usage["internal"] is True and usage["idempotent"] is True
    jsonschema.validate({"profile_id": "hijo", "day": "2026-10-25"}, usage["inputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"profile_id": "hijo", "day": "ayer"}, usage["inputSchema"])


def test_canvas_layer_tool_uses_the_ipc_schema_and_is_not_retryable():
    from backend.core.agent import canvas_edit
    from backend.core.ipc_catalog import IDEMPOTENT_METHODS, ORCHESTRATABLE_METHODS

    entry = _catalog()["methods"]["agent_canvas_apply_layers"]
    spec = next(spec for spec in canvas_edit.TOOL_SPECS if spec["name"] == "canvas_apply_layers")
    assert spec["inputSchema"] == entry["inputSchema"]
    assert spec["gated"] is True
    assert "agent_canvas_apply_layers" not in IDEMPOTENT_METHODS | ORCHESTRATABLE_METHODS
    layer_type = entry["inputSchema"]["properties"]["layers"]["items"]["properties"]["type"]
    schema = json.loads((CATALOG_PATH.parent / "canvas-schema.json").read_text(encoding="utf-8"))
    assert layer_type["enum"] == schema["layerTypes"]


def test_approval_context_is_declared_only_on_private_agent_calls():
    methods = _catalog()["methods"]
    for method in ("agent_internal_approval_ensure", "agent_internal_dispatch"):
        assert methods[method]["internal"] is True
        assert methods[method]["inputSchema"]["properties"]["context"]["type"] == "object"


def test_private_memory_context_accepts_legacy_calls_and_checks_profile_scope():
    import jsonschema

    entry = _catalog()["methods"]["agent_internal_memory_context"]
    assert entry["internal"] is True
    params = {"session_id": "session", "text": "consulta"}
    for profile_id in (None, "auditor"):
        jsonschema.validate({**params, "profile_id": profile_id}, entry["inputSchema"])
    jsonschema.validate(params, entry["inputSchema"])
    for profile_id in (17, "", "x" * 121):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**params, "profile_id": profile_id}, entry["inputSchema"])


def test_memory_revision_is_private_and_idempotent():
    from backend.core.ipc_catalog import ORCHESTRATABLE_METHODS

    method = "agent_internal_memory_revision"
    entry = _catalog()["methods"][method]
    assert entry["internal"] is True and entry["idempotent"] is True
    assert entry["outputSchema"]["properties"]["revision"] == {"type": "integer", "minimum": 0}
    assert method not in ORCHESTRATABLE_METHODS


def test_agent_memory_update_declares_optional_journal_date():
    import jsonschema

    schema = _catalog()["methods"]["agent_memory_update"]["inputSchema"]
    assert schema["properties"]["date"]["pattern"] == r"^\d{4}-\d{2}-\d{2}$"
    jsonschema.validate({"id": "m1", "action": "edit", "date": "2026-10-30"}, schema)
    jsonschema.validate({"id": "m1", "action": "disable"}, schema)
    jsonschema.validate({"id": "m1", "action": "edit", "workstream_status": "pausado", "next_step": ""}, schema)
    jsonschema.validate({"id": "m1", "action": "edit", "entity_type": "ot", "aliases": ["OT-42"]}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"id": "m1", "action": "edit", "workstream_status": "disabled"}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"id": "m1", "action": "edit", "date": "30/10/2026"}, schema)


def test_agent_session_settings_are_renderer_commands_not_agent_tools():
    from backend.core.ipc_catalog import ORCHESTRATABLE_METHODS

    methods = _catalog()["methods"]
    for name, required in (
        ("agent_session_model_set", ["id", "provider", "model"]),
        ("agent_session_permissions_set", ["id", "permission_mode"]),
        ("agent_session_reasoning_set", ["id", "reasoning_effort"]),
    ):
        assert methods[name]["handler"] == "native:agent", name
        assert methods[name]["inputSchema"]["required"] == required, name
        assert name not in ORCHESTRATABLE_METHODS

    permissions = methods["agent_session_permissions_set"]["inputSchema"]["properties"]
    reasoning = methods["agent_session_reasoning_set"]["inputSchema"]["properties"]
    assert permissions["permission_mode"]["enum"] == ["ask", "auto", "full"]
    assert reasoning["reasoning_effort"]["enum"] == ["minimal", "low", "medium", "high", "xhigh", "max"]


def test_agent_profile_optional_fields_accept_legacy_calls_and_validate_bounds():
    import jsonschema

    schema = _catalog()["methods"]["agent_profile_save"]["inputSchema"]
    params = {"name": "Revisor", "instructions": "Revisa documentos"}
    jsonschema.validate(params, schema)
    validator = jsonschema.validators.validator_for(schema)(schema)
    for field, valid, invalid in (
        ("color", ("", "#0E7490", "#aabbCC"), (None, 12, "#fff", "red", "url(https://example.com)", "#0E7490\n")),
        ("proposal_id", ("a" * 64,), (None, "constructor", "a" * 63, "a" * 64 + "\n")),
        ("house_rules", ("", "x" * 2000), (None, [], "x" * 2001)),
        ("tools_deny", ([], ["shell_run"]), (None, "shell_run", [1])),
        ("daily_tokens", (None, 1000, 200000, 100000000), (0, 999, 1500.5, "2000", 100000001)),
        ("max_routines", (None, 1, 10), (0, 11, 1.5, "1")),
        ("routine_min_minutes", (None, 5, 1440), (4, 1441, 5.5, "5")),
    ):
        for value in valid:
            validator.validate({**params, field: value})
        for value in invalid:
            assert not validator.is_valid({**params, field: value}), (field, value)


def test_agent_profile_routing_fields_are_optional_and_bounded():
    import jsonschema

    schema = _catalog()["methods"]["agent_profile_save"]["inputSchema"]
    legacy = {"name": "Revisor", "instructions": "Revisa documentos"}
    model = {"provider": "xai", "model": "grok-4.7"}
    jsonschema.validate({**legacy, "fallback_models": [model] * 3, "internal_model": model}, schema)
    jsonschema.validate({**legacy, "fallback_models": [], "internal_model": None}, schema)
    for extra in ({"fallback_models": [model] * 4}, {"fallback_models": [None]}, {"internal_model": {"provider": "xai"}}):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**legacy, **extra}, schema)


def test_agent_daily_usage_is_read_only_from_renderer():
    import jsonschema

    from backend.core.ipc_catalog import ORCHESTRATABLE_METHODS

    methods = _catalog()["methods"]
    read = methods["agent_usage_list"]
    assert read["idempotent"] and not read.get("internal") and "agent_usage_list" not in ORCHESTRATABLE_METHODS
    jsonschema.validate({}, read["inputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"private": True}, read["inputSchema"])
    write = methods["agent_internal_profile_usage_record"]
    assert write["internal"] and not write.get("idempotent")
    params = {"profile_id": "bot", "routine_id": "", "private": False, "provider": "p", "model": "m",
              "usage": {"input": 5, "cache_read": 4}}
    jsonschema.validate(params, write["inputSchema"])
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({**params, "usage": {"input": 5, "content": "mensaje"}}, write["inputSchema"])
    save = methods["agent_profile_save"]["inputSchema"]
    for limit in (None, 0.01, 1):
        jsonschema.validate({"name": "Bot", "instructions": "", "daily_usd": limit}, save)
    for limit in (0, -1, "1"):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({"name": "Bot", "instructions": "", "daily_usd": limit}, save)


def test_agent_profile_memory_scope_accepts_only_known_scopes():
    import jsonschema

    methods = _catalog()["methods"]
    schema = methods["agent_profile_save"]["inputSchema"]
    params = {"name": "Revisor", "instructions": "Revisa documentos"}
    for scope in ("shared-read", "own", "none"):
        jsonschema.validate({**params, "memory_scope": scope}, schema)
    for scope in (None, "all", 1):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({**params, "memory_scope": scope}, schema)
    context = methods["agent_internal_memory_context"]["inputSchema"]
    jsonschema.validate({"session_id": "s1", "text": "x", "memory_scope": None}, context)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"session_id": "s1", "text": "x", "memory_scope": "all"}, context)


def test_agent_approve_accepts_optional_remember_for_always_allow():
    import jsonschema

    entry = _catalog()["methods"]["agent_approve"]
    assert entry["handler"] == "native:agent"
    schema = entry["inputSchema"]
    assert schema["required"] == ["approval_id"]
    assert schema["properties"]["remember"] == {"type": "boolean"}
    assert schema["properties"]["grant_app"] == {"type": "boolean"}
    jsonschema.validate({"approval_id": "ap-1"}, schema)
    jsonschema.validate({"approval_id": "ap-1", "remember": True}, schema)
    jsonschema.validate({"approval_id": "ap-1", "grant_app": True}, schema)
    for field in ("remember", "grant_app"):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate({"approval_id": "ap-1", field: "true"}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({}, schema)


def test_agent_policy_preview_is_an_optional_renderer_only_read():
    import jsonschema

    from backend.core.ipc_catalog import ORCHESTRATABLE_METHODS

    entry = _catalog()["methods"]["agent_policy_preview"]
    assert entry["handler"] == "native:agent"
    assert entry["idempotent"] and entry["validateNativeInput"]
    assert "agent_policy_preview" not in ORCHESTRATABLE_METHODS
    schema = entry["inputSchema"]
    for mode in ("ask", "auto", "full"):
        jsonschema.validate({"mode": mode}, schema)
    jsonschema.validate({"mode": "full", "sampleActions": ["mail_send"]}, schema)
    for invalid in (
        {"mode": "unknown"},
        {"sampleActions": ["mail_send"]},
        {"mode": "full", "sampleActions": [{"action": "mail_send", "args": {}}]},
        {"mode": "full", "session_id": "s1"},
    ):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate(invalid, schema)


def test_agent_broker_rules_and_undo_have_explicit_contracts():
    methods = _catalog()["methods"]
    rules = methods["agent_session_rules_set"]
    assert rules["handler"] == "native:agent"
    assert rules["inputSchema"]["required"] == ["id"]
    tools = rules["inputSchema"]["properties"]["tool_rules"]["items"]
    assert tools["required"] == ["scope", "target", "level"]
    assert tools["properties"]["scope"]["enum"] == ["tool", "module"]
    assert tools["properties"]["level"]["enum"] == ["always_allow", "auto_review", "needs_approval", "blocked"]
    scoped = rules["inputSchema"]["properties"]["scoped_rules"]["items"]
    assert scoped["required"] == ["scope", "value", "decision"]
    assert scoped["properties"]["scope"]["enum"] == ["path", "command", "domain", "app", "mcp"]
    assert scoped["properties"]["decision"]["enum"] == ["allow", "ask", "deny"]
    assert "required" not in methods["agent_policy_rules_set"]["inputSchema"]
    rule_props = rules["inputSchema"]["properties"]["rules"]["properties"]
    assert rule_props["terminal"]["enum"] == ["ask", "deny"]
    assert rule_props["other"]["enum"] == ["ask", "deny"]
    assert rule_props["mcp"]["enum"] == ["ask", "allow", "deny"]
    assert rule_props["memory"]["enum"] == ["ask", "allow", "deny"]
    assert rule_props["agenda"]["enum"] == ["ask", "allow", "deny"]
    assert set(rule_props).issuperset({"terminal", "files", "desktop", "cloud", "mcp", "documents", "memory", "agenda", "other"})

    undo = methods["agent_effect_undo"]
    assert undo["handler"] == "native:agent"
    assert undo["inputSchema"]["required"] == ["session_id", "call_id"]

    for name in ("agent_internal_effects", "agent_internal_effect_undo"):
        assert methods[name]["handler"] == "backend:agent_internal"
        assert methods[name]["internal"] is True
        assert methods[name]["inputSchema"]["required"]


def test_agent_message_delivery_is_optional():
    from backend.core.ipc_catalog import input_schema_for

    schema = input_schema_for("agent_message_send")
    assert schema["properties"]["delivery"] == {"type": "string", "enum": ["steer"]}
    assert "delivery" not in schema.get("required", [])


def test_agent_methods_have_explicit_schemas_and_internal_refresh_hides_client_secrets(monkeypatch):
    from backend.core.agent import agent_chat
    from backend.core.integrations import connections
    from backend.core.ipc_catalog import ORCHESTRATABLE_METHODS, input_schema_for
    from backend.handlers import integrations

    methods = _catalog()["methods"]
    from backend.core.agent import agent_tools

    for method in (ORCHESTRATABLE_METHODS | set(agent_chat.gated_methods())) - set(agent_tools.SPECS):
        schema = input_schema_for(method)
        assert schema == methods[method]["inputSchema"]
        assert schema["type"] == "object"
        assert set(schema.get("required", [])) <= schema["properties"].keys()
    assert methods["connections_token_refresh"]["internal"] is True
    monkeypatch.setattr(connections, "fresh_tokens", lambda provider: {
        "access_token": "new", "refresh_token": "rotated", "client_id": "private", "client_secret": "secret",
    })
    result = integrations.HANDLERS["connections_token_refresh"]({"provider": "demo"})
    assert result["tokens"]["refresh_token"] == "rotated"
    assert "client_secret" not in result["tokens"] and "client_id" not in result["tokens"]


def test_computer_use_methods_are_internal_and_never_retryable():
    from backend.core.ipc_catalog import IDEMPOTENT_METHODS, ORCHESTRATABLE_METHODS, handler_module_for

    methods = _catalog()["methods"]
    for name in ("computer_use_enumerate", "computer_use_window_state", "computer_use_action"):
        assert methods[name]["handler"] == "backend:computer_use"
        assert methods[name]["internal"] is True
        assert name not in ORCHESTRATABLE_METHODS
    assert handler_module_for("computer_use_action") == "backend.handlers.computer_use"
    assert {"computer_use_enumerate", "computer_use_window_state"} <= IDEMPOTENT_METHODS
    assert "computer_use_action" not in IDEMPOTENT_METHODS
    assert methods["computer_use_action"]["inputSchema"]["properties"]["action"]["enum"] == [
        "click", "type_text", "press_key", "scroll", "drag", "set_value"
    ]


def test_shared_services_resolve_to_their_handlers() -> None:
    from backend.core.ipc_catalog import handler_module_for

    assert handler_module_for("ai_providers_list") == "backend.handlers.integrations"
    assert handler_module_for("connections_token_put") == "backend.handlers.integrations"
    assert handler_module_for("print_pdf") == "backend.handlers.printing"
    assert handler_module_for("printers_list") == "backend.handlers.printing"


def test_catalog_backend_methods_match_handler_registry() -> None:
    from backend.core.ipc_catalog import handler_module_for
    from backend.handlers import _HANDLER_MODULES, HANDLERS

    catalog = _catalog()
    backend_methods = {
        name
        for name, entry in catalog["methods"].items()
        if str(entry.get("handler", "")).startswith("backend:")
    }

    for method in sorted(backend_methods):
        module = handler_module_for(method)
        assert module is not None, f"{method} sin módulo de handler"
        assert module in _HANDLER_MODULES, f"{method} → {module} no está en _HANDLER_MODULES"

    registry_methods = set(HANDLERS.keys())
    assert registry_methods == backend_methods, (
        f"registry vs catalog drift: "
        f"registry_only={sorted(registry_methods - backend_methods)} "
        f"catalog_only={sorted(backend_methods - registry_methods)}"
    )


def test_lane_and_handler_projections() -> None:
    from backend.core.ipc_catalog import HEAVY_METHODS, SYNC_METHODS, handler_module_for, lane_for

    assert lane_for("canvas_export_cmyk_pdf") == "heavy"
    assert lane_for("process_start") == "light"
    assert lane_for("version") == "sync"
    assert lane_for("html_to_pdf") == "light"
    assert lane_for("metodo_inexistente") == "light"

    assert handler_module_for("canvas_get") == "backend.handlers.canvas"
    assert handler_module_for("html_to_pdf") is None

    assert "process_start" not in HEAVY_METHODS
    assert "canvas_export_cmyk_pdf" in HEAVY_METHODS
    assert frozenset({"version", "process_status"}) == SYNC_METHODS
    assert SYNC_METHODS.isdisjoint(HEAVY_METHODS)


@pytest.mark.parametrize(
    "method,expected_ms",
    [
        ("version", 30_000),
        ("db_import", 300_000),
        ("process_start", 900_000),
        ("canvas_export_cmyk_pdf", 900_000),
        ("print_pdf", 900_000),
        ("html_to_pdf", 900_000),
        ("dialog_folder", 300_000),
    ],
)
def test_catalog_timeout_tiers(method: str, expected_ms: int) -> None:
    catalog = _catalog()
    entry = catalog["methods"][method]
    tier = entry.get("timeout", "normal")
    assert catalog["timeouts"][tier] == expected_ms


def test_agent_conversation_tool_selection_contract() -> None:
    methods = _catalog()["methods"]
    entry = methods["agent_tools_set"]
    assert entry["handler"] == "native:agent"
    assert not entry.get("orchestratable")
    assert entry["inputSchema"]["required"] == ["session_id", "names"]
    assert entry["inputSchema"]["properties"]["names"] == {
        "type": ["array", "null"], "items": {"type": "string"}
    }
    assert methods["agent_tools_list"]["inputSchema"]["properties"]["session_id"] == {
        "type": "string"
    }


def test_catalog_full_projection_matches_json() -> None:
    from backend.core.ipc_catalog import (
        IDEMPOTENT_METHODS,
        RAW_OUTPUT_PATH_METHODS,
        allows_raw_output_path,
        file_tokens_for,
        is_idempotent,
        timeout_ms_for,
        write_path_keys_for,
    )

    catalog = _catalog()
    methods = catalog["methods"]
    tiers = set(catalog["timeouts"])
    assert tiers == {"normal", "long", "heavy"}

    for name, entry in methods.items():
        if "fileTokens" in entry:
            assert all(
                isinstance(segments, list) and all(isinstance(s, str) for s in segments)
                for segments in entry["fileTokens"]
            ), f"{name}: fileTokens mal formado"
        if "writePathKeys" in entry:
            assert all(
                isinstance(k, str) for k in entry["writePathKeys"]
            ), f"{name}: writePathKeys mal formado"

        tier = entry.get("timeout", "normal")
        assert tier in tiers, f"{name}: timeout tier desconocido {tier}"
        assert timeout_ms_for(name) == catalog["timeouts"][tier]
        assert is_idempotent(name) == (entry.get("idempotent") is True)
        assert allows_raw_output_path(name) == (entry.get("rawOutputPath") is True)

        expected_tokens = tuple(
            tuple(str(s) for s in segments) for segments in entry.get("fileTokens", [])
        )
        assert file_tokens_for(name) == expected_tokens

        expected_write_keys = frozenset(entry.get("writePathKeys", []))
        assert write_path_keys_for(name) == expected_write_keys

    assert frozenset(
        name for name, entry in methods.items() if entry.get("idempotent") is True
    ) == IDEMPOTENT_METHODS
    assert frozenset(
        name for name, entry in methods.items() if entry.get("rawOutputPath") is True
    ) == RAW_OUTPUT_PATH_METHODS

    assert timeout_ms_for("metodo_inexistente") == catalog["timeouts"]["normal"]
    assert file_tokens_for("version") == ()
    assert write_path_keys_for("process_start") == frozenset({"destino"})
    assert file_tokens_for("canvas_export_cmyk_pdf") == (("localImagePaths", "*"),)
    assert file_tokens_for("print_pdf") == (("pdf_path",),)
    assert not is_idempotent("print_pdf")
    assert is_idempotent("printers_list")


def test_memory_dreaming_methods_are_private_and_the_profile_toggle_is_boolean():
    import jsonschema
    methods = _catalog()["methods"]
    for name in ("agent_internal_memory_promote", "agent_internal_memory_dream_input",
                 "agent_internal_memory_consolidate"):
        assert methods[name]["handler"] == "backend:agent_internal" and methods[name]["internal"] is True
        assert methods[name].get("idempotent", False) is (name == "agent_internal_memory_dream_input")
    schema = methods["agent_profile_save"]["inputSchema"]
    for dreaming in (True, False):
        jsonschema.validate({"name": "Revisor", "instructions": "Revisa documentos", "dreaming": dreaming}, schema)
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate({"name": "Revisor", "instructions": "x", "dreaming": "true"}, schema)
