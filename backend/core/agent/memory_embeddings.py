"""Configuración cifrada del proveedor común de recuerdos y conversaciones."""

from __future__ import annotations

import os
from threading import Lock
from urllib.parse import urlsplit

from backend.core.agent import leases
from backend.core.integrations import vault
from backend.core.integrations.types import JsonObject
from backend.utils.paths import user_data_path

_FILE = "vault/agent-embeddings.dpapi"
_NAMESPACE = "agent-embeddings"
_LOCAL = {"localhost", "127.0.0.1", "::1"}
_saving = Lock()


def _validate(provider: str, url: str, model: str) -> None:
    target = urlsplit(url)
    if (not target.hostname or target.username is not None or target.query or target.fragment
            or "\\" in url or any(c.isspace() or ord(c) < 32 for c in url + model)
            or target.port == 0 or not model or len(model) > 128 or len(url) > 512):
        raise ValueError("Indica un modelo y una URL sin credenciales ni parámetros")
    if provider == "local":
        if target.hostname not in _LOCAL or target.scheme not in ("http", "https"):
            raise ValueError("El proveedor local debe usar localhost, 127.0.0.1 o [::1]")
    elif provider != "remote" or target.scheme != "https" or target.hostname in _LOCAL:
        raise ValueError("El proveedor remoto requiere una dirección HTTPS externa")


def configuration() -> JsonObject:
    saved = vault.open_sealed(_NAMESPACE, user_data_path(_FILE))
    if saved is not None:
        if saved.get("version") != 1 or not isinstance(saved.get("enabled"), bool):
            raise ValueError("Versión de configuración de búsqueda semántica no compatible")
        if saved["enabled"] or saved.get("url"):
            _validate(saved["provider"], saved["url"], saved["model"])
        return saved
    url = os.getenv("ANTARES_MEMORY_EMBEDDINGS_URL", "").strip()
    enabled = os.getenv("ANTARES_MEMORY_EMBEDDINGS", "").strip().lower() in {"1", "true", "on"}
    return {"environment": True, "enabled": enabled and url.startswith(("http://", "https://")),
            "provider": "local" if not url or urlsplit(url).hostname in _LOCAL else "remote",
            "url": url, "model": os.getenv("ANTARES_MEMORY_EMBEDDINGS_MODEL", ""),
            "key": os.getenv("ANTARES_MEMORY_EMBEDDINGS_KEY", "")}


def public_settings() -> JsonObject:
    config = configuration()
    url = config["url"]
    target = urlsplit(url)
    if target.username is not None or target.query or target.fragment:
        url = ""
    return {"enabled": config["enabled"], "provider": config["provider"], "url": url,
            "model": config["model"], "has_key": bool(config.get("key")),
            "environment": bool(config.get("environment") and config["enabled"])}


def save(params: JsonObject) -> JsonObject:
    url, model = params["url"].strip(), params["model"].strip()
    provider = params["provider"]
    if params["enabled"]:
        _validate(provider, url, model)
    if not _saving.acquire(blocking=False):
        raise ValueError("Ya se están guardando los ajustes de búsqueda")
    try:
        previous = configuration()
        if not params["enabled"]:
            if previous.get("environment"):
                provider, url, model = "local", "", ""
            else:
                provider, url, model = previous["provider"], previous["url"], previous["model"]
        action = params.get("key_action", "keep") if params["enabled"] else "keep"
        key = previous.get("key", "") if action == "keep" and url and previous["url"] == url else ""
        if action == "replace":
            key = leases._prompt_password(int(params["parent"]), "Búsqueda semántica", [url], False)
            if key is None:
                raise ValueError("Se canceló el guardado de la clave")
            if not key or not key.isascii() or not key.isprintable():
                raise ValueError("Clave no válida")
        vault.seal(_NAMESPACE, user_data_path(_FILE), {
            "version": 1, "enabled": params["enabled"], "provider": provider, "url": url, "model": model, "key": key,
        })
        return public_settings()
    finally:
        _saving.release()
