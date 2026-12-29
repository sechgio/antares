from __future__ import annotations

import ctypes
import os
import sys
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from ctypes import wintypes
from functools import lru_cache
from pathlib import Path
from typing import Any

from backend.core.agent import _desktop_observation, computer_files
from backend.core.agent.cancel import RunCancelled, _CancelEvent
from backend.core.computer_use import driver, input_guard, policy, uia_events
from backend.core.computer_use import win32_input as _wxi
from backend.core.computer_use.desktop_target import Observation, Window
from backend.core.integrations.types import JsonObject

_SETTLE_S = 0.8
_MAX_WINDOWS = 20
_DESKTOP_LOCK = threading.Lock()
_last: Observation | None = None

_POINT = {"type": "integer", "description": "Coordenada en píxeles de la última captura de desktop_observe"}
TOOL_SPECS: list[JsonObject] = [
    {
        "name": "desktop_observe",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · desktop_observe (efecto: requiere aprobación del usuario): captura la pantalla principal y "
            "devuelve las ventanas abiertas y los controles de la ventana activa con sus coordenadas"
        ),
        "inputSchema": {"type": "object", "properties": {
            "elements": {"type": "boolean", "description": "Incluir los controles de la ventana activa (por defecto sí)"},
        }},
    },
    {
        "name": "desktop_click",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · desktop_click (efecto: requiere aprobación del usuario): hace clic en la ventana activa "
            "de la última observación y devuelve el estado nuevo"
        ),
        "inputSchema": {"type": "object", "properties": {
            "x": _POINT, "y": _POINT,
            "button": {"type": "string", "enum": ["left", "right", "middle"]},
            "double": {"type": "boolean", "description": "Doble clic"},
        }, "required": ["x", "y"]},
    },
    {
        "name": "desktop_type",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · desktop_type (efecto: requiere aprobación del usuario): escribe texto en el control con foco "
            "y relee solo ese control"
        ),
        "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]},
    },
    {
        "name": "desktop_key",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · desktop_key (efecto: requiere aprobación del usuario): pulsa teclas o atajos separados por "
            "espacios, p. ej. «ctrl+s», «enter», «alt+f4 tab»"
        ),
        "inputSchema": {"type": "object", "properties": {"keys": {"type": "string"}}, "required": ["keys"]},
    },
    {
        "name": "desktop_scroll",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · desktop_scroll (efecto: requiere aprobación del usuario): desplaza en la ventana activa observada; "
            "amount positivo sube y negativo baja"
        ),
        "inputSchema": {"type": "object", "properties": {
            "x": _POINT, "y": _POINT, "amount": {"type": "integer", "minimum": -20, "maximum": 20},
        }, "required": ["x", "y", "amount"]},
    },
    {
        "name": "desktop_launch",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · desktop_launch (efecto: requiere aprobación del usuario): abre una aplicación de Windows, un "
            "archivo autorizado o una carpeta (p. ej. notepad, calc, explorer) y devuelve el estado nuevo"
        ),
        "inputSchema": {"type": "object", "properties": {
            "target": {"type": "string", "description": "Programa, archivo o carpeta"},
            "args": {"type": "string", "description": "Argumentos de la línea de comandos"},
        }, "required": ["target"]},
    },
    {
        "name": "desktop_focus",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · desktop_focus (efecto: requiere aprobación del usuario): trae al frente la ventana cuyo "
            "título contiene el texto indicado y devuelve el estado nuevo"
        ),
        "inputSchema": {"type": "object", "properties": {"title": {"type": "string"}}, "required": ["title"]},
    },
]

_Input = _wxi.Input
_InputUnion = _wxi.InputUnion
_INPUT_MOUSE, _INPUT_KEYBOARD = _wxi.INPUT_MOUSE, _wxi.INPUT_KEYBOARD
_KEYUP, _UNICODE = _wxi.KEYUP, _wxi.UNICODE
_MOUSE_FLAGS = _wxi.MOUSE_FLAGS
_WHEEL = _wxi.WHEEL
_VK = _wxi.VK
_mouse = _wxi.mouse
_key = _wxi.key
_dpi_lock = threading.Lock()
_dpi_ready = False


@lru_cache(maxsize=1)
def _user32() -> Any:
    if sys.platform != "win32":
        raise ValueError("El control del escritorio solo está disponible en Windows")
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.WindowFromPoint.argtypes = [wintypes.POINT]
    user.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
    user.WindowFromPoint.restype = user.GetAncestor.restype = user.GetForegroundWindow.restype = wintypes.HWND
    return user


def _ensure_dpi() -> None:
    global _dpi_ready
    with _dpi_lock:
        if _dpi_ready:
            return
        try:
            ctypes.WinDLL("shcore").SetProcessDpiAwareness(2)
        except (OSError, AttributeError):
            _user32().SetProcessDPIAware()
        _dpi_ready = True


def _screen() -> tuple[int, int]:
    _ensure_dpi()
    user32 = _user32()
    return int(user32.GetSystemMetrics(0)), int(user32.GetSystemMetrics(1))


def _scale() -> float:
    width, _ = _screen()
    return max(1.0, width / _desktop_observation.SHOT_WIDTH)


def _physical(value: object, label: str) -> int:
    if type(value) is not int or value < 0:
        raise ValueError(f"Indica la coordenada {label}")
    return round(float(value) * _scale())


def _send(*inputs: _Input) -> None:
    array = (_Input * len(inputs))(*inputs)
    sent = _user32().SendInput(len(inputs), array, ctypes.sizeof(_Input))
    _verify_input_count(sent, len(inputs))


def _verify_input_count(sent: int, requested: int) -> None:
    if not sent:
        raise ValueError("Windows bloqueó la entrada simulada (¿hay una ventana de administrador en primer plano?)")
    if sent != requested:
        raise DesktopUncertain("Windows aceptó solo parte de la entrada. Verifica el resultado antes de repetir.")


class DesktopUncertain(policy.DriverRefused):
    active_window_id: str | None = None


def _check(token: _CancelEvent | None, guard: input_guard.InputGuard | None = None) -> None:
    if token is not None and token.cancelled:
        raise RunCancelled()
    if guard and guard.broken:
        raise policy.DriverRefused(input_guard.LEASE_MESSAGE)


@contextmanager
def _input_session(token: _CancelEvent | None, hwnd: int | None = None) -> Iterator[Callable[..., None]]:
    guard = input_guard.InputGuard()
    sent = 0

    def emit(*inputs: _Input) -> None:
        nonlocal sent
        _check(token, guard)
        changed.clear()
        _send(*inputs)
        sent += 1

    guard.begin()
    try:
        with uia_events.watch(hwnd) as changed:
            _check(token, guard)
            yield emit
            _check(token, guard)
            if hwnd:
                _wait_after_input(hwnd, _SETTLE_S, token, changed)
                _check(token, guard)
    except RunCancelled:
        raise
    except Exception as exc:
        if sent:
            raise DesktopUncertain(f"Entrada interrumpida tras {sent} lote(s). Verifica antes de repetir. {exc}") from exc
        raise
    finally:
        guard.end()


def _vk_for(name: str) -> int:
    key = name.strip().lower()
    if key in _VK:
        return _VK[key]
    if len(key) == 1 and (key.isalnum()):
        return ord(key.upper())
    raise ValueError(f"Tecla desconocida: {name}")


def _window_title(user32: Any, hwnd: int) -> str:
    length = user32.GetWindowTextLengthW(hwnd)
    buffer = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value


def _windows(limit: int = _MAX_WINDOWS) -> list[JsonObject]:
    user32 = _user32()
    scale = _scale()
    foreground = user32.GetForegroundWindow()
    found: list[JsonObject] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd: int, _param: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        title = _window_title(user32, hwnd)
        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        if not title or rect.right - rect.left < 40 or rect.bottom - rect.top < 30:
            return True
        found.append({"title": title[:120], "minimized": bool(user32.IsIconic(hwnd)), "active": hwnd == foreground,
                      "x": int(rect.left / scale), "y": int(rect.top / scale),
                      "width": int((rect.right - rect.left) / scale), "height": int((rect.bottom - rect.top) / scale),
                      "_hwnd": int(hwnd)})
        return len(found) < limit

    user32.EnumWindows(visit, 0)
    return found


def _observed_window(root: Path, active: JsonObject | None, expected_hwnd: int | None) -> Window | None:
    window = Window.active(_user32(), root, _screen()) if active else None
    hwnd = window.hwnd if window else None
    if (active and hwnd != active["_hwnd"]) or (expected_hwnd and hwnd != expected_hwnd):
        raise policy.DriverRefused("La ventana activa cambió. Vuelve a observar el escritorio.")
    return window


def _observation_controls(result: JsonObject, active: JsonObject | None, elements: bool, target: str | None) -> None:
    if elements and active:
        _desktop_observation.read_controls(result, active, target, _scale())
    result["note"] = result["note"] if result.get("controls_summary") else "Observación sin coordenadas de controles."


def observe(root: Path, elements: bool = True, *, target: str | None = None, expected_hwnd: int | None = None) -> JsonObject:
    global _last
    _last = None
    windows = _windows()
    active = next((w for w in windows if w["active"]), None)
    window = _observed_window(root, active, expected_hwnd)
    _ensure_dpi()
    shot = _desktop_observation.capture(root)
    result: JsonObject = {
        "screen": {"width": shot["width"], "height": shot["height"]},
        "image": {"path": shot["path"], "mime": shot["mime"]},
        "active_window": active["title"] if active else None,
        "windows": [f"{w['title']}{' (minimizada)' if w['minimized'] else ''}" for w in windows],
        "note": "En controls_summary, cada par (x, y) indica el centro de un control de la ventana activa.",
    }
    _observation_controls(result, active, elements, target)
    if window:
        if Window.active(_user32(), root, _screen()) != window:
            raise policy.DriverRefused("La ventana cambió durante la observación. Vuelve a observar el escritorio.")
        _last = Observation(window, (shot["width"], shot["height"]))
        result["active_window_id"] = _last.window_id
    return computer_files.fit(result, _desktop_observation.OBSERVATION_BUDGET)


def _wait_after_input(hwnd: int | None, delay: float, token: _CancelEvent | None, changed: threading.Event | None = None) -> None:
    deadline = time.monotonic() + delay
    signal = changed or threading.Event()
    while (remaining := deadline - time.monotonic()) > 0:
        _check(token)
        if hwnd and _user32().GetForegroundWindow() != hwnd:
            break
        if signal.wait(min(0.04, remaining)):
            break
    _check(token)


@contextmanager
def _verify_after_input() -> Iterator[None]:
    try:
        yield
    except RunCancelled:
        raise
    except Exception as exc:
        raise DesktopUncertain(f"Se envió la acción pero no se pudo verificar. Vuelve a observar el escritorio. {exc}") from exc


def _settled(root: Path, action: JsonObject, token: _CancelEvent | None = None, *,
             target: str | None = None, hwnd: int | None = None, delay: float = 0,
             expected_hwnd: int | None = None) -> JsonObject:
    with _verify_after_input():
        _wait_after_input(hwnd, delay, token)
        observation = observe(root, target=target, expected_hwnd=expected_hwnd)
        return {**action, "observation": observation}


def _pointer(params: JsonObject, root: Path, inputs: tuple[_Input, ...], token: _CancelEvent | None,
             count: int = 1) -> None:
    observed = _last
    user = _user32()
    if not observed or observed.window != Window.active(user, root, _screen()):
        raise policy.DriverRefused("La ventana o la pantalla cambió. Vuelve a observar con desktop_observe.")
    x, y = _physical(params.get("x"), "x"), _physical(params.get("y"), "y")
    if params["x"] >= observed.size[0] or params["y"] >= observed.size[1]:
        raise policy.DriverRefused("El punto está fuera de la captura.")
    with _input_session(token, observed.window.hwnd) as emit:
        observed.window.check_point(user, x, y, positioned=False)
        if not user.SetCursorPos(x, y):
            raise policy.DriverRefused("Windows no pudo posicionar el cursor.")
        for index in range(count):
            if index:
                time.sleep(0.06)
            if observed.window != Window.active(user, root, _screen()):
                raise policy.DriverRefused("La ventana cambió después de mover el cursor.")
            observed.window.check_point(user, x, y, positioned=True)
            emit(*inputs)


def click(params: JsonObject, root: Path, token: _CancelEvent | None = None) -> JsonObject:
    button = str(params.get("button") or "left")
    if button not in _MOUSE_FLAGS:
        raise ValueError("Botón no válido")
    down, up = _MOUSE_FLAGS[button]
    _pointer(params, root, (_mouse(down), _mouse(up)), token, 2 if params.get("double") is True else 1)
    return _settled(root, {"clicked": {"x": params["x"], "y": params["y"], "button": button}}, token)


def _keyboard_window(root: Path) -> int:
    if _last:
        if _last.window.session != root or Window.active(_user32(), root, _screen()) != _last.window:
            raise policy.DriverRefused("La ventana activa cambió desde la observación.")
        return _last.window.hwnd
    return int(_user32().GetForegroundWindow() or 0)


def type_text(params: JsonObject, root: Path, token: _CancelEvent | None = None) -> JsonObject:
    text = params.get("text")
    if not isinstance(text, str) or not text:
        raise ValueError("Indica el texto")
    if len(text) > 5_000:
        raise ValueError("El texto excede 5000 caracteres")
    user32 = _user32()
    window = _keyboard_window(root)
    target = None
    with _input_session(token) as emit:
        for inputs in _wxi.text_input_batches(text):
            _check(token)
            current = driver.focused_target()
            if not window or user32.GetForegroundWindow() != window:
                raise policy.DriverRefused("La ventana activa cambió durante la escritura. Vuelve a observar el escritorio.")
            if target is not None and target != current:
                raise policy.DriverRefused("El foco cambió de control durante la escritura.")
            target = current
            emit(*inputs)
            time.sleep(0.004)
    return _settled(root, {"typed": len(text)}, token, target=target, expected_hwnd=window, delay=0)


def press(params: JsonObject, root: Path, token: _CancelEvent | None = None) -> JsonObject:
    keys = str(params.get("keys") or "").strip()
    if not keys:
        raise ValueError("Indica las teclas")
    shortcuts = [[_vk_for(part) for part in combo.split("+") if part] for combo in keys.split()]
    if any(not codes for codes in shortcuts):
        raise ValueError("Indica las teclas")
    window = _keyboard_window(root)
    with _input_session(token, window) as emit:
        for codes in shortcuts:
            _check(token)
            driver.focused_target()
            if not window or _user32().GetForegroundWindow() != window:
                raise policy.DriverRefused("La ventana activa cambió durante el atajo.")
            emit(*[_key(code) for code in codes], *[_key(code, up=True) for code in reversed(codes)])
            time.sleep(0.12)
    return _settled(root, {"pressed": keys}, token)


def scroll(params: JsonObject, root: Path, token: _CancelEvent | None = None) -> JsonObject:
    amount = params.get("amount")
    if not isinstance(amount, int) or isinstance(amount, bool) or not amount:
        raise ValueError("Indica cuánto desplazar")
    wheel = _mouse(_WHEEL, ctypes.c_uint32(max(-20, min(20, amount)) * 120).value)
    _pointer(params, root, (wheel,), token)
    return _settled(root, {"scrolled": amount}, token)


def launch(params: JsonObject, root: Path, token: _CancelEvent | None = None) -> JsonObject:
    target = params.get("target")
    if not isinstance(target, str) or not target.strip() or "\x00" in target:
        raise ValueError("Indica qué abrir")
    args = params.get("args")
    if args is not None and not isinstance(args, str):
        raise ValueError("Los argumentos deben ser un texto")
    if not hasattr(os, "startfile"):
        raise ValueError("Abrir aplicaciones solo está disponible en Windows")
    window = _user32().GetForegroundWindow()
    os.startfile(target.strip(), arguments=args or "", cwd=str(root))
    return _settled(root, {"launched": target.strip()}, token, hwnd=window, delay=2.0)


def _matching_window(wanted: str) -> JsonObject:
    exact = []
    partial = []
    for window in _windows(sys.maxsize):
        title = str(window["title"]).casefold()
        if title == wanted:
            exact.append(window)
        elif wanted in title:
            partial.append(window)
    matches = exact or partial
    if not matches:
        raise ValueError("No hay ninguna ventana visible con ese título")
    if len(matches) != 1:
        raise policy.DriverRefused("Varias ventanas coinciden con ese título. Usa cua_list_windows para elegir por window_id.")
    return matches[0]


def focus(params: JsonObject, root: Path, token: _CancelEvent | None = None) -> JsonObject:
    wanted = str(params.get("title") or "").strip().casefold()
    if not wanted:
        raise ValueError("Indica el título de la ventana")
    match = _matching_window(wanted)
    user32 = _user32()
    hwnd = int(match["_hwnd"])
    if user32.GetForegroundWindow() != hwnd:
        with _input_session(token) as emit:
            if user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, 9)
            emit(_key(0x12), _key(0x12, up=True))
            user32.SetForegroundWindow(hwnd)
            deadline = time.monotonic() + _SETTLE_S
            while user32.GetForegroundWindow() != hwnd:
                _check(token)
                if time.monotonic() >= deadline:
                    raise policy.DriverRefused("La ventana solicitada quedó fuera de primer plano. Vuelve a observar el escritorio.")
                time.sleep(0.02)
    return _settled(root, {"focused": match["title"]}, token, expected_hwnd=hwnd, delay=0)


def run(name: str, params: JsonObject, root: Path, token: _CancelEvent | None = None) -> JsonObject:
    while not _DESKTOP_LOCK.acquire(timeout=0.1):
        _check(token)
    observed = _last
    try:
        _check(token)
        if name == "desktop_observe":
            return observe(root, params.get("elements") is not False)
        if name == "desktop_click":
            return click(params, root, token)
        if name == "desktop_type":
            return type_text(params, root, token)
        if name == "desktop_key":
            return press(params, root, token)
        if name == "desktop_scroll":
            return scroll(params, root, token)
        if name == "desktop_launch":
            return launch(params, root, token)
        if name == "desktop_focus":
            return focus(params, root, token)
        raise ValueError(f"Herramienta no disponible para el agente: {name}")
    except DesktopUncertain as exc:
        if observed and observed.window.session == root and name in {"desktop_click", "desktop_scroll", "desktop_key", "desktop_type"}:
            exc.active_window_id = observed.window_id
        raise
    finally:
        _DESKTOP_LOCK.release()
