from __future__ import annotations

import base64
import json
import logging
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

from backend.core.integrations import http_guard, vault
from backend.core.integrations.catalog import load_catalog_providers
from backend.core.integrations.types import JsonObject
from backend.utils.paths import resource_path, user_data_path

logger = logging.getLogger(__name__)

_CATALOG_PATH = resource_path("shared/connections-catalog.json")
_TOKEN_EXPIRY_SKEW_MS = 60_000
_HTTP_TIMEOUT_S = 20.0
_state_lock = threading.RLock()
_generations: dict[str, int] = {}
_refresh_locks: dict[str, threading.Lock] = {}


def load_provider_specs() -> dict[str, JsonObject]:
    return load_catalog_providers(_CATALOG_PATH)


def get_provider(provider: str) -> JsonObject:
    spec = load_provider_specs().get(provider)
    if not isinstance(spec, dict):
        raise ValueError(f"Proveedor de conexión desconocido: {provider}")
    return spec


def _vault_path(provider: str) -> Path:
    safe = "".join(ch for ch in provider if ch.isalnum() or ch in "-_")[:64]
    if not safe:
        raise ValueError("provider inválido")
    return user_data_path(f"connections/{safe}.json")


def put_tokens(provider: str, tokens: JsonObject) -> JsonObject:
    get_provider(provider)
    payload: JsonObject = {
        "access_token": tokens.get("access_token"),
        "refresh_token": tokens.get("refresh_token"),
        "expiry_date": tokens.get("expiry_date"),
        "scope": tokens.get("scope"),
        "account": tokens.get("account"),
        "client_id": tokens.get("client_id"),
        "client_secret": tokens.get("client_secret"),
    }
    for key in ("token_url", "resource"):
        value = tokens.get(key)
        if isinstance(value, str) and value.startswith("https://"):
            payload[key] = value
    with _state_lock:
        vault.seal(provider, _vault_path(provider), payload)
        _generations[provider] = _generations.get(provider, 0) + 1
    return {"stored": True, "provider": provider}


def get_tokens(provider: str) -> JsonObject | None:
    with _state_lock:
        return vault.open_sealed(provider, _vault_path(provider))


def delete_tokens(provider: str) -> JsonObject:
    with _state_lock:
        vault.clear(_vault_path(provider))
        _generations[provider] = _generations.get(provider, 0) + 1
    return {"deleted": True, "provider": provider}


def status(provider: str) -> JsonObject:
    tokens = get_tokens(provider)
    return {
        "provider": provider,
        "connected": bool(tokens and tokens.get("access_token")),
        "expiry_date": (tokens or {}).get("expiry_date"),
        "account": (tokens or {}).get("account"),
    }


def _post_form(url: str, fields: dict[str, str], basic: tuple[str, str] | None) -> JsonObject:
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Antares/connections",
    }
    if basic is not None:
        raw = f"{basic[0]}:{basic[1]}".encode()
        headers["Authorization"] = "Basic " + base64.b64encode(raw).decode("ascii")
    body = urllib.parse.urlencode(fields).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    with http_guard.no_redirect_opener.open(req, timeout=_HTTP_TIMEOUT_S) as res:
        data: JsonObject = json.loads(res.read().decode("utf-8"))
        return data


def _refresh(provider: str, spec: JsonObject, tokens: JsonObject, generation: int) -> JsonObject:
    refresh_token = tokens.get("refresh_token")
    client_id = tokens.get("client_id")
    client_secret = tokens.get("client_secret")
    if not refresh_token or not client_id:
        raise ValueError("reauth_required")
    auth = spec.get("auth") or {}
    # Los conectores MCP descubren su endpoint de token al conectar y lo guardan con los tokens.
    discovered = tokens.get("token_url")
    token_url = discovered if isinstance(discovered, str) and discovered.startswith("https://") else auth.get("token_url")
    if not isinstance(token_url, str) or not token_url:
        raise ValueError("reauth_required")
    fields = {
        "grant_type": "refresh_token",
        "refresh_token": str(refresh_token),
        "client_id": str(client_id),
    }
    basic = None
    if auth.get("token_auth") == "basic" and client_secret:
        basic = (str(client_id), str(client_secret))
    elif client_secret:
        fields["client_secret"] = str(client_secret)
    fields.update({str(key): str(value) for key, value in (auth.get("extra_token") or {}).items()})
    if isinstance(tokens.get("resource"), str) and tokens["resource"]:
        fields["resource"] = str(tokens["resource"])
    data = _post_form(token_url, fields, basic)
    if not isinstance(data, dict) or not data.get("access_token"):
        raise ValueError(f"El proveedor no devolvió access_token al refrescar ({provider})")
    updated = {
        **tokens,
        "access_token": data["access_token"],
        "refresh_token": data.get("refresh_token") or refresh_token,
        "expiry_date": int(time.time() * 1000) + int(data.get("expires_in", 3600)) * 1000,
        "scope": data.get("scope") or tokens.get("scope"),
    }
    with _state_lock:
        if _generations.get(provider, 0) != generation:
            raise ValueError("La conexión cambió durante el refresco")
        vault.seal(provider, _vault_path(provider), updated)
    return updated


def fresh_tokens(provider: str, *, force: bool = False) -> JsonObject:
    get_provider(provider)
    with _state_lock:
        refresh_lock = _refresh_locks.setdefault(provider, threading.Lock())
    with refresh_lock:
        with _state_lock:
            tokens = get_tokens(provider)
            generation = _generations.get(provider, 0)
        if not tokens or not isinstance(tokens.get("access_token"), str) or not tokens["access_token"]:
            raise ValueError(f"Sin conexión activa para {provider}; conéctalo desde Complementos")
        expiry = tokens.get("expiry_date")
        expired = force or (isinstance(expiry, (int, float)) and expiry < time.time() * 1000 + _TOKEN_EXPIRY_SKEW_MS)
        if expired:
            try:
                tokens = _refresh(provider, get_provider(provider), tokens, generation)
            except Exception as err:
                raise ValueError(
                    f"La conexión con {provider} caducó y no se pudo refrescar; reconéctala en Complementos"
                ) from err
        return dict(tokens)
