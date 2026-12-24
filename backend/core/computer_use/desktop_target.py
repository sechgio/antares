from __future__ import annotations

import ctypes
import hashlib
import secrets
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from backend.core.computer_use.policy import DriverRefused

_WINDOW_KEY = secrets.token_bytes(32)


@dataclass(frozen=True)
class Window:
    session: Path
    hwnd: int
    pid: int
    screen: tuple[int, int]
    rect: tuple[int, int, int, int]

    @classmethod
    def active(cls, user: Any, session: Path, screen: tuple[int, int]) -> Window:
        hwnd = user.GetForegroundWindow()
        owner = wintypes.DWORD()
        bounds = wintypes.RECT()
        if (not hwnd or not user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
                or not owner.value or not user.GetWindowRect(hwnd, ctypes.byref(bounds))):
            raise DriverRefused("No se pudo comprobar la ventana activa. Vuelve a observar el escritorio.")
        return cls(session, hwnd, owner.value, screen, (bounds.left, bounds.top, bounds.right, bounds.bottom))

    def check_point(self, user: Any, x: int, y: int, *, positioned: bool) -> None:
        hit = user.WindowFromPoint(wintypes.POINT(x, y))
        if not hit or user.GetAncestor(hit, 2) != self.hwnd:
            raise DriverRefused("El punto no pertenece a la ventana observada. Vuelve a observar el escritorio.")
        if positioned:
            cursor = wintypes.POINT()
            if not user.GetCursorPos(ctypes.byref(cursor)) or (cursor.x, cursor.y) != (x, y):
                raise DriverRefused("La posición final del cursor no coincide con el punto solicitado.")


@dataclass(frozen=True)
class Observation:
    window: Window
    size: tuple[int, int]

    @property
    def window_id(self) -> str:
        identity = (self.window.session, self.window.hwnd, self.window.pid)
        return hashlib.blake2b(repr(identity).encode(), key=_WINDOW_KEY, digest_size=12).hexdigest()
