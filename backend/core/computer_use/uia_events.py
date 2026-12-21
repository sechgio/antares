"""Avisos UIA efímeros. Una señal solo adelanta la relectura del escritorio."""

from __future__ import annotations

import ctypes
import logging
import sys
import threading
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from typing import Any, ClassVar

from backend.core.computer_use import driver

_LOG = logging.getLogger(__name__)
_OWNER = threading.Lock()
_REMOVAL_FAILED = threading.Event()
_START_S = 0.20
_STOP_S = 0.05
_MAX_LIFETIME_S = 3.0


def _remove(handler: Any, root: Any, sink: Any) -> None:
    try:
        handler(root, sink)
    except Exception:
        _REMOVAL_FAILED.set()
        raise


@contextmanager
def _handlers(client: Any, module: Any, root: Any, sink: Any) -> Iterator[None]:
    properties = (
        module.UIA_HasKeyboardFocusPropertyId,
        module.UIA_IsEnabledPropertyId,
        module.UIA_ToggleToggleStatePropertyId,
        module.UIA_SelectionItemIsSelectedPropertyId,
        module.UIA_ExpandCollapseExpandCollapseStatePropertyId,
        module.UIA_ScrollVerticalScrollPercentPropertyId,
        module.UIA_ScrollHorizontalScrollPercentPropertyId,
    )
    ids = (ctypes.c_int * len(properties))(*properties)
    with ExitStack() as cleanup:
        client.AddStructureChangedEventHandler(root, module.TreeScope_Subtree, None, sink)
        cleanup.callback(_remove, client.RemoveStructureChangedEventHandler, root, sink)
        client.AddPropertyChangedEventHandlerNativeArray(root, module.TreeScope_Subtree, None, sink, ids, len(ids))
        cleanup.callback(_remove, client.RemovePropertyChangedEventHandler, root, sink)
        yield


def _listen(hwnd: int, change: threading.Event, ready: threading.Event, stop: threading.Event) -> None:
    import comtypes.client

    module = driver.uia_module()

    class Sink(comtypes.COMObject):
        _com_interfaces_: ClassVar[list[Any]] = [
            module.IUIAutomationStructureChangedEventHandler, module.IUIAutomationPropertyChangedEventHandler,
        ]

        def HandleStructureChangedEvent(self, *args: object) -> None:
            if not stop.is_set():
                change.set()

        def HandlePropertyChangedEvent(self, *args: object) -> None:
            if not stop.is_set():
                change.set()

    client = comtypes.client.CreateObject(module.CUIAutomation, interface=module.IUIAutomation, clsctx=comtypes.CLSCTX_INPROC_SERVER)
    root = client.ElementFromHandle(hwnd)
    if stop.is_set():
        return
    with _handlers(client, module, root, Sink()):
        ready.set()
        stop.wait(_MAX_LIFETIME_S)


def _worker(hwnd: int, change: threading.Event, ready: threading.Event, stop: threading.Event) -> None:
    try:
        import comtypes

        comtypes.CoInitializeEx(comtypes.COINIT_MULTITHREADED)
        try:
            _listen(hwnd, change, ready, stop)
        finally:
            comtypes.CoUninitialize()
    except Exception as exc:
        _LOG.warning("No se pudo mantener la suscripción UIA (%s). Se usará la espera limitada.", type(exc).__name__)
    finally:
        stop.set()
        ready.set()
        _OWNER.release()


@contextmanager
def watch(hwnd: int | None) -> Iterator[threading.Event]:
    change = threading.Event()
    # @external(comtypes) El primer import inicializa COM en STA por defecto, incompatible con el MTA del hilo de eventos.
    if not hwnd or "comtypes" not in sys.modules or _REMOVAL_FAILED.is_set() or not _OWNER.acquire(blocking=False):
        yield change
        return
    ready, stop = threading.Event(), threading.Event()
    thread = threading.Thread(target=_worker, args=(hwnd, change, ready, stop), name="desktop-uia-events", daemon=True)
    try:
        thread.start()
    except RuntimeError:
        _OWNER.release()
        _LOG.warning("No se pudo iniciar el hilo de eventos UIA. Se usará la espera limitada.")
        yield change
        return
    try:
        if not ready.wait(_START_S):
            stop.set()
            _LOG.warning("UIA no registró los eventos a tiempo. Se usará la espera limitada.")
        yield change
    finally:
        stop.set()
        thread.join(_STOP_S)
        if thread.is_alive():
            _LOG.warning("El hilo UIA sigue cerrando la suscripción. Se omiten nuevos registros mientras termina.")
