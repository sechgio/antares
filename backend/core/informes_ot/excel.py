from __future__ import annotations

import atexit
import ctypes
import logging
from collections.abc import Callable
from concurrent.futures import Future
from ctypes import wintypes
from pathlib import Path
from queue import Empty, Queue
from threading import Lock, Thread
from types import ModuleType
from typing import Protocol

import psutil

from backend.core.exceptions import AntaresBaseException
from backend.utils.windows_job import attach_kill_job

logger = logging.getLogger(__name__)

_Request = tuple[Path, Path] | None
_Task = tuple[_Request, Future[None]] | None


class _Book(Protocol):
    def ExportAsFixedFormat(self, kind: int, path: str) -> None: ...
    def Close(self, save: bool) -> None: ...


class _Books(Protocol):
    def Open(self, path: str, update_links: int, read_only: bool) -> _Book: ...


class _Excel(Protocol):
    Hwnd: int
    Visible: bool
    UserControl: bool
    DisplayAlerts: bool
    AutomationSecurity: int
    EnableEvents: bool
    ScreenUpdating: bool
    Workbooks: _Books

    def Quit(self) -> None: ...


# @external(COM) Excel puede devolver un HRESULT con signo o el error de Win32 subyacente.
_RPC_UNAVAILABLE = {1722, 1726, 1727, 0x800706BA, 0x800706BE, 0x800706BF}
_SERVER_DISCONNECTED = {0x80010108, 0x80010007, 0x80010012, 0x80080005}
_EXCEL_BUSY = {0x80010001, 0x8001010A, 0x800AC472}
_TRANSIENT = _RPC_UNAVAILABLE | _SERVER_DISCONNECTED | _EXCEL_BUSY


def _transient(exc: Exception) -> bool:
    code = getattr(exc, "hresult", None) or getattr(exc, "winerror", 0) or 0
    # @external(comtypes) Al buscar un atributo, lazybind puede ocultar un COMError tras un AttributeError.
    return isinstance(exc, AttributeError) or code & 0xFFFFFFFF in _TRANSIENT


def _window_pid(hwnd: int) -> int:
    owner = wintypes.DWORD()
    if not hwnd or not ctypes.windll.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner)) or not owner.value:
        raise OSError("No se pudo identificar la ventana de Excel")
    return owner.value


def _private_pid(app: _Excel, existing: set[int]) -> int:
    pid = _window_pid(app.Hwnd)
    # @external(Windows) KILL_ON_JOB_CLOSE cerraría también las sesiones de Excel del usuario vinculadas al mismo job.
    if pid in existing or app.Visible or app.UserControl:
        raise AntaresBaseException("Excel no creó una sesión privada para Informes OT")
    return pid


class _Session:
    def __init__(self) -> None:
        self.app: _Excel | None = None
        self._release: Callable[[], None] | None = None

    def _start(self, comtypes: ModuleType) -> _Excel:
        existing = set(psutil.pids())
        app: _Excel = comtypes.client.CreateObject("Excel.Application", dynamic=True)
        pid = _private_pid(app, existing)
        self.app = app

        def verify_owner() -> None:
            self.app = None
            if _private_pid(app, existing) != pid:
                raise OSError("Cambió la instancia de Excel durante el inicio")
            self.app = app

        self._release = attach_kill_job(pid, verify_owner=verify_owner, include_children=False)
        app.DisplayAlerts = False
        app.AutomationSecurity = 3
        app.EnableEvents = False
        app.ScreenUpdating = False
        return app

    def close(self) -> None:
        app, self.app = self.app, None
        release, self._release = self._release, None
        if app is not None:
            try:
                app.Quit()
            except Exception as exc:
                logger.warning("No se pudo cerrar la sesión de Excel de Informes OT (%s)", type(exc).__name__)
            finally:
                del app
                if release is not None:
                    release()

    def _print(self, app: _Excel, path: Path, output: Path) -> None:
        book = app.Workbooks.Open(str(path.resolve()), 0, True)
        try:
            book.ExportAsFixedFormat(0, str(output.resolve()))
        except Exception:
            try:
                book.Close(False)
            except Exception as exc:
                logger.warning("Excel no pudo cerrar el libro tras el error de impresión (%s)", type(exc).__name__)
            raise
        book.Close(False)

    def execute(self, comtypes: ModuleType, request: _Request) -> None:
        for attempt in range(2):
            stage = "iniciar Excel"
            try:
                app = self.app if self.app is not None else self._start(comtypes)
                if request is not None:
                    stage = "generar el PDF con Excel"
                    path, output = request
                    self._print(app, path, output)
                return
            except (comtypes.COMError, OSError, AttributeError) as exc:
                self.close()
                if attempt or not _transient(exc):
                    raise AntaresBaseException(
                        f"No se pudo {stage}. Comprueba que Excel esté disponible o exporta solo XLSX.",
                        category="RENDERING_ERROR",
                    ) from exc
                logger.warning(
                    "Se reintentará la operación de Informes OT en otra sesión de Excel (%s)", type(exc).__name__
                )
                if request is not None:
                    request[1].unlink(missing_ok=True)


class ExcelWorker:
    # @external(COM) Los objetos de Excel deben usarse en el hilo STA que los creó.
    idle_seconds = 4.0

    def __init__(self) -> None:
        self._lock = Lock()
        self._thread: Thread | None = None
        self._queue: Queue[_Task] = Queue()

    def warm_up(self) -> None:
        if self._thread is None:
            self.submit()

    def submit(self, request: _Request = None) -> None:
        result: Future[None] = Future()
        with self._lock:
            if self._thread is None:
                try:
                    import comtypes.client
                except ImportError as exc:
                    raise AntaresBaseException("El PDF requiere Microsoft Excel para Windows") from exc
                thread = Thread(target=self._serve, args=(comtypes, self._queue), name="informes-ot-excel", daemon=True)
                thread.start()
                self._thread = thread
                atexit.register(self.shutdown)
            self._queue.put((request, result))
        result.result()

    def shutdown(self) -> None:
        with self._lock:
            if self._thread is not None:
                self._queue.put(None)
                self._thread.join(timeout=5)
                if self._thread.is_alive():
                    logger.warning("Excel no completó el cierre en cinco segundos.")
                    self._queue = Queue()
                self._thread = None
                atexit.unregister(self.shutdown)

    def _serve(self, comtypes: ModuleType, tasks: Queue[_Task]) -> None:
        session = _Session()
        initialized = False
        try:
            while True:
                try:
                    task = tasks.get(timeout=self.idle_seconds if session.app is not None else None)
                except Empty:
                    session.close()
                    continue
                if task is None:
                    return
                request, result = task
                try:
                    if not initialized:
                        comtypes.CoInitialize()
                        initialized = True
                    session.execute(comtypes, request)
                except Exception as exc:
                    session.close()
                    result.set_exception(exc)
                else:
                    result.set_result(None)
        finally:
            session.close()
            if initialized:
                comtypes.CoUninitialize()


worker = ExcelWorker()
