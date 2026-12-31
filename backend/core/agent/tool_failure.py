from __future__ import annotations

import errno
import json
import re
import time
from collections.abc import Callable

from backend.core.agent.cancel import RunCancelled, _CancelEvent
from backend.core.integrations.types import JsonObject

_PERMISSION = re.compile(
    r"no est[áa] autorizad|no tienes permiso|acceso denegado|sin permisos?|requiere una aprobaci[oó]n|"
    r"no puede concederse permisos|solo autoriza lectura|rechaz[oó] esta acci[oó]n|permission denied|access denied", re.I,
)
_MISSING = re.compile(r"no existe|no se encontr[oó] (?:el )?(?:archivo|directorio)|file not found|no such file", re.I)
_TEMPORARY = re.compile(r"timed? out|tiempo de espera agotado|excedi[oó] su tiempo|connection reset|temporarily unavailable", re.I)
_TRANSIENT = {errno.EAGAIN, errno.EBUSY, errno.ECONNRESET, errno.ETIMEDOUT, errno.ENETUNREACH}
_ACTIONS = {
    "permission": "Respeta la denegación. No repitas la acción ni busques otra vía para ejecutarla.",
    "not_found": "Comprueba la ruta o pide adjuntar el recurso. No sustituyas la fuente por datos anteriores.",
    "invalid_input": "Revisa los parámetros y la información disponible antes de continuar.",
    "transient": "Reintenta solo una lectura idempotente autorizada.",
    "uncertain_effect": "No repitas la acción. Relee el destino para comprobar el efecto y comunica lo que quede sin verificar.",
}


def _classify(error: Exception, message: str, writes: bool) -> str:
    if isinstance(error, PermissionError) or _PERMISSION.search(message):
        return "permission"
    if isinstance(error, FileNotFoundError) or _MISSING.search(message):
        return "not_found"
    if isinstance(error, (ConnectionError, TimeoutError)) or getattr(error, "errno", None) in _TRANSIENT or _TEMPORARY.search(message):
        return "uncertain_effect" if writes else "transient"
    if writes and isinstance(error, OSError):
        return "uncertain_effect"
    return "invalid_input"


def describe(error: Exception, *, writes: bool, uncertain: bool) -> JsonObject:
    message = str(error)[:500] or type(error).__name__
    state = getattr(error, "effect_state", None)
    unknown = uncertain or state == "unknown" or getattr(error, "uncertain", False)
    code = "uncertain_effect" if unknown else _classify(error, message, writes)
    next_action = _ACTIONS[code]
    if state == "applied":
        next_action = "La acción ya se aplicó. No la repitas. Verifica el resultado y entrega lo completado."
    elif code == "uncertain_effect":
        state = "unknown"
    elif isinstance(error, ImportError) and code != "permission":
        next_action = "Prueba una alternativa local autorizada sin instalar globalmente. Explica el cambio en una frase."
    return {
        "error": message, "code": code, "effect_state": state if state in ("unknown", "applied") else "none",
        "next_action": next_action, **({"uncertain": True} if state == "unknown" else {}),
    }


def _transient(result: str) -> JsonObject | None:
    if '"transient"' not in result:
        return None
    try:
        data = json.loads(result)
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict) or not data.get("error") or data.get("code") != "transient":
        return None
    return data if data.get("effect_state") == "none" and not data.get("uncertain") else None


def read_once_more(read: Callable[[], str], token: _CancelEvent | None) -> str:
    first = read()
    failure = _transient(first)
    if failure is None or "retry_after_ms" in failure:
        return first
    if token is None:
        time.sleep(0.1)
    elif token.wait(0.1):
        raise RunCancelled()
    second = read()
    repeated = _transient(second)
    if repeated is None:
        return second
    repeated["attempts"] = 2
    repeated["next_action"] = (
        "Usa task_reflect antes de elegir una alternativa autorizada. No repitas la lectura. "
        "Si no hay otra opción, entrega lo comprobado e indica lo que falta."
    )
    return json.dumps(repeated, ensure_ascii=False)
