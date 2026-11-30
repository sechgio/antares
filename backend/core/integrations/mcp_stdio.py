from __future__ import annotations

import contextlib
import json
import queue
import shutil
import subprocess
import threading
import time
from collections.abc import Callable

from backend.core.integrations import mcp_client
from backend.core.integrations.types import JsonObject


def _stdio_session(
    command: str, args: list[str], env: dict[str, str], calls: list[tuple[str, JsonObject | None]],
    cancelled: Callable[[], bool] | None = None,
) -> list[JsonObject]:
    proc = subprocess.Popen(
        [shutil.which(command, path=env.get("PATH")) or command, *args],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=env,
        text=False,
        encoding=None,
    )
    out_queue: queue.Queue[JsonObject | Exception] = queue.Queue(maxsize=32)
    reader_errors: list[Exception] = []

    def reader() -> None:
        assert proc.stdout is not None
        try:
            while True:
                line = proc.stdout.readline(mcp_client._MAX_RESPONSE_BYTES + 1)
                if not line:
                    out_queue.put_nowait(mcp_client.McpError("El servidor MCP cerró su salida"))
                    return
                if len(line) > mcp_client._MAX_RESPONSE_BYTES:
                    raise mcp_client.McpError("La respuesta del servidor MCP supera el tamaño máximo")
                line = line.strip()
                if not line or not line.startswith(b"{"):
                    continue
                message = json.loads(line)
                if not isinstance(message, dict):
                    raise mcp_client.McpError("Respuesta MCP no es un objeto JSON")
                try:
                    out_queue.put_nowait(message)
                except queue.Full:
                    raise mcp_client.McpError("El servidor MCP excedió el límite de mensajes pendientes") from None
        except Exception as err:
            reader_errors.append(err)
            with contextlib.suppress(queue.Full):
                out_queue.put_nowait(err)

    thread = threading.Thread(target=reader, name="mcp-stdio-reader", daemon=True)
    thread.start()

    def send(payload: JsonObject) -> None:
        assert proc.stdin is not None
        proc.stdin.write((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))
        proc.stdin.flush()

    def recv(rpc_id: int) -> JsonObject:
        deadline = time.monotonic() + mcp_client._STDIO_TIMEOUT_S
        try:
            while True:
                if cancelled and cancelled():
                    with contextlib.suppress(Exception):
                        send({"jsonrpc": "2.0", "method": "notifications/cancelled",
                              "params": {"requestId": rpc_id, "reason": "Cancelado por el usuario"}})
                    raise mcp_client.McpCancelled("El proceso MCP se detuvo; comprueba los efectos externos antes de repetir")
                if reader_errors:
                    raise mcp_client.McpError(f"Lector stdio MCP falló: {reader_errors[0]}")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise queue.Empty
                try:
                    msg = out_queue.get(timeout=min(remaining, 0.1) if cancelled else remaining)
                except queue.Empty:
                    continue
                if isinstance(msg, Exception):
                    raise mcp_client.McpError(f"Lector stdio MCP falló: {msg}")
                if msg.get("id") == rpc_id:
                    return msg
        except queue.Empty:
            raise mcp_client.McpError(f"El servidor MCP no respondió en {mcp_client._STDIO_TIMEOUT_S:.0f}s") from None

    try:
        send(mcp_client._init_message())
        mcp_client._result_of(recv(0))
        send(mcp_client._initialized_notification())
        results = []
        rpc_id = 0

        def request(method: str, params: JsonObject | None) -> JsonObject:
            nonlocal rpc_id
            rpc_id += 1
            try:
                send(mcp_client._rpc(method, params, rpc_id=rpc_id))
                response = recv(rpc_id)
            except mcp_client.McpCancelled:
                raise
            except (mcp_client.McpError, OSError) as err:
                if method == "tools/call":
                    raise mcp_client.McpUncertain(str(err)) from err
                raise
            return mcp_client._result_of(response)

        for method, params in calls:
            results.append(mcp_client._tool_pages(lambda page: request("tools/list", page)) if method == "tools/list" else request(method, params))
        return results
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            proc.kill()
            proc.wait(timeout=3)
        thread.join(timeout=1)
