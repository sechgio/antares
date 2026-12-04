from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"
CONFIG_TOML = REPO_ROOT / "supabase" / "config.toml"

def test_priority_reconciliation_preserves_existing_values_and_scopes_the_check() -> None:
    migration = (MIGRATIONS_DIR / "20261204221500_reconcile_espacios_task_priority.sql").read_text(encoding="utf-8")
    updates = re.findall(r"UPDATE\s+public\.tareas\b[^;]+", migration, flags=re.IGNORECASE)
    assert len(updates) == 1 and re.search(r"WHERE\s+priority\s+IS\s+NULL\s*$", updates[0], flags=re.IGNORECASE)
    assert "conrelid = 'public.tareas'::regclass AND conname = 'tareas_priority_check'" in migration
    assert "CHECK (priority IN ('low', 'normal', 'high', 'urgent')) NOT VALID" in migration
    assert "IF NOT EXISTS (SELECT 1 FROM public.tareas WHERE priority NOT IN" in migration


EXPECTED_PUBLIC_AUTHENTICATED_RPCS = {
    "is_active_user",
    "is_admin",
    "admin_list_users",
    "admin_set_admin",
    "admin_toggle_disabled",
    "admin_delete_user",
    "canvas_append_document_version",
    "canvas_push_document_lww",
    "canvas_push_document_lww_v2",
    "canvas_delete_document_lww_v2",
    "seed_default_board_columns",
    "team_list_members",
}

EXPECTED_PRIVATE_AUTHENTICATED_FNS = {
    "is_active_user",
    "is_admin",
    "admin_list_users",
    "admin_set_admin",
    "admin_toggle_disabled",
    "admin_delete_user",
    "canvas_append_document_version",
    "canvas_push_document_lww",
    "canvas_push_document_lww_v2",
    "canvas_delete_document_lww_v2",
    "seed_default_board_columns",
    "team_list_members",
}

EXPECTED_SERVICE_ROLE_ONLY_RPCS = {
    "canvas_reconcile_storage_usage",
    "canvas_maintenance",
    "canvas_validate_legacy_storage_batch",
}

EXPECTED_PUBLICATION_TABLES = {
    "espacios",
    "proyectos",
    "tareas",
    "tarea_comments",
    "tarea_activity",
    "board_columns",
    "user_profiles",
}

EXPECTED_CANVAS_DOCUMENT_TRIGGERS = {
    "canvas_documents_lww_trigger",
    "canvas_documents_snapshot_trigger",
    "canvas_documents_preserve_created_by",
    "canvas_documents_force_attribution",
    "canvas_documents_content_hash_trigger",
    "canvas_documents_storage_guard_trigger",
}

COLLAB_INVARIANTS_SQL = (
    MIGRATIONS_DIR / "20261112000000_collab_update_invariants.sql"
).read_text(encoding="utf-8").lower()


def _split_statements(sql: str) -> list[str]:
    statements: list[str] = []
    buf: list[str] = []
    in_dollar = False
    in_comment = False
    i = 0
    while i < len(sql):
        if in_comment:
            if sql[i] == "\n":
                in_comment = False
            i += 1
            continue
        if not in_dollar and sql.startswith("--", i):
            in_comment = True
            i += 2
            continue
        if sql.startswith("$$", i):
            in_dollar = not in_dollar
            buf.append("$$")
            i += 2
            continue
        if sql[i] == ";" and not in_dollar:
            statements.append("".join(buf))
            buf = []
        else:
            buf.append(sql[i])
        i += 1
    tail = "".join(buf).strip()
    if tail:
        statements.append(tail)
    return statements


def _normalize_signature(args: str) -> tuple[str, ...]:
    types: list[str] = []
    for raw in args.split(","):
        part = raw.strip()
        if not part:
            continue
        part = re.sub(r"\s+DEFAULT\s+.*$", "", part, flags=re.IGNORECASE | re.DOTALL).strip()
        part = re.sub(r"^(?:INOUT|IN|OUT|VARIADIC)\s+", "", part, flags=re.IGNORECASE).strip()
        types.append(part.split()[-1].lower())
    return tuple(types)


def _split_roles(role_list: str) -> set[str]:
    return {r.strip().lower() for r in role_list.split(",") if r.strip()}


def _split_objects(obj_list: str) -> list[str]:
    out = []
    for raw in obj_list.split(","):
        item = raw.strip()
        if item:
            out.append(item.lower())
    return out


@dataclass
class Policy:
    base: str = ""
    expr: str = ""


@dataclass
class SchemaState:
    tables: set[str] = field(default_factory=set)
    dropped_tables: set[str] = field(default_factory=set)
    rls_enabled: set[str] = field(default_factory=set)
    table_grants: dict[str, dict[str, set[str]]] = field(default_factory=dict)
    functions: dict[tuple[str, str, tuple[str, ...]], str] = field(default_factory=dict)
    func_execute: dict[tuple[str, str, tuple[str, ...]], set[str]] = field(default_factory=dict)
    policies: dict[tuple[str, str], Policy] = field(default_factory=dict)
    triggers: set[tuple[str, str]] = field(default_factory=set)
    schema_usage: dict[str, set[str]] = field(default_factory=dict)
    publication: set[str] = field(default_factory=set)
    statements: list[str] = field(default_factory=list)

    def function_names(self, schema: str, role: str) -> set[str]:
        return {
            name
            for (sch, name, _sig), roles in self.func_execute.items()
            if sch == schema and role in roles
        }

    def policies_by_table(self, table: str) -> dict[str, Policy]:
        return {name: pol for (tbl, name), pol in self.policies.items() if tbl == table}


def _apply_statement(state: SchemaState, stmt: str) -> None:
    s = stmt.strip()
    if not s:
        return
    low = s.lower()

    for m in re.finditer(
        r"alter\s+publication\s+supabase_realtime\s+(add|drop)\s+table\s+(?:public\.)?(\w+)",
        low,
    ):
        if m.group(1) == "add":
            state.publication.add(m.group(2))
        else:
            state.publication.discard(m.group(2))

    m = re.match(r"create\s+schema\s+(?:if\s+not\s+exists\s+)?(\w+)", low)
    if m:
        schema = m.group(1)
        state.schema_usage.setdefault(schema, {"public"})
        return

    m = re.match(r"create\s+table\s+(?:if\s+not\s+exists\s+)?(\w+\.\w+)", low)
    if m:
        table = m.group(1)
        state.tables.add(table)
        state.dropped_tables.discard(table)
        state.table_grants.setdefault(table, {})
        return

    m = re.match(r"drop\s+table\s+(?:if\s+exists\s+)?(.+?)(?:\s+cascade)?$", low, re.DOTALL)
    if m:
        for table in _split_objects(m.group(1)):
            state.tables.discard(table)
            state.dropped_tables.add(table)
            state.table_grants.pop(table, None)
            state.rls_enabled.discard(table)
            for key in [k for k in state.policies if k[0] == table]:
                del state.policies[key]
            state.triggers = {t for t in state.triggers if t[0] != table}
        return

    m = re.match(r"alter\s+table\s+(\w+\.\w+)\s+(enable|disable)\s+row\s+level\s+security", low)
    if m:
        if m.group(2) == "enable":
            state.rls_enabled.add(m.group(1))
        else:
            state.rls_enabled.discard(m.group(1))
        return

    m = re.match(r"create\s+(?:or\s+replace\s+)?function\s+(\w+)\.(\w+)\s*\(([^)]*)\)", low)
    if m:
        key = (m.group(1), m.group(2), _normalize_signature(m.group(3)))
        is_replace = bool(re.match(r"create\s+or\s+replace", low))
        if key not in state.functions or not is_replace:
            state.func_execute[key] = {"public"}
        state.functions[key] = s
        return

    m = re.match(r"drop\s+function\s+(?:if\s+exists\s+)?(\w+)\.(\w+)\s*\(([^)]*)\)", low)
    if m:
        key = (m.group(1), m.group(2), _normalize_signature(m.group(3)))
        state.functions.pop(key, None)
        state.func_execute.pop(key, None)
        return

    m = re.match(
        r"grant\s+(.+?)\s+on\s+function\s+(\w+)\.(\w+)\s*\(([^)]*)\)\s+to\s+(.+)",
        low,
        re.DOTALL,
    )
    if m:
        privs, schema, name, args, roles = m.groups()
        key = (schema, name, _normalize_signature(args))
        if re.search(r"\b(execute|all)\b", privs):
            state.func_execute.setdefault(key, set()).update(_split_roles(roles))
        return

    m = re.match(
        r"revoke\s+(.+?)\s+on\s+function\s+(\w+)\.(\w+)\s*\(([^)]*)\)\s+from\s+(.+)",
        low,
        re.DOTALL,
    )
    if m:
        privs, schema, name, args, roles = m.groups()
        key = (schema, name, _normalize_signature(args))
        if re.search(r"\b(execute|all)\b", privs):
            state.func_execute.setdefault(key, set()).difference_update(_split_roles(roles))
        return

    m = re.match(r"grant\s+(.+?)\s+on\s+schema\s+(\w+)\s+to\s+(.+)", low, re.DOTALL)
    if m:
        privs, schema, roles = m.groups()
        if re.search(r"\b(usage|all)\b", privs):
            state.schema_usage.setdefault(schema, set()).update(_split_roles(roles))
        return

    m = re.match(r"revoke\s+(.+?)\s+on\s+schema\s+(\w+)\s+from\s+(.+)", low, re.DOTALL)
    if m:
        privs, schema, roles = m.groups()
        if re.search(r"\b(usage|all)\b", privs):
            state.schema_usage.setdefault(schema, set()).difference_update(_split_roles(roles))
        return

    m = re.match(r"grant\s+(.+?)\s+on\s+(?:table\s+)?(.+?)\s+to\s+(.+)", low, re.DOTALL)
    if m and "on function" not in low and "on schema" not in low:
        privs, obj_list, roles = m.groups()
        priv_set = {"all"} if re.search(r"\ball\b", privs) else set(_split_objects(privs))
        for table in _split_objects(obj_list):
            grants = state.table_grants.setdefault(table, {})
            for role in _split_roles(roles):
                grants.setdefault(role, set()).update(priv_set)
        return

    m = re.match(r"revoke\s+(.+?)\s+on\s+(?:table\s+)?(.+?)\s+from\s+(.+)", low, re.DOTALL)
    if m and "on function" not in low and "on schema" not in low:
        privs, obj_list, roles = m.groups()
        all_privs = bool(re.search(r"\ball\b", privs))
        priv_set = set() if all_privs else set(_split_objects(privs))
        for table in _split_objects(obj_list):
            grants = state.table_grants.setdefault(table, {})
            for role in _split_roles(roles):
                if all_privs:
                    grants[role] = set()
                else:
                    grants.setdefault(role, set()).difference_update(priv_set)
        return

    m = re.match(
        r"create\s+policy\s+\"([^\"]+)\"\s+on\s+(\w+\.\w+)",
        low,
    )
    if m:
        expr_at = re.search(r"\b(?:using|with\s+check)\s*\(", low)
        state.policies[(m.group(2), m.group(1))] = Policy(
            base=low,
            expr=low[expr_at.start() :] if expr_at else "",
        )
        return

    m = re.match(r"alter\s+policy\s+\"([^\"]+)\"\s+on\s+(\w+\.\w+)", low)
    if m:
        key = (m.group(2), m.group(1))
        existing = state.policies.get(key, Policy())
        expr_at = re.search(r"\b(?:using|with\s+check)\s*\(", low)
        state.policies[key] = Policy(
            base=existing.base or low,
            expr=low[expr_at.start() :] if expr_at else existing.expr,
        )
        return

    m = re.match(r"drop\s+policy\s+(?:if\s+exists\s+)?\"([^\"]+)\"\s+on\s+(\w+\.\w+)", low)
    if m:
        state.policies.pop((m.group(2), m.group(1)), None)
        return

    m = re.match(r"create\s+trigger\s+(\w+).+?\bon\s+(\w+\.\w+)", low, re.DOTALL)
    if m:
        state.triggers.add((m.group(2), m.group(1)))
        return

    m = re.match(r"drop\s+trigger\s+(?:if\s+exists\s+)?(\w+)\s+on\s+(\w+\.\w+)", low)
    if m:
        state.triggers.discard((m.group(2), m.group(1)))
        return


def build_state() -> SchemaState:
    state = SchemaState()
    files = sorted(MIGRATIONS_DIR.glob("*.sql"), key=lambda p: p.name)
    assert files, "no migration files found"
    for path in files:
        for stmt in _split_statements(path.read_text(encoding="utf-8")):
            state.statements.append(stmt)
            _apply_statement(state, stmt)
    return state


STATE = build_state()


def test_every_public_table_has_rls_enabled() -> None:
    public_tables = {t for t in STATE.tables if t.startswith("public.")}
    missing = public_tables - STATE.rls_enabled
    assert not missing, f"tablas public.* sin RLS: {sorted(missing)}"


def test_no_execute_for_public_or_anon_on_any_function() -> None:
    offenders = {
        f"{sch}.{name}({','.join(sig)})"
        for (sch, name, sig), roles in STATE.func_execute.items()
        if roles & {"public", "anon"}
    }
    assert not offenders, f"funciones ejecutables por PUBLIC/anon: {sorted(offenders)}"


def test_no_table_privileges_for_public_or_anon() -> None:
    offenders = {
        f"{table}:{role}"
        for table, grants in STATE.table_grants.items()
        for role, privs in grants.items()
        if role in {"public", "anon"} and privs
    }
    assert not offenders, f"privilegios de tabla para PUBLIC/anon: {sorted(offenders)}"


def test_authenticated_rpc_surface_is_exact() -> None:
    assert STATE.function_names("public", "authenticated") == EXPECTED_PUBLIC_AUTHENTICATED_RPCS
    assert STATE.function_names("private", "authenticated") == EXPECTED_PRIVATE_AUTHENTICATED_FNS


def test_service_role_surface_is_exact() -> None:
    expected = EXPECTED_PUBLIC_AUTHENTICATED_RPCS | EXPECTED_SERVICE_ROLE_ONLY_RPCS
    assert STATE.function_names("public", "service_role") == expected


def test_service_role_only_functions_gate_on_jwt_role() -> None:
    for (schema, name, _sig), text in STATE.functions.items():
        if schema != "public" or name not in EXPECTED_SERVICE_ROLE_ONLY_RPCS:
            continue
        assert "request.jwt.claim.role" in text or "auth.role()" in text, (
            f"{name} debe verificar el claim service_role además del GRANT"
        )


def test_every_security_definer_function_sets_search_path() -> None:
    offenders = {
        f"{sch}.{name}({','.join(sig)})"
        for (sch, name, sig), text in STATE.functions.items()
        if "security definer" in text.lower() and "set search_path" not in text.lower()
    }
    assert not offenders, f"SECURITY DEFINER sin SET search_path: {sorted(offenders)}"


def test_client_rpc_names_exist_as_public_functions() -> None:
    public_names = {name for (sch, name, _sig) in STATE.functions if sch == "public"}
    missing = EXPECTED_PUBLIC_AUTHENTICATED_RPCS - public_names
    assert not missing, f"RPCs que el cliente invoca pero no existen: {sorted(missing)}"


def test_no_tautological_policies() -> None:
    offenders = {
        f"{table}:{name}"
        for (table, name), pol in STATE.policies.items()
        if re.search(r"using\s*\(\s*true\s*\)", pol.expr)
        or re.search(r"with\s+check\s*\(\s*true\s*\)", pol.expr)
    }
    assert not offenders, f"políticas USING/CHECK (true): {sorted(offenders)}"


def test_policies_do_not_depend_on_public_auth_helpers() -> None:
    offenders = {
        f"{table}:{name}"
        for (table, name), pol in STATE.policies.items()
        if "public.is_active_user()" in pol.expr or "public.is_admin()" in pol.expr
    }
    assert not offenders, (
        f"políticas que dependen de helpers públicos en vez de private.*: {sorted(offenders)}"
    )


def test_user_profiles_has_no_insert_or_delete_policy() -> None:
    offenders = set()
    for (table, name), pol in STATE.policies.items():
        if table != "public.user_profiles":
            continue
        if re.search(r"for\s+(insert|delete|all)\b", pol.base):
            offenders.add(name)
    assert not offenders, f"políticas de escritura indebidas en user_profiles: {sorted(offenders)}"


def test_canvas_documents_has_no_client_delete() -> None:
    for (table, name), pol in STATE.policies.items():
        if table != "public.canvas_documents":
            continue
        assert not re.search(r"for\s+(delete|all)\b", pol.base), (
            f"política {name} permite DELETE en canvas_documents"
        )
    grants = STATE.table_grants.get("public.canvas_documents", {})
    assert "delete" not in grants.get("authenticated", set()) and "all" not in grants.get(
        "authenticated", set()
    ), "authenticated no debe tener DELETE en canvas_documents"


def test_canvas_document_versions_not_writable_by_clients() -> None:
    grants = STATE.table_grants.get("public.canvas_document_versions", {})
    client_privs = grants.get("authenticated", set())
    assert not (client_privs & {"insert", "update", "delete", "all"}), (
        "authenticated solo puede SELECT en canvas_document_versions"
    )


def test_realtime_policies_stay_scoped_to_canvas_topics() -> None:
    rt = [
        (name, pol)
        for (table, name), pol in STATE.policies.items()
        if table == "realtime.messages"
    ]
    assert rt, "faltan políticas de autorización en realtime.messages"
    for name, pol in rt:
        assert "canvas-document:" in pol.expr, f"{name} no limita el topic canvas-document:*"
        assert "canvas_documents" in pol.expr, f"{name} no ancla el documento en canvas_documents"
        assert "private.is_active_user()" in pol.expr, (
            f"{name} no exige usuario activo vía helper privado"
        )
    bases = {name: pol.base for name, pol in rt}
    assert "for select" in bases["canvas_realtime_receive"]
    assert "for insert" in bases["canvas_realtime_send"]
    pols = dict(rt)

    saved = pols.get("canvas_realtime_document_saved_send")
    assert saved is not None, "falta la política document_saved de autoridad de escritura"
    assert "broadcast" in saved.expr and "event" in saved.expr, (
        "document_saved debe filtrar extension broadcast y su evento"
    )
    assert "created_by" in saved.expr and "is_admin" in saved.expr, (
        "document_saved exige creador del documento o admin (autoridad de escritura)"
    )
    presence = pols.get("canvas_realtime_send")
    assert presence is not None
    assert "'presence'" in presence.expr, "el canal de presencia no puede publicar broadcast"


def test_realtime_publication_membership_is_exact() -> None:
    assert STATE.publication == EXPECTED_PUBLICATION_TABLES


def test_canvas_guard_triggers_exist() -> None:
    doc_triggers = {name for (table, name) in STATE.triggers if table == "public.canvas_documents"}
    missing = EXPECTED_CANVAS_DOCUMENT_TRIGGERS - doc_triggers
    assert not missing, f"triggers de guarda ausentes en canvas_documents: {sorted(missing)}"


def test_user_profiles_privilege_guard_trigger_exists() -> None:
    assert ("public.user_profiles", "user_profiles_guard_privilege_columns") in STATE.triggers


def test_board_columns_system_delete_guard_exists() -> None:
    assert ("public.board_columns", "board_columns_prevent_system_delete") in STATE.triggers


def test_board_columns_system_columns_cannot_be_updated() -> None:
    assert ("public.board_columns", "board_columns_protect_system_columns") in STATE.triggers
    definition = STATE.functions[("public", "board_columns_protect_system_columns", ())].lower()
    assert "old.is_system" in definition, "el guard de UPDATE debe reaccionar a filas de sistema"


def test_board_columns_authenticated_insert_cannot_persist_system_flag() -> None:
    assert ("public.board_columns", "board_columns_force_client_columns_non_system") in STATE.triggers
    assert re.search(
        r"create\s+trigger\s+board_columns_force_client_columns_non_system\s+"
        r"before\s+insert\s+or\s+update\s+on\s+public\.board_columns",
        COLLAB_INVARIANTS_SQL,
    ), "el guard de is_system debe ejecutarse antes del INSERT/UPDATE"

    definition = STATE.functions[("public", "board_columns_force_client_columns_non_system", ())].lower()
    assert re.search(
        r"new\.is_system\s+and\s+current_user\s*=\s*'authenticated'",
        definition,
    ), "solo el INSERT directo de authenticated pierde el flag de sistema"
    assert "new.is_system := false" in definition
    assert "auth.role()" not in definition, (
        "auth.role() seguiría siendo authenticated dentro del seed SECURITY DEFINER"
    )

    seed = STATE.functions[("private", "seed_default_board_columns", ("uuid",))].lower()
    assert "security definer" in seed, "el seed legítimo debe salir del rol authenticated"


def test_canvas_documents_force_attribution_covers_update() -> None:
    assert re.search(
        r"create\s+trigger\s+canvas_documents_force_attribution\s+"
        r"before\s+insert\s+or\s+update\s+on\s+public\.canvas_documents",
        COLLAB_INVARIANTS_SQL,
    ), "el guard debe ejecutarse tanto en INSERT como en UPDATE"

    definition = STATE.functions[("public", "canvas_documents_force_attribution", ())].lower()
    assert "new.updated_at" in definition
    assert "clock_timestamp()" in definition
    assert "interval '5 minutes'" in definition
    assert "raise exception" in definition
    assert "v_uid := auth.uid()" in definition
    assert "tg_op = 'insert'" in definition
    assert "new.created_by := v_uid" in definition
    assert "new.updated_by := v_uid" in definition


def test_destructive_writes_are_authority_scoped() -> None:
    for table in ("public.espacios", "public.proyectos", "public.tareas"):
        policies = STATE.policies_by_table(table)
        assert not [name for name, pol in policies.items() if re.search(r"for\s+all\b", pol.base)], (
            f"{table} ya no debe tener política FOR ALL de equipo"
        )
        deletes = [pol for name, pol in policies.items() if re.search(r"for\s+delete\b", pol.base)]
        assert deletes, f"{table} exige política de DELETE acotada"
        for pol in deletes:
            assert "private.is_admin()" in pol.expr and "auth.uid()" in pol.expr, (
                f"{table}: el DELETE exige creador o administrador"
            )
        writes = [pol for name, pol in policies.items() if re.search(r"for\s+(update|insert)\b", pol.base)]
        assert writes, f"{table} conserva escritura de equipo"
        for pol in writes:
            assert "private.is_active_user()" in pol.expr


def test_canvas_documents_update_policy_is_owner_scoped() -> None:
    policies = STATE.policies_by_table("public.canvas_documents")
    updates = [pol for name, pol in policies.items() if re.search(r"for\s+update\b", pol.base)]
    assert updates, "canvas_documents exige política de UPDATE"
    for pol in updates:
        assert "created_by = (select auth.uid())" in pol.expr, (
            "el UPDATE de canvas_documents exige creador o administrador"
        )
        assert "private.is_active_user()" in pol.expr


def test_canvas_version_append_rpc_is_owner_scoped() -> None:
    definition = STATE.functions[("private", "canvas_append_document_version", ("uuid", "jsonb"))].lower()
    assert "from public.canvas_documents" in definition, "busca el documento antes de anexar"
    assert "is distinct from auth.uid()" in definition and "private.is_admin()" in definition, (
        "anexar versiones exige creador o administrador"
    )


def test_canvas_version_append_rpc_reuses_pruning_and_dedup_helper() -> None:
    definition = STATE.functions[("private", "canvas_append_document_version", ("uuid", "jsonb"))].lower()
    assert "return private.canvas_record_document_version" in definition
    assert "insert into public.canvas_document_versions" not in definition
    assert "private.canvas_assert_document_within_limit" in definition
    assert "nullif(p_document->>'updatedat', '')" in definition, (
        "la deduplicación debe usar la marca lógica del documento, no un now() por reintento"
    )


def test_canvas_lww_rejects_client_clocks_in_the_future() -> None:
    push = STATE.functions[("private", "canvas_push_document_lww_v2", ("jsonb", "timestamptz", "boolean"))].lower()
    assert "interval '5 minutes'" in push and "clock_timestamp()" in push, (
        "el push LWW rechaza timestamps futuros del cliente"
    )
    assert "v_existing_created_by is distinct from v_uid" in push, (
        "el push LWW no escribe documentos ajenos"
    )
    dele = STATE.functions[("private", "canvas_delete_document_lww_v2", ("uuid", "timestamptz"))].lower()
    assert "interval '5 minutes'" in dele and "clock_timestamp()" in dele, (
        "el borrado LWW rechaza timestamps futuros del cliente"
    )
    assert "v_existing_created_by is distinct from v_uid" in dele, (
        "el borrado LWW no elimina documentos ajenos"
    )


def test_private_schema_usage_is_not_public() -> None:
    usage = STATE.schema_usage.get("private", set())
    assert "public" not in usage and "anon" not in usage, (
        "el schema private no debe ser usable por PUBLIC/anon"
    )


def test_config_toml_exposes_only_public_schema() -> None:
    config = CONFIG_TOML.read_text(encoding="utf-8")
    m = re.search(r"(?m)^\s*schemas\s*=\s*\[(.*?)\]", config)
    assert m, "config.toml debe fijar [api].schemas"
    exposed = {s.strip().strip('"').strip("'") for s in m.group(1).split(",") if s.strip()}
    assert exposed == {"public"}, f"schemas expuestos por PostgREST: {sorted(exposed)}"


def test_active_user_requires_an_existing_enabled_profile() -> None:
    definition = STATE.functions[("private", "is_active_user", ())].lower()
    pattern = (
        r"select\s+exists\s*\(\s*select\s+1\s+from\s+public\.user_profiles\s+"
        r"where\s+user_id\s*=\s*auth\.uid\(\)\s+and\s+is_disabled\s*=\s*false"
    )
    assert re.search(
        pattern,
        definition,
    ), "private.is_active_user debe denegar JWT cuyo perfil fue eliminado o deshabilitado"


def test_deleted_profile_realtime_event_can_be_filtered_by_user_id() -> None:
    migrations = "\n".join(
        path.read_text(encoding="utf-8") for path in sorted(MIGRATIONS_DIR.glob("*.sql"))
    )
    assert re.search(
        r"alter\s+table\s+public\.user_profiles\s+replica\s+identity\s+full\s*;",
        migrations,
        re.IGNORECASE,
    ), "DELETE de user_profiles necesita REPLICA IDENTITY FULL para soportar el filtro realtime por usuario"


def test_espacios_task_activity_migration_invariants() -> None:
    migrations = {p.name: p.read_text(encoding="utf-8") for p in MIGRATIONS_DIR.glob("*.sql")}
    priority = migrations["20260915191815_espacios_tarea_priority.sql"].lower()
    feature = migrations["20260915191816_espacios_task_activity_and_my_tasks.sql"].lower()

    assert re.search(
        r"alter table public\.tareas add column (if not exists )?priority text", priority
    ), "falta la columna priority pendiente de T01"
    assert re.search(r"check \(length\(btrim\(body\)\) > 0\)", feature), (
        "tarea_comments debe rechazar comentarios vacíos"
    )
    assert re.search(r"create index idx_tarea_comments_tarea_created", feature), (
        "falta índice de comentarios por tarea y fecha"
    )
    assert re.search(r"create index idx_tarea_activity_tarea_created", feature), (
        "falta índice de actividad por tarea y fecha"
    )
    assert re.search(
        r"grant select, insert, update, delete on table public\.tarea_comments to authenticated",
        feature,
    ), "grants de comentarios deben limitarse a authenticated"
    assert re.search(r"grant select on table public\.tarea_activity to authenticated", feature), (
        "tarea_activity debe ser solo lectura para clientes"
    )
    assert re.search(r"revoke all on table public\.tarea_activity from anon, authenticated", feature), (
        "la manipulación de actividad debe quedar revocada"
    )
    assert re.search(r"security definer", feature), (
        "el trigger de actividad debe usar privilegios acotados"
    )
    assert re.search(r"is distinct from", feature), (
        "el trigger debe comparar cambios campo a campo"
    )
    assert re.search(
        r"create view public\.mis_tareas[\s\S]*security_invoker\s*=\s*true", feature
    ), "mis_tareas debe respetar RLS del llamador"
    assert re.search(
        r"create view public\.mis_tareas_origenes[\s\S]*security_invoker\s*=\s*true", feature
    ), "mis_tareas_origenes debe respetar RLS del llamador"
    assert re.search(r"t\.assignee_id\s*=\s*\(select auth\.uid\(\)\)", feature), (
        "la vista solo debe devolver tareas propias"
    )
    assert re.search(r"author_id uuid references auth\.users\(id\) on delete set null", feature), (
        "los comentarios deben conservarse al borrar un usuario"
    )
    assert re.search(r"author_name text not null", feature), (
        "los comentarios deben guardar una etiqueta legible del autor"
    )
