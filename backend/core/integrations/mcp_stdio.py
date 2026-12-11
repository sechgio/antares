from __future__ import annotations

import atexit
import contextlib
import hashlib
import json
import os
import queue
import shutil
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import Future
from dataclasses import dataclass, field
from pathlib import Path

from backend.core.integrations import mcp_client
from backend.core.integrations.mcp_client import McpCancelled, McpError, McpUncertain
from backend.core.integrations.mcp_stdio_process import spawn_stdio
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
_APPROVAL_REQUIRED = "Aprueba el comando MCP stdio desde la tarjeta del servidor en Complementos"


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


_IDLE_TIMEOUT_S = 300.0
_MAX_PROCESSES = 6
_MAX_PENDING = 32
_RESTART_DELAY_S = 0.1
_MAX_RESTART_DELAY_S = 5.0
_CANCEL_POLL_S = 0.1
_REAP_POLL_S = 1.0

_Cancel = Callable[[], bool] | None
_ServerKey = str | tuple[str, ...]


def _check_cancelled(cancelled: _Cancel) -> None:
    if cancelled and cancelled():
        raise McpCancelled("La operación MCP se canceló antes del envío")


def _timeout_error() -> McpError:
    return McpError(f"El servidor MCP no respondió en {mcp_client._STDIO_TIMEOUT_S:.0f}s")


def _wait(future: Future[JsonObject], cancelled: _Cancel) -> JsonObject:
    deadline = time.monotonic() + mcp_client._STDIO_TIMEOUT_S
    while True:
        _check_cancelled(cancelled)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise _timeout_error()
        try:
            return future.result(min(_CANCEL_POLL_S, remaining) if cancelled else remaining)
        except TimeoutError:
            continue


@dataclass
class _Pending:
    cancelled: _Cancel
    response: Future[JsonObject] = field(default_factory=Future)
    started: bool = False


class McpStdioSession:
    def __init__(self, executable: str, args: list[str], env: dict[str, str], approved: object) -> None:
        self.config = (executable, tuple(args), env.copy(), approved)
        self.users = 0
        self.idle_since = time.monotonic()
        self.failed_at: float | None = None
        self._lock = threading.Lock()
        self._error: McpError | None = None
        self._ready: Future[JsonObject] = Future()
        self._pending: dict[int, _Pending] = {}
        self._next_id = 1
        self._writes: queue.Queue[tuple[int | None, bytes] | None] = queue.Queue(maxsize=_MAX_PENDING + 2)
        self._proc, self._terminate = spawn_stdio(executable, args, env)
        self._enqueue(mcp_client._init_message())
        self._reader = threading.Thread(target=self._read, name="mcp-stdio-reader", daemon=True)
        self._writer = threading.Thread(target=self._write, name="mcp-stdio-writer", daemon=True)
        self._reader.start()
        self._writer.start()

    def _enqueue(self, message: JsonObject) -> None:
        data = (json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8")
        request_id = message.get("id") if "method" in message else None
        try:
            self._writes.put_nowait((request_id, data))
        except queue.Full:
            raise McpError("El servidor MCP excedió el límite de mensajes pendientes") from None

    def _write(self) -> None:
        assert self._proc.stdin is not None
        try:
            with self._proc.stdin as stream:
                while (item := self._writes.get()) is not None:
                    rpc_id, data = item
                    with self._lock:
                        if self._error is not None:
                            return
                        if rpc_id not in (None, 0):
                            pending = self._pending.get(rpc_id)
                            if pending is None:
                                continue
                            if pending.cancelled and pending.cancelled():
                                pending.response.set_exception(McpCancelled("La operación MCP se canceló antes del envío"))
                                continue
                            pending.started = True
                    stream.write(data)
                    stream.flush()
        except OSError:
            with self._lock:
                self._stop_locked(McpError("El servidor MCP cerró su entrada"), failed=True)

    def _read(self) -> None:
        assert self._proc.stdout is not None
        try:
            with self._proc.stdout as stream:
                while True:
                    line = stream.readline(mcp_client._MAX_RESPONSE_BYTES + 1)
                    if not line:
                        raise McpError("El servidor MCP cerró su salida")
                    if len(line) > mcp_client._MAX_RESPONSE_BYTES:
                        raise McpError("La respuesta del servidor MCP supera el tamaño máximo")
                    if not line.lstrip().startswith(b"{"):
                        continue
                    message = json.loads(line)
                    rpc_id = message.get("id")
                    if type(rpc_id) not in (int, str):
                        continue
                    with self._lock:
                        if self._error is not None:
                            return
                        if "method" in message:
                            self._enqueue({
                                "jsonrpc": "2.0",
                                "id": rpc_id,
                                "error": {"code": -32601, "message": "Method not found"},
                            })
                            continue
                        if type(rpc_id) is not int or not ("result" in message or "error" in message):
                            continue
                        if rpc_id == 0 and not self._ready.done():
                            result = mcp_client._result_of(message)
                            self._enqueue(mcp_client._initialized_notification())
                            self._ready.set_result(result)
                        elif (pending := self._pending.get(rpc_id)) is not None and pending.started:
                            if not pending.response.done():
                                pending.response.set_result(message)
        except Exception as err:
            with self._lock:
                self._stop_locked(McpError(f"Lector stdio MCP falló: {err}"), failed=True)

    def request(self, method: str, params: JsonObject, cancelled: _Cancel = None) -> JsonObject:
        try:
            _wait(self._ready, cancelled)
        except McpCancelled:
            raise
        except McpError as err:
            with self._lock:
                self._stop_locked(err, failed=True)
            raise

        with self._lock:
            _check_cancelled(cancelled)
            if self._error is not None:
                raise self._error
            if len(self._pending) >= _MAX_PENDING:
                raise McpError("El servidor MCP excedió el límite de mensajes pendientes")
            rpc_id = self._next_id
            self._next_id += 1
            self._enqueue(mcp_client._rpc(method, params, rpc_id))
            pending = self._pending[rpc_id] = _Pending(cancelled)

        try:
            response = _wait(pending.response, cancelled)
        except McpError as err:
            with self._lock:
                if not pending.started:
                    self._pending.pop(rpc_id, None)
                    raise
                if isinstance(err, McpCancelled):
                    self._stop_locked(McpError("El proceso MCP se detuvo"), failed=False)
                    raise McpCancelled(
                        "El proceso MCP se detuvo; comprueba los efectos externos antes de repetir"
                    ) from None
                self._stop_locked(err, failed=True)
            if method == "tools/call":
                raise McpUncertain(str(err)) from err
            raise
        finally:
            with self._lock:
                self._pending.pop(rpc_id, None)
        return mcp_client._result_of(response)

    def alive(self) -> bool:
        exited = self._proc.poll() is not None
        if exited:
            self._reader.join(timeout=0.1)
        with self._lock:
            if self._error is None and exited:
                self._stop_locked(McpError("El servidor MCP cerró su salida"), failed=True)
            return self._error is None

    def _stop_locked(self, error: McpError, *, failed: bool) -> None:
        if self._error is not None:
            return
        self._error = error
        if failed:
            self.failed_at = time.monotonic()
        self._terminate()
        with contextlib.suppress(queue.Full):
            self._writes.put_nowait(None)
        if not self._ready.done():
            self._ready.set_exception(error)
        for pending in self._pending.values():
            if not pending.response.done():
                pending.response.set_exception(error)

    def stop(self) -> None:
        with self._lock:
            self._stop_locked(McpError("El proceso MCP se detuvo"), failed=False)

    def join(self) -> None:
        self._proc.wait(timeout=3)
        self._reader.join(timeout=1)
        self._writer.join(timeout=1)


class McpStdioPool:
    def __init__(self) -> None:
        self._changed = threading.Condition()
        self._sessions: dict[_ServerKey, McpStdioSession] = {}
        self._registrations: dict[str, object] = {}
        self._backoff: dict[_ServerKey, tuple[float, float]] = {}
        self._reaper: threading.Thread | None = None
        self._closed = False

    def registration(self, server_id: str) -> object:
        with self._changed:
            return self._registrations.setdefault(server_id, object())

    def is_registered(self, server_id: str, registration: object) -> bool:
        with self._changed:
            return self._registrations.get(server_id) is registration

    def discard(self, server_id: str) -> None:
        with self._changed:
            self._registrations.pop(server_id, None)
            if server_id in self._sessions:
                self._remove(server_id)
            self._backoff.pop(server_id, None)
            self._changed.notify_all()

    def _remove(self, key: _ServerKey) -> None:
        session = self._sessions[key]
        session.stop()
        session.join()
        if session.failed_at is not None:
            self._record_failure(key, session.failed_at)
        del self._sessions[key]
        self._changed.notify_all()

    def _record_failure(self, key: _ServerKey, failed_at: float) -> None:
        previous = self._backoff.get(key)
        delay = min(previous[1] * 2, _MAX_RESTART_DELAY_S) if previous else _RESTART_DELAY_S
        self._backoff[key] = (failed_at + delay, delay)

    def _reap(self) -> None:
        with self._changed:
            while not self._closed:
                now = time.monotonic()
                for key, session in list(self._sessions.items()):
                    idle = not session.users and now - session.idle_since >= _IDLE_TIMEOUT_S
                    if not session.alive() or idle:
                        self._remove(key)
                self._changed.wait(_REAP_POLL_S if self._sessions else None)

    def _acquire(
        self, key: _ServerKey, registration: object | None,
        command: str, args: list[str], env: dict[str, str], approved: object, cancelled: _Cancel,
    ) -> McpStdioSession:
        executable = verify_command(command, args, approved)
        deadline = time.monotonic() + mcp_client._STDIO_TIMEOUT_S
        config = (executable, tuple(args), env.copy(), approved)
        with self._changed:
            while True:
                _check_cancelled(cancelled)
                if self._closed:
                    raise McpError("El proceso MCP se detuvo")
                if isinstance(key, str) and registration is not None and self._registrations.get(key) is not registration:
                    raise McpError("El servidor MCP se desconectó")
                session = self._sessions.get(key)
                if session is not None:
                    if session.config == config and session.alive():
                        session.users += 1
                        return session
                    self._remove(key)
                    if session.config != config:
                        self._backoff.pop(key, None)

                now = time.monotonic()
                retry_at, _ = self._backoff.get(key, (0.0, 0.0))
                if retry_at <= now:
                    if len(self._sessions) >= _MAX_PROCESSES:
                        oldest = min(
                            (candidate for candidate in self._sessions if not self._sessions[candidate].users),
                            key=lambda candidate: self._sessions[candidate].idle_since,
                            default=None,
                        )
                        if oldest is not None:
                            self._remove(oldest)
                    if len(self._sessions) < _MAX_PROCESSES:
                        try:
                            session = McpStdioSession(executable, args, env, approved)
                        except OSError:
                            self._record_failure(key, time.monotonic())
                            raise
                        session.users = 1
                        self._sessions[key] = session
                        if self._reaper is None:
                            self._reaper = threading.Thread(target=self._reap, name="mcp-stdio-reaper", daemon=True)
                            self._reaper.start()
                        self._changed.notify_all()
                        return session
                remaining = deadline - now
                if remaining <= 0:
                    raise _timeout_error()
                if retry_at > now:
                    remaining = min(remaining, retry_at - now)
                self._changed.wait(min(remaining, _CANCEL_POLL_S) if cancelled else remaining)

    @contextlib.contextmanager
    def session(
        self, server_id: str | None, registration: object | None,
        command: str, args: list[str], env: dict[str, str], approved: object, cancelled: _Cancel = None,
    ) -> Iterator[McpStdioSession]:
        key: _ServerKey = server_id if server_id is not None else (command, *args)
        session = self._acquire(key, registration, command, args, env, approved, cancelled)
        completed = False
        try:
            yield session
            completed = True
        finally:
            with self._changed:
                if completed and self._sessions.get(key) is session:
                    self._backoff.pop(key, None)
                session.users -= 1
                session.idle_since = time.monotonic()
                self._changed.notify_all()

    def shutdown(self) -> None:
        with self._changed:
            self._closed = True
            self._changed.notify_all()
            for session in self._sessions.values():
                session.stop()
            for session in self._sessions.values():
                session.join()
            self._sessions.clear()
            self._registrations.clear()
            self._backoff.clear()
        if self._reaper is not None:
            self._reaper.join()


pool = McpStdioPool()
atexit.register(pool.shutdown)
