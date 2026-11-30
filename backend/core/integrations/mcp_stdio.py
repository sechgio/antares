from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path

from backend.core.integrations.types import JsonObject

_SHELLS = {"cmd", "powershell", "pwsh", "sh", "bash", "zsh", "fish", "dash", "wsl"}
_BATCH_SUFFIXES = {".bat", ".cmd"}
_SCRIPT_SUFFIXES = _BATCH_SUFFIXES | {
    ".cjs", ".com", ".exe", ".jar", ".js", ".jsx", ".lua", ".mjs", ".pl", ".ps1", ".psm1",
    ".py", ".pyw", ".pyz", ".rb", ".sh", ".ts", ".tsx",
}
_RUNTIME_KEYS = {
    "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP", "USERPROFILE",
    "HOME", "APPDATA", "LOCALAPPDATA", "LANG", "LC_ALL", "LC_CTYPE", "NODE_EXTRA_CA_CERTS",
}
_APPROVAL_REQUIRED = "Aprueba el comando MCP stdio desde «Ver herramientas» en Complementos"


class StdioApprovalRequired(ValueError):
    pass


def declared_env(secrets: JsonObject) -> dict[str, str]:
    env: dict[str, str] = {}
    system_root = os.environ.get("SYSTEMROOT") if os.name == "nt" else None
    for key, value in (secrets.get("env") or {}).items():
        runtime_key = key.upper()
        if runtime_key not in _RUNTIME_KEYS:
            env[key] = str(value)
        elif runtime_key == "SYSTEMROOT" and system_root and os.path.normcase(str(value)) == os.path.normcase(system_root):
            env["SystemRoot"] = system_root
    return env


def _is_local_path(path: Path) -> bool:
    return not path.drive.startswith("\\\\") and (os.name != "nt" or ":" not in path.name)


def _fingerprint(path: Path) -> dict[str, str]:
    resolved = path.resolve(strict=True)
    if not _is_local_path(resolved) or not resolved.is_file():
        raise ValueError("El comando MCP stdio requiere archivos locales")
    with resolved.open("rb") as stream:
        return {"path": str(resolved), "sha256": hashlib.file_digest(stream, "sha256").hexdigest()}


def inspect_command(command: str, args: list[str]) -> JsonObject:
    try:
        if not command or not _is_local_path(Path(command)):
            raise ValueError("El servidor MCP stdio requiere un comando local")
        executable = shutil.which(command)
        if not executable:
            raise ValueError("No se encontró el ejecutable MCP stdio")
        files = [_fingerprint(Path(executable))]
        for arg in args:
            value = arg.partition("=")[2] if arg.startswith("-") and "=" in arg else arg
            path = Path(value)
            if (path.suffix.lower() in _SCRIPT_SUFFIXES or (not path.suffix and path.parent != Path("."))) and (
                _is_local_path(path) and path.is_file()
            ):
                files.append(_fingerprint(path))
    except (OSError, RuntimeError):
        raise ValueError("No se pudieron verificar los archivos del comando MCP stdio") from None
    resolved = Path(files[0]["path"])
    shell = (
        resolved.stem.lower() in _SHELLS
        or Path(command).stem.lower() in _SHELLS
        or resolved.suffix.lower() in _BATCH_SUFFIXES
    )
    identity = {"command": command, "args": args, "files": files, "shell": shell}
    receipt = hashlib.sha256(json.dumps(identity, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
    return {**identity, "receipt": receipt}


def verify_command(command: str, args: list[str], approved: object) -> str:
    if not isinstance(approved, dict):
        raise StdioApprovalRequired(_APPROVAL_REQUIRED)
    try:
        current = inspect_command(command, args)
    except ValueError:
        raise StdioApprovalRequired(_APPROVAL_REQUIRED) from None
    if current != approved:
        raise StdioApprovalRequired(f"El comando o sus archivos cambiaron. {_APPROVAL_REQUIRED}")
    return str(current["files"][0]["path"])
