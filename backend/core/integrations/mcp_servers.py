from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import re
import threading
import time
import unicodedata
import urllib.parse
from collections.abc import Callable
from pathlib import Path
from typing import TypeVar

from backend.core.integrations import connections, connector_states, http_guard, mcp_client, mcp_stdio, vault
from backend.core.integrations.mcp_stdio import declared_env as _stdio_env
from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import atomic_write_json
from backend.utils.paths import user_data_path

_lock = threading.RLock()
_TOOLS_TTL_S = 300.0
_tools_cache: dict[str, tuple[float, list[JsonObject]]] = {}
_tools_status: dict[str, JsonObject] = {}
_tools_refreshing: set[str] = set()
_CATALOG_EPOCH = hashlib.sha256(f"{time.time_ns()}:{id(_tools_cache)}".encode()).hexdigest()

_ID_RE = re.compile(r"[^a-z0-9_-]+")
_TOOL_NAME_RE = re.compile(r"[^a-zA-Z0-9_-]+")
MAX_SERVERS = 20
_MAX_SECRET_CHARS = 4000

_T = TypeVar("_T")


def _servers_path() -> Path:
    return user_data_path("mcp_servers.json")


def _secrets_path(server_id: str) -> Path:
    return user_data_path(f"mcp/{server_id}-secrets.json")


def _slug(name: str) -> str:
    slug = _ID_RE.sub("-", name.lower()).strip("-")
    return slug[:48] or "servidor"


def _is_loopback_url(url: str) -> bool:
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _load() -> list[JsonObject]:
    path = _servers_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except ValueError as exc:
        raise ValueError("No se pudo leer el catálogo de servidores MCP") from exc
    return _parse_servers(data)


def _parse_servers(data: object) -> list[JsonObject]:
    servers = data.get("servers") if isinstance(data, dict) and set(data) == {"servers"} else None
    if not isinstance(servers, list) or any(not isinstance(s, dict) or not s.get("id") for s in servers):
        raise ValueError("Formato de catálogo de servidores MCP desconocido")
    return servers


def _save(servers: list[JsonObject]) -> None:
    atomic_write_json(_servers_path(), {"servers": servers})


def _read_only(tool: JsonObject) -> bool:
    annotations = tool.get("annotations")
    return isinstance(annotations, dict) and annotations.get("readOnlyHint") is True


def _user_server_count(servers: list[JsonObject]) -> int:
    """Servidores que añadió el usuario; los de complementos conectados no cuentan para el límite."""
    return sum(1 for s in servers if not s.get("provider"))


def _health(server_id: str) -> str:
    status = _tools_status.get(server_id) or {}
    return connector_states.normalize_mcp(
        str(status.get("status") or ""),
        failures=int(status.get("failures") or 0),
        backoff_active=float(status.get("backoff_until") or 0) > time.time(),
    )


def _public(server: JsonObject) -> JsonObject:
    secrets = vault.open_sealed(f"mcp:{server['id']}", _secrets_path(server["id"])) or {}
    public: JsonObject = {
        "id": server["id"],
        "name": server["name"],
        "transport": server["transport"],
        "url": server.get("url", ""),
        "command": server.get("command", ""),
        "args": server.get("args", []),
        "secret_keys": sorted({key for group in ("headers", "env", "oauth") for key in (secrets.get(group) or {})}),
        "tools_count": server.get("tools_count"),
        "disabled_tools": server.get("disabled_tools", []),
        "provider": server.get("provider"),
        "health": _health(str(server["id"])),
    }
    if server.get("oauth"):
        public["oauth"] = server["oauth"]
    return public


def list_servers() -> list[JsonObject]:
    with _lock:
        return [_public(s) for s in _load()]


def get_server(server_id: str) -> JsonObject:
    for s in _load():
        if s.get("id") == server_id:
            return s
    raise ValueError(f"Servidor MCP desconocido: {server_id}")


def add_server(
    name: str,
    transport: str,
    *,
    url: str = "",
    command: str = "",
    args: list[str] | None = None,
    secrets: JsonObject | None = None,
    oauth: JsonObject | None = None,
    stdio_approval: str = "",
) -> JsonObject:
    name = name.strip()
    if not name or len(name) > 80:
        raise ValueError("Nombre de servidor inválido")
    if transport not in ("http", "stdio"):
        raise ValueError("transport debe ser http o stdio")
    if transport == "http":
        url = url.strip()
        if not url.startswith(("http://", "https://")):
            raise ValueError("La URL del servidor debe empezar por http(s)://")
        if url.startswith("http://") and not (_is_loopback_url(url) or http_guard._private_hosts_allowed()):
            raise ValueError(
                "Las URLs http:// envían las credenciales sin cifrar; usa https:// "
                "(http:// solo se admite en localhost)"
            )
    else:
        command = command.strip()
        if not command:
            raise ValueError("El servidor stdio requiere un comando")
    oauth_spec: JsonObject | None = None
    if oauth:
        if transport != "http":
            raise ValueError("OAuth solo está disponible para servidores MCP HTTP")
        token_url = str(oauth.get("token_url") or "").strip()
        client_id = str(oauth.get("client_id") or "").strip()[:256]
        if not token_url.startswith("https://") and not (_is_loopback_url(token_url) or http_guard._private_hosts_allowed()):
            raise ValueError("La URL del endpoint de token debe usar https:// (http:// solo se admite en localhost)")
        if not client_id:
            raise ValueError("OAuth requiere un client_id")
        if "client_secret" in oauth and not isinstance(oauth.get("client_secret"), str):
            raise ValueError("client_secret debe ser un texto")
        scopes_raw = oauth.get("scopes")
        if scopes_raw is not None and (
            not isinstance(scopes_raw, list) or len(scopes_raw) > 16 or any(not isinstance(s, str) for s in scopes_raw)
        ):
            raise ValueError("scopes debe ser una lista de hasta 16 textos")
        oauth_spec = {
            "token_url": token_url[:2048],
            "client_id": client_id,
            "scopes": [str(s).strip() for s in (scopes_raw or []) if str(s).strip()][:16],
        }
    oauth_secret = str((oauth or {}).get("client_secret") or "").strip()[:_MAX_SECRET_CHARS]
    with _lock:
        servers = _load()
        if _user_server_count(servers) >= MAX_SERVERS:
            raise ValueError(f"Máximo {MAX_SERVERS} servidores MCP")
        base = _slug(name)
        server_id = base
        i = 2
        while any(s.get("id") == server_id for s in servers) or _secrets_path(server_id).exists():
            server_id = f"{base}-{i}"
            i += 1
        server: JsonObject = {
            "id": server_id,
            "name": name,
            "transport": transport,
            "url": url,
            "command": command,
            "args": [str(a) for a in (args or [])][:32],
        }
        if oauth_spec:
            server["oauth"] = oauth_spec
        if transport == "stdio" and stdio_approval:
            server["stdio_approval"] = _approved_stdio(server, stdio_approval)
        servers.append(server)
        _save(servers)
        if secrets or oauth_secret:
            flat: dict[str, dict[str, str]] = {}
            for group in ("headers", "env"):
                values = secrets.get(group, {}) if isinstance(secrets, dict) else {}
                if isinstance(values, dict):
                    flat[group] = {
                        str(k): str(v)[:_MAX_SECRET_CHARS] for k, v in list(values.items())[:16] if str(v).strip()
                    }
            if oauth_secret:
                flat["oauth"] = {"client_secret": oauth_secret}
            if any(flat.values()):
                vault.seal(f"mcp:{server_id}", _secrets_path(server_id), flat)
        return _public(server)


def provider_server_id(provider: str) -> str:
    return f"app-{_slug(provider)}"


def ensure_provider_server(provider: str, label: str, url: str) -> JsonObject:
    """Registra el servidor MCP remoto de un complemento conectado; usa los tokens del proveedor."""
    if not url.startswith("https://"):
        raise ValueError("El servidor MCP de un complemento debe usar https://")
    server_id = provider_server_id(provider)
    with _lock:
        servers = _load()
        current = next((s for s in servers if s.get("id") == server_id), None)
        wanted = {"id": server_id, "name": label.strip()[:80] or provider, "transport": "http",
                  "url": url, "command": "", "args": [], "provider": provider}
        if current is None:
            servers.append(wanted)
        elif any(current.get(key) != value for key, value in wanted.items()):
            current.update(wanted)
        else:
            return _public(current)
        _save(servers)
        _tools_cache.pop(server_id, None)
        _tools_status.pop(server_id, None)
        return _public(wanted if current is None else current)


def remove_provider_server(provider: str) -> None:
    server_id = provider_server_id(provider)
    with _lock:
        if any(server.get("id") == server_id for server in _load()):
            remove_server(server_id)


def _clear_server_secrets(server_id: str, servers: list[JsonObject]) -> None:
    try:
        vault.clear(_secrets_path(server_id))
    except OSError as exc:
        _save(servers)
        raise OSError("No se pudieron borrar las credenciales MCP. Vuelve a intentar la eliminación.") from exc


def remove_server(server_id: str) -> JsonObject:
    with _lock:
        servers = _load()
        kept = [s for s in servers if s.get("id") != server_id]
        if len(kept) == len(servers):
            raise ValueError(f"Servidor MCP desconocido: {server_id}")
        _save(kept)
        _tools_cache.pop(server_id, None)
        _tools_status.pop(server_id, None)
        mcp_stdio.pool.discard(server_id)
        _clear_server_secrets(server_id, servers)
    return {"deleted": True, "id": server_id}


def _secrets(server_id: str) -> JsonObject:
    return vault.open_sealed(f"mcp:{server_id}", _secrets_path(server_id)) or {}


def prepare_stdio(command: str, args: list[str], server_id: str = "") -> JsonObject:
    if not server_id:
        return {"approval": mcp_stdio.inspect_command(command.strip(), args[:32])}
    server = get_server(server_id)
    if server["transport"] != "stdio":
        return {}
    approval = mcp_stdio.inspect_command(server["command"], server.get("args") or [])
    return {"approval": approval, "name": server["name"]} if approval != server.get("stdio_approval") else {}


def _approved_stdio(server: JsonObject, receipt: str) -> JsonObject:
    approval = mcp_stdio.inspect_command(server["command"], server.get("args") or [])
    if approval["receipt"] != receipt:
        raise ValueError("El comando MCP stdio cambió durante la confirmación. Vuelve a aprobarlo")
    return approval


def approve_stdio(server_id: str, receipt: str) -> None:
    with _lock:
        servers = _load()
        server = next((item for item in servers if item["id"] == server_id), None)
        if server is None or server["transport"] != "stdio":
            raise ValueError("El servidor MCP stdio se desconectó")
        approval = _approved_stdio(server, receipt)
        if server.get("stdio_approval") != approval:
            server["stdio_approval"] = approval
            _save(servers)
            _tools_cache.pop(server_id, None)
            _tools_status.pop(server_id, None)


def _redact(value: object, secrets: JsonObject) -> object:
    if isinstance(value, dict):
        return {str(_redact(key, secrets)): _redact(child, secrets) for key, child in value.items()}
    if isinstance(value, list):
        return [_redact(child, secrets) for child in value]
    if not isinstance(value, str):
        return value
    for group in ("headers", "env", "oauth"):
        for secret in (secrets.get(group) or {}).values():
            if isinstance(secret, str) and secret:
                value = value.replace(secret, "<REDACTED>")
                if secret.lower().startswith("bearer ") and len(secret[7:]) >= 8:
                    value = value.replace(secret[7:], "<REDACTED>")
                if group == "oauth" and len(secret) >= 8:
                    value = value.replace(secret, "<REDACTED>")
    return value


def _bearer(server: JsonObject, secrets: JsonObject, *, force_token: bool) -> str | None:
    """Token del servidor: el de su complemento conectado o uno OAuth client_credentials si lo declara."""
    provider = server.get("provider")
    if isinstance(provider, str) and provider:
        return str(connections.fresh_tokens(provider, force=force_token)["access_token"])
    oauth = server.get("oauth") or {}
    token_url = oauth.get("token_url")
    client_id = oauth.get("client_id")
    if not (isinstance(token_url, str) and token_url and isinstance(client_id, str) and client_id):
        return None
    return mcp_client.client_credentials_token(
        token_url,
        client_id,
        str((secrets.get("oauth") or {}).get("client_secret") or ""),
        [str(s) for s in oauth.get("scopes") or []],
        force=force_token,
    )


def _http_headers(server: JsonObject, secrets: JsonObject, *, force_token: bool = False) -> dict[str, str]:
    """Cabeceras HTTP del servidor: secretos del usuario más bearer si aplica."""
    headers = {str(k): str(v) for k, v in (secrets.get("headers") or {}).items()}
    token = _bearer(server, secrets, force_token=force_token)
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _forget_token(server: JsonObject) -> bool:
    """Descarta el token rechazado para pedir otro; False si el servidor no usa un token renovable."""
    if server.get("provider"):
        return True
    oauth = server.get("oauth") or {}
    if not (oauth.get("token_url") and oauth.get("client_id")):
        return False
    mcp_client.clear_client_token(str(oauth["token_url"]), str(oauth["client_id"]))
    return True


def _http_with_401_retry(server: JsonObject, secrets: JsonObject, call: Callable[[dict[str, str]], _T]) -> _T:
    """Ejecuta la llamada HTTP; si un token fue rechazado (401), lo renueva una única vez."""
    try:
        return call(_http_headers(server, secrets))
    except mcp_client.McpError as err:
        if "HTTP 401" not in str(err) or not _forget_token(server):
            raise
        return call(_http_headers(server, secrets, force_token=True))


def approval_context(
    server_id: str, advertised_name: str, *, force: bool = False, cancelled: Callable[[], bool] | None = None,
) -> JsonObject:
    server = get_server(server_id)
    try:
        tools = list_tools(server_id, force=force, **({"cancelled": cancelled} if cancelled else {}))
    except (mcp_client.McpCancelled, mcp_stdio.StdioApprovalRequired):
        raise
    except Exception:
        raise ValueError("No se pudo verificar la herramienta MCP; comprueba su conexión antes de aprobar") from None
    real_name = _resolve_tool_name(server_id, advertised_name, advertised=True, cancelled=cancelled)
    tool = next(t for t in tools if t["name"] == real_name)
    if not tool.get("enabled", True):
        raise ValueError("La herramienta MCP está deshabilitada; selecciónala en Complementos")
    config = {k: server.get(k) for k in ("id", "transport", "url", "command", "args", "tool_revision")}
    if server["transport"] == "stdio":
        config["stdio_approval"] = server.get("stdio_approval")
    canonical = json.dumps({"config": config, "tool": tool, "credentials": _secrets(server_id)},
                           sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return {"account": f"MCP: {server['name']}", "server_id": server_id, "server_name": str(server["name"]), "tool": real_name,
            "tool_version": hashlib.sha256(canonical.encode("utf-8")).hexdigest()}


def catalog_tools(server_id: str) -> list[JsonObject]:
    """Herramientas que se anuncian al agente: una caché caducada se sirve mientras se renueva en segundo plano."""
    with _lock:
        cached = _tools_cache.get(server_id)
        if cached and time.time() - cached[0] >= _TOOLS_TTL_S:
            server = get_server(server_id)
            if server["transport"] == "stdio":
                mcp_stdio.verify_command(server["command"], server.get("args") or [], server.get("stdio_approval"))
            if server_id not in _tools_refreshing:
                _tools_refreshing.add(server_id)
                threading.Thread(target=_refresh_catalog, args=(server_id, cached), name="mcp-tools-refresh",
                                 daemon=True).start()
            return [{**tool, "enabled": tool["name"] not in server.get("disabled_tools", [])} for tool in cached[1]]
    return list_tools(server_id)


def catalog_revision() -> str | None:
    """Huella de lo que catalog_tools anunciaría ahora sin ir a la red; None si alguna lista requiere consultarla."""
    now = time.time()
    parts: list[object] = [_CATALOG_EPOCH]
    with _lock:
        for server in _load():
            server_id = str(server["id"])
            cached = _tools_cache.get(server_id)
            if cached and now - cached[0] < _TOOLS_TTL_S:
                if server["transport"] == "stdio":
                    try:
                        mcp_stdio.verify_command(server["command"], server.get("args") or [], server.get("stdio_approval"))
                    except Exception:
                        logging.getLogger(__name__).warning("Se invalidó el catálogo MCP al fallar la verificación del comando.")
                        return None
                parts.append([server, cached[0]])
                continue
            backoff_until = float((_tools_status.get(server_id) or {}).get("backoff_until") or 0)
            if cached or backoff_until <= now:
                return None
            parts.append([server, None, backoff_until])
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode("utf-8")).hexdigest()


def _refresh_catalog(server_id: str, stale: tuple[float, list[JsonObject]]) -> None:
    try:
        list_tools(server_id)
    except Exception:
        with _lock:
            if _tools_cache.get(server_id) is stale:
                _tools_cache.pop(server_id, None)
    finally:
        with _lock:
            _tools_refreshing.discard(server_id)


def list_tools(
    server_id: str, *, force: bool = False, cancelled: Callable[[], bool] | None = None,
) -> list[JsonObject]:
    with _lock:
        server = get_server(server_id)
        cached = _tools_cache.get(server_id)
        if cached and not force and time.time() - cached[0] < _TOOLS_TTL_S:
            if server["transport"] == "stdio":
                mcp_stdio.verify_command(server["command"], server.get("args") or [], server.get("stdio_approval"))
            return [{**tool, "enabled": tool["name"] not in server.get("disabled_tools", [])} for tool in cached[1]]
        secrets = _secrets(server_id)
        registration = mcp_stdio.pool.registration(server_id) if server["transport"] == "stdio" else None
        previous = dict(_tools_status.get(server_id) or {})
    backoff_until = float(previous.get("backoff_until") or 0)
    if not force and backoff_until > time.time():
        raise ValueError(str(previous.get("error") or "El servidor MCP sigue en espera tras fallos repetidos"))
    try:
        if server["transport"] == "http":
            tools = _http_with_401_retry(
                server, secrets, lambda headers: mcp_client.list_tools_http(server["url"], headers),
            )
        else:
            tools = mcp_client.list_tools_stdio(
                server["command"], server.get("args") or [], _stdio_env(secrets),
                approved=server.get("stdio_approval"),
                server_id=server_id, registration=registration, cancelled=cancelled,
            )
    except mcp_client.McpCancelled:
        raise
    except Exception as err:
        with _lock:
            if registration is not None and not mcp_stdio.pool.is_registered(server_id, registration):
                raise ValueError("El servidor MCP se desconectó") from None
            failures = int((_tools_status.get(server_id) or {}).get("failures") or 0) + 1
            wait = connector_states.backoff_seconds(failures)
            _tools_status[server_id] = {"status": "unavailable", "checked_at": int(time.time() * 1000),
                                        "error": str(_redact(str(err), secrets))[:400],
                                        "failures": failures, "backoff_until": time.time() + wait}
        if isinstance(err, mcp_stdio.StdioApprovalRequired):
            raise
        raise ValueError(str(_redact(str(err), secrets))[:400]) from None
    clean = []
    for tool in tools:
        t = _redact(tool, secrets)
        if not isinstance(t, dict) or not t.get("name") or t["name"] != tool.get("name"):
            continue
        clean.append({
            "name": str(t["name"]),
            "description": str(t.get("description") or "")[:300],
            "inputSchema": t.get("inputSchema") if isinstance(t.get("inputSchema"), dict) else {"type": "object", "properties": {}},
            "read_only": _read_only(t),
        })
    with _lock:
        if registration is not None and not mcp_stdio.pool.is_registered(server_id, registration):
            raise ValueError("El servidor MCP se desconectó")
        servers = _load()
        if server["transport"] == "stdio" and not any(
            s["id"] == server_id and s.get("stdio_approval") == server.get("stdio_approval") for s in servers
        ):
            raise ValueError("La aprobación del servidor MCP cambió; vuelve a verificarlo")
        _tools_cache[server_id] = (time.time(), clean)
        _tools_status[server_id] = {"status": "ready", "checked_at": int(time.time() * 1000), "tools_count": len(clean),
                                    "failures": 0, "backoff_until": 0}
        for s in servers:
            if s.get("id") == server_id:
                s["tools_count"] = len(clean)
        _save(servers)
    server = get_server(server_id)
    return [{**tool, "enabled": tool["name"] not in server.get("disabled_tools", [])} for tool in clean]


def _refresh_status(server_id: str) -> None:
    try:
        list_tools(server_id, force=True)
    except Exception:
        with _lock:
            if (_tools_status.get(server_id) or {}).get("status") != "unavailable":
                _tools_status[server_id] = {"status": "unavailable", "error": "No se pudo actualizar el catálogo MCP."}


def server_statuses(*, refresh: bool = False) -> list[JsonObject]:
    result = []
    for server in _load():
        server_id = str(server["id"])
        if refresh:
            _refresh_status(server_id)
        with _lock:
            status = dict(_tools_status.get(server_id) or {"status": "unverified"})
        backoff_until = float(status.get("backoff_until") or 0)
        backoff_active = backoff_until > time.time()
        failures = int(status.get("failures") or 0)
        result.append({"id": server_id, "name": server["name"], **status,
                       "state": connector_states.normalize_mcp(str(status.get("status") or ""),
                                                               failures=failures, backoff_active=backoff_active),
                       "failures": failures,
                       "backoff_until": backoff_until if backoff_active else 0,
                       "backoff_seconds": max(0, int(backoff_until - time.time())) if backoff_active else 0})
    return result


def set_tool_enabled(server_id: str, tool: str, enabled: bool) -> JsonObject:
    tools = list_tools(server_id)
    if not any(item["name"] == tool for item in tools):
        raise ValueError("La herramienta MCP ya no está disponible; vuelve a listar el servidor")
    with _lock:
        servers = _load()
        server = next((s for s in servers if s["id"] == server_id), None)
        if server is None:
            raise ValueError("El servidor MCP se desconectó")
        disabled = set(server.get("disabled_tools") or [])
        if (tool not in disabled) != enabled:
            if enabled:
                disabled.discard(tool)
            else:
                disabled.add(tool)
            server["disabled_tools"] = sorted(disabled)
            server["tool_revision"] = int(server.get("tool_revision") or 0) + 1
            _save(servers)
    return {"name": tool, "enabled": enabled}


def call_tool(
    server_id: str, tool: str, args: JsonObject, *, advertised: bool = False,
    cancelled: Callable[[], bool] | None = None,
    approved_context: JsonObject | None = None,
) -> JsonObject:
    with _lock:
        server = get_server(server_id)
        discovery_cancel = cancelled if server["transport"] == "stdio" else None
        if approved_context is not None and approval_context(
            server_id, tool, force=False, **({"cancelled": discovery_cancel} if discovery_cancel else {}),
        ) != approved_context:
            raise ValueError("La configuración MCP cambió después de aprobar; solicita una nueva aprobación")
        if server["transport"] != "http" and approved_context is None:
            raise ValueError("Herramienta MCP stdio sin contexto de aprobación; vuelve a aprobarla")
        secrets = _secrets(server_id)
        registration = mcp_stdio.pool.registration(server_id) if server["transport"] == "stdio" else None
        tool = _resolve_tool_name(server_id, tool, advertised=advertised, cancelled=discovery_cancel)
        if tool in server.get("disabled_tools", []):
            raise ValueError("La herramienta MCP está deshabilitada; selecciónala en Complementos")
    try:
        if server["transport"] == "http":
            def _call(headers: dict[str, str]) -> JsonObject:
                return mcp_client.call_tool_http(
                    server["url"], headers, tool, args,
                    **({"cancelled": cancelled} if cancelled else {}),
                )

            result = _http_with_401_retry(server, secrets, _call)
        else:
            result = mcp_client.call_tool_stdio(
                server["command"], server.get("args") or [], _stdio_env(secrets), tool, args,
                approved=server.get("stdio_approval"),
                server_id=server_id, registration=registration,
                **({"cancelled": cancelled} if cancelled else {}),
            )
    except mcp_client.McpCancelled:
        raise
    except mcp_client.McpUncertain as err:
        if advertised:
            raise mcp_client.McpUncertain(str(_redact(str(err), secrets))) from None
        raise
    except Exception as err:
        if advertised:
            raise ValueError(_redact(str(err), secrets)) from None
        raise
    if advertised:
        cleaned = _redact(result, secrets)
        if isinstance(cleaned, dict):
            result = cleaned
    return mcp_client.normalize_result(result)


def agent_tool_name(server_id: str, tool: str) -> str:
    """Nombre anunciado al LLM: un function name válido (<=64, [A-Za-z0-9_-])."""
    alias = f"{server_id[:19]}-{hashlib.sha256(server_id.encode()).hexdigest()[:12]}"
    prefix = f"mcp2__{alias}__"
    clean = _TOOL_NAME_RE.sub('-', tool)
    if tool:
        clean = f"{clean[:64 - len(prefix) - 13]}-{hashlib.sha256(tool.encode()).hexdigest()[:12]}"
    return prefix + clean


def _resolve_tool_name(
    server_id: str, name: str, *, advertised: bool = False, cancelled: Callable[[], bool] | None = None,
) -> str:
    try:
        tools = list_tools(server_id, cancelled=cancelled) if cancelled else list_tools(server_id)
    except mcp_client.McpCancelled:
        raise
    except Exception:
        if advertised:
            raise ValueError("No se pudo verificar la herramienta MCP aprobada") from None
        return name
    if not advertised and any(str(tool.get("name") or "") == name for tool in tools):
        return name
    full_name = name if advertised else f"mcp__{server_id}__{name}"
    matches = []
    for t in tools:
        real = str(t.get("name") or "")
        legacy = f"mcp__{server_id}__{_TOOL_NAME_RE.sub('-', real)}"[:64]
        if agent_tool_name(server_id, real) == full_name or legacy == full_name:
            matches.append(real)
    if len(matches) > 1:
        raise ValueError("Nombre MCP ambiguo; vuelve a solicitar la herramienta antes de aprobar")
    if matches:
        return matches[0]
    if advertised:
        raise ValueError("La herramienta MCP aprobada ya no está disponible")
    return name


def _mention_slug(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().casefold()
    return re.sub(r"[\s_]+", "-", folded.strip())


def mentioned_servers(tokens: list[str]) -> list[JsonObject]:
    """Servidores mencionados con @nombre (espacios como guiones) o @id y sus herramientas habilitadas para el agente."""
    wanted = {_mention_slug(token): token for token in tokens}
    found: list[JsonObject] = []
    for server in list_servers():
        server_id = str(server["id"])
        token = wanted.get(_mention_slug(str(server["name"]))) or wanted.get(_mention_slug(server_id))
        if token is None:
            continue
        entry: JsonObject = {"mention": token, "name": str(server["name"]), "tools": [], "error": None}
        try:
            entry["tools"] = [agent_tool_name(server_id, str(tool["name"]))
                              for tool in list_tools(server_id) if tool.get("enabled", True)]
        except Exception:
            entry["error"] = "no responde; revisa su conexión en Complementos"
        found.append(entry)
    return found


def parse_agent_tool(name: str) -> tuple[str, str] | None:
    if name.startswith("mcp2__"):
        for server in list_servers():
            server_id = str(server["id"])
            prefix = agent_tool_name(server_id, "")
            if name.startswith(prefix) and name[len(prefix):]:
                return server_id, name[len(prefix):]
        return None
    if not name.startswith("mcp__"):
        return None
    matches = []
    for server in list_servers():
        prefix = f"mcp__{server['id']}__"
        if name.startswith(prefix) and name[len(prefix):]:
            matches.append((str(server["id"]), name[len(prefix):]))
    if len(matches) > 1:
        raise ValueError("Nombre MCP ambiguo; vuelve a solicitar la herramienta antes de aprobar")
    if matches:
        return matches[0]
    rest = name[5:]
    if "__" not in rest:
        return None
    server_id, tool = rest.split("__", 1)
    if not server_id or not tool:
        return None
    return server_id, tool
