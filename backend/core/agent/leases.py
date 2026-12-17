from __future__ import annotations

import ctypes
import json
import re
import secrets
import sys
import time
from ctypes import wintypes
from dataclasses import dataclass
from threading import Lock

from backend.core.integrations import vault
from backend.core.integrations.types import JsonObject
from backend.utils.paths import user_data_path

_CREDUI_FLAGS_DO_NOT_PERSIST = 0x00002
_CREDUI_FLAGS_EXCLUDE_CERTIFICATES = 0x00008
_CREDUI_FLAGS_ALWAYS_SHOW_UI = 0x00080
_CREDUI_FLAGS_GENERIC_CREDENTIALS = 0x40000
_CREDUI_FLAGS_KEEP_USERNAME = 0x100000
_ERROR_CANCELLED = 1223

_NAMESPACE = "agent-secrets"
_VAULT_FILE = "vault/agent-secrets.dpapi"
_REDACTED = "[REDACTADO]"
_lock = Lock()
_prompt_lock = Lock()
_HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_HTTP_SCOPE = re.compile(r"(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS) (/[^\s?#\\]{0,1023})", re.ASCII)


@dataclass(frozen=True)
class Lease:
    id: str
    secret_name: str
    host: str
    scope: str
    session_id: str
    run_id: str
    revision: str
    expires_at: int
    deadline: float

    def metadata(self) -> JsonObject:
        return {"id": self.id, "secret_name": self.secret_name, "host": self.host,
                "scope": self.scope, "expires_at": self.expires_at}


_active: dict[str, Lease] = {}


def exact_host(raw: object) -> str:
    if isinstance(raw, str):
        host = raw.strip().lower()
        labels = host.split(".")
        if len(host) <= 253 and len(labels) > 1 and not labels[-1].isdigit() and all(
            _HOST_LABEL.fullmatch(label) for label in labels
        ):
            return host
    raise ValueError("Indica un host exacto, por ejemplo api.ejemplo.com")


def _name(raw: object) -> str:
    if isinstance(raw, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}", raw):
        return raw
    raise ValueError("Usa un nombre como api-produccion, de hasta 80 caracteres")


def _read() -> JsonObject:
    path = user_data_path(_VAULT_FILE)
    try:
        path.stat()
    except FileNotFoundError:
        return {}
    except OSError:
        raise ValueError("No se pudo abrir el almacén de secretos de los Bots") from None
    try:
        payload = vault.open_sealed(_NAMESPACE, path)
        if payload is not None and payload.get("version") == 1 and isinstance(payload.get("secrets"), dict):
            return dict(payload["secrets"])
    except (OSError, ValueError):
        raise ValueError("No se pudo abrir el almacén de secretos de los Bots") from None
    raise ValueError("No se pudo abrir el almacén de secretos de los Bots")


def _write(records: JsonObject) -> None:
    try:
        vault.seal(_NAMESPACE, user_data_path(_VAULT_FILE), {"version": 1, "secrets": records})
    except (OSError, ValueError):
        raise ValueError("No se pudieron guardar los secretos cifrados de los Bots") from None


class _CredUIInfo(ctypes.Structure):
    _fields_ = [
        ("size", wintypes.DWORD),
        ("parent", wintypes.HWND),
        ("message", wintypes.LPCWSTR),
        ("caption", wintypes.LPCWSTR),
        ("banner", wintypes.HBITMAP),
    ]


def _prompt_password(parent: int, name: str, hosts: list[str], replacing: bool) -> str | None:
    if sys.platform != "win32":
        raise ValueError("El diálogo de claves requiere Windows")
    message = f"Introduce el valor de «{name}».\n\nHosts permitidos:\n" + "\n".join(hosts)
    if replacing:
        message += "\n\nSe revocarán los pases vigentes para este secreto."
    if len(message) > 1024:
        raise ValueError("La lista de hosts es demasiado larga para el diálogo")
    title = "Reemplazar secreto" if replacing else "Guardar secreto"
    info = _CredUIInfo(ctypes.sizeof(_CredUIInfo), parent, message, f"Antares · {title}", None)
    username = ctypes.create_unicode_buffer("Antares", 513)
    password = ctypes.create_unicode_buffer(257)
    save = wintypes.BOOL(False)
    prompt = ctypes.WinDLL("credui").CredUIPromptForCredentialsW
    prompt.argtypes = [
        ctypes.POINTER(_CredUIInfo), wintypes.LPCWSTR, ctypes.c_void_p, wintypes.DWORD,
        wintypes.LPWSTR, wintypes.ULONG, wintypes.LPWSTR, wintypes.ULONG,
        ctypes.POINTER(wintypes.BOOL), wintypes.DWORD,
    ]
    prompt.restype = wintypes.DWORD
    flags = (
        _CREDUI_FLAGS_DO_NOT_PERSIST
        | _CREDUI_FLAGS_EXCLUDE_CERTIFICATES
        | _CREDUI_FLAGS_ALWAYS_SHOW_UI
        | _CREDUI_FLAGS_GENERIC_CREDENTIALS
        | _CREDUI_FLAGS_KEEP_USERNAME
    )
    try:
        status = prompt(ctypes.byref(info), "Antares Bots", None, 0, username, len(username),
                        password, len(password), ctypes.byref(save), flags)
        if status == _ERROR_CANCELLED:
            return None
        if status:
            raise ValueError("No se pudo abrir el diálogo de claves de Windows")
        return password.value
    finally:
        ctypes.memset(ctypes.addressof(password), 0, ctypes.sizeof(password))


def prompt_save(raw_name: object, raw_hosts: object, parent: int) -> bool:
    name = _name(raw_name)
    if not isinstance(raw_hosts, list) or not 1 <= len(raw_hosts) <= 16:
        raise ValueError("Indica entre 1 y 16 hosts permitidos")
    hosts = sorted({exact_host(host) for host in raw_hosts})
    if not _prompt_lock.acquire(blocking=False):
        raise ValueError("Ya hay un diálogo de claves abierto")
    try:
        with _lock:
            replacing = name in _read()
        value = _prompt_password(parent, name, hosts, replacing)
        if value is None:
            return False
        if not value or any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("El secreto debe tener un valor sin caracteres de control")
        with _lock:
            records = _read()
            records[name] = {"value": value, "hosts": hosts, "approved_hosts": [], "revision": secrets.token_hex(16)}
            _write(records)
            for handle, lease in list(_active.items()):
                if lease.secret_name == name:
                    del _active[handle]
        return True
    finally:
        _prompt_lock.release()


def _credential(records: JsonObject, name: str, host: str) -> JsonObject:
    record = records.get(name)
    if not isinstance(record, dict) or host not in record.get("hosts", []):
        raise ValueError("Guarda el secreto con este host permitido en la tarjeta del chat")
    return record


def approval_context(raw_name: object, raw_host: object) -> tuple[str, bool]:
    name, host = _name(raw_name), exact_host(raw_host)
    with _lock:
        record = _credential(_read(), name, host)
        return str(record["revision"]), host in record["approved_hosts"]


def approval_intent(method: str, args: JsonObject) -> tuple[JsonObject, JsonObject]:
    if method != "lease_issue":
        return args, {}
    args = issue_params(args)
    revision, _ = approval_context(args["secret_name"], args["host"])
    return args, {"lease_revision": revision}


def approval_metadata(method: str, snapshot: JsonObject) -> JsonObject:
    if method != "lease_issue":
        return {}
    args = snapshot["params"]
    revision, consent = approval_context(args["secret_name"], args["host"])
    return {"lease_consent": consent and revision == snapshot["context"]["lease_revision"]}


def issue_params(args: JsonObject) -> JsonObject:
    scope, ttl = args.get("scope"), args.get("ttl_minutes")
    if not isinstance(scope, str) or not _HTTP_SCOPE.fullmatch(scope) or not scope.isascii():
        raise ValueError("Usa un método y una ruta exactos, por ejemplo GET /v1/me")
    if type(ttl) is not int or not 1 <= ttl <= 60:
        raise ValueError("Indica una caducidad de 1 a 60 minutos")
    if args.keys() != {"secret_name", "host", "scope", "ttl_minutes"}:
        raise ValueError("Envía solo secret_name, host, scope y ttl_minutes")
    return {"secret_name": _name(args.get("secret_name")), "host": exact_host(args.get("host")),
            "scope": scope, "ttl_minutes": ttl}


def _prune() -> None:
    now = time.monotonic()
    for handle, lease in list(_active.items()):
        if lease.deadline <= now:
            del _active[handle]


def issue(session_id: str, run_id: str, args: JsonObject, revision: str, *, manual: bool) -> str:
    args = issue_params(args)
    name, host, scope, ttl = args["secret_name"], args["host"], args["scope"], args["ttl_minutes"]
    if not session_id or not run_id:
        raise ValueError("El pase requiere un encargo activo")
    with _lock:
        records = _read()
        record = _credential(records, name, host)
        if revision != record["revision"]:
            raise ValueError("El secreto cambió. Solicita una nueva aprobación")
        if host not in record["approved_hosts"]:
            if not manual:
                raise ValueError("Se necesita una aprobación manual para este secreto y host")
            record["approved_hosts"].append(host)
            _write(records)
        _prune()
        handle = secrets.token_urlsafe(32)
        _active[handle] = Lease(secrets.token_hex(16), name, host, scope, session_id, run_id, revision,
                                time.time_ns() // 1_000_000 + ttl * 60_000, time.monotonic() + ttl * 60)
        return handle


def redeem(session_id: str, run_id: str, handle: str, host: str, scope: str) -> tuple[str, str]:
    with _lock:
        _prune()
        lease = _active.get(handle)
        if lease is None or (lease.session_id, lease.run_id) != (session_id, run_id):
            raise ValueError("El pase caducó, fue revocado o pertenece a otro encargo")
        if lease.host != exact_host(host) or lease.scope != scope:
            raise ValueError("El destino está fuera del host o alcance del pase")
        record = _credential(_read(), lease.secret_name, lease.host)
        if lease.revision != record["revision"]:
            raise ValueError("El secreto cambió. Solicita un nuevo pase")
        return lease.secret_name, str(record["value"])


def active(session_id: str) -> list[JsonObject]:
    with _lock:
        _prune()
        return [lease.metadata() for lease in _active.values() if lease.session_id == session_id]


def revoke(session_id: str, *, lease_id: str = "", run_id: str = "") -> None:
    with _lock:
        for handle, lease in list(_active.items()):
            if lease.session_id == session_id and (
                (lease_id and lease.id == lease_id) or (run_id and lease.run_id == run_id)
            ):
                del _active[handle]


def redact(result: str) -> str:
    try:
        with _lock:
            values = {record["value"] for record in _read().values() if record["value"]}
    except (OSError, ValueError, TypeError, KeyError):
        return '{"error":"Resultado oculto porque no se pudo comprobar si contiene secretos."}'
    if not values:
        return result
    escaped = {
        json.dumps(value, ensure_ascii=ascii_only)[1:-1]
        for value in values
        for ascii_only in (False, True)
    }
    pattern = re.compile("|".join(re.escape(value) for value in sorted(values | escaped, key=len, reverse=True)))

    def clean(item: object) -> object:
        if isinstance(item, str):
            return pattern.sub(lambda _: _REDACTED, item)
        if isinstance(item, dict):
            return {clean(key): clean(value) for key, value in item.items()}
        if isinstance(item, list):
            return [clean(value) for value in item]
        if type(item) in (int, float) and str(item) in values:
            return _REDACTED
        return item

    try:
        decoded = json.loads(result)
    except ValueError:
        return pattern.sub(lambda _: _REDACTED, result)
    except RecursionError:
        return _REDACTED
    try:
        after = clean(decoded)
        return json.dumps(after, ensure_ascii=True) if after != decoded else result
    except RecursionError:
        return _REDACTED
