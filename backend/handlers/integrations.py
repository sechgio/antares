from __future__ import annotations

from backend.core.exceptions import ValidationError
from backend.core.integrations import ai_providers as _ai_providers
from backend.core.integrations import connections as _connections
from backend.core.integrations import mcp_servers as _mcp_servers
from backend.core.integrations.types import JsonObject
from backend.handlers.common import validate_params, with_locale


@with_locale
@validate_params("provider", "tokens")
def _connection_token_put(params: JsonObject) -> JsonObject:
    provider = str(params["provider"])
    tokens = params["tokens"]
    if not isinstance(tokens, dict) or not isinstance(tokens.get("access_token"), str):
        raise ValidationError("tokens debe contener access_token")
    try:
        stored = _connections.put_tokens(provider, dict(tokens))
        _sync_provider_server(provider, connected=True)
        return stored
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


def _sync_provider_server(provider: str, *, connected: bool) -> None:
    """Un complemento con MCP remoto publica sus herramientas al agente solo mientras está conectado."""
    spec = _connections.get_provider(provider)
    mcp = spec.get("mcp") if isinstance(spec.get("mcp"), dict) else None
    if mcp is None or not isinstance(mcp.get("url"), str):
        return
    if connected:
        _mcp_servers.ensure_provider_server(provider, str(spec.get("label") or provider), mcp["url"])
    else:
        _mcp_servers.remove_provider_server(provider)


@with_locale
@validate_params("provider")
def _connection_token_delete(params: JsonObject) -> JsonObject:
    provider = str(params["provider"])
    try:
        deleted = _connections.delete_tokens(provider)
        _sync_provider_server(provider, connected=False)
        return deleted
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("provider")
def _connection_token_refresh(params: JsonObject) -> JsonObject:
    tokens = _connections.fresh_tokens(str(params["provider"]))
    return {"tokens": {key: tokens.get(key) for key in ("access_token", "refresh_token", "expiry_date", "scope", "account")}}


@with_locale
def _ai_providers_list(params: JsonObject) -> JsonObject:
    specs = _ai_providers.load_provider_specs()
    providers: list[JsonObject] = []
    for pid in sorted(specs, key=lambda pid: (bool(specs[pid].get("custom")), pid)):
        spec = specs[pid]
        entry: JsonObject = {
            "id": pid,
            "label": spec.get("label", pid),
            "description": spec.get("description", ""),
            "docs": spec.get("docs", ""),
            "editable_base_url": bool(spec.get("editable_base_url")),
            "default_base_url": spec.get("base_url", ""),
            **_ai_providers.public_state(pid),
        }
        if spec.get("custom"):
            entry["custom"] = True
            entry["api"] = spec.get("api", "")
            entry["capabilities"] = spec.get("capabilities") or {}
        providers.append(entry)
    if params.get("include_invalid") is True:
        for pid in _ai_providers.invalid_custom_providers():
            if pid in specs:
                continue
            providers.append({
                "id": pid,
                "label": "Modelo no válido",
                "description": "No se pudo leer su configuración guardada",
                "docs": "",
                "editable_base_url": False,
                "default_base_url": "",
                "provider": pid,
                "configured": False,
                "has_key": False,
                "key_masked": None,
                "base_url": "",
                "default_model": "",
                "needs_key": False,
                "custom": True,
                "api": "",
                "invalid": True,
            })
    return {"providers": providers}


@with_locale
@validate_params("provider")
def _ai_provider_save(params: JsonObject) -> JsonObject:
    provider = str(params["provider"])
    config: JsonObject = {k: params[k] for k in ("api_key", "base_url", "model") if k in params}
    try:
        _ai_providers.put_config(provider, config)
        return {"provider": _ai_providers.public_state(provider)}
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("provider")
def _ai_provider_delete(params: JsonObject) -> JsonObject:
    try:
        return _ai_providers.delete_config(str(params["provider"]))
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("label", "api", "base_url", "model")
def _ai_provider_custom_save(params: JsonObject) -> JsonObject:
    fields = ("id", "label", "api", "base_url", "model", "api_key", "remove_key", "vision", "reasoning", "context_window")
    try:
        return _ai_providers.upsert_custom({k: params[k] for k in fields if k in params})
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


@with_locale
@validate_params("provider")
def _ai_provider_status(params: JsonObject) -> JsonObject:
    try:
        return {"provider": _ai_providers.status(str(params["provider"]))}
    except ValueError as exc:
        raise ValidationError(str(exc)) from exc


HANDLERS = {
    "connections_token_put": _connection_token_put,
    "connections_token_delete": _connection_token_delete,
    "connections_token_refresh": _connection_token_refresh,
    "ai_providers_list": _ai_providers_list,
    "ai_provider_save": _ai_provider_save,
    "ai_provider_custom_save": _ai_provider_custom_save,
    "ai_provider_delete": _ai_provider_delete,
    "ai_provider_status": _ai_provider_status,
}
