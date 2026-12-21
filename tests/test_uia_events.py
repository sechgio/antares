import ctypes
import os
import queue
import sys
import threading
from ctypes import wintypes
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from backend.core.computer_use import driver, uia_events


@pytest.mark.parametrize("failure", ["registration", "readback", "removal"])
def test_scoped_handlers_release_every_completed_registration(failure, monkeypatch):
    monkeypatch.setattr(uia_events, "_REMOVAL_FAILED", threading.Event())
    client = Mock()
    root, sink = object(), object()
    module = SimpleNamespace(TreeScope_Subtree=7, UIA_HasKeyboardFocusPropertyId=1, UIA_IsEnabledPropertyId=2,
                             UIA_ToggleToggleStatePropertyId=3, UIA_SelectionItemIsSelectedPropertyId=4,
                             UIA_ExpandCollapseExpandCollapseStatePropertyId=5, UIA_ScrollVerticalScrollPercentPropertyId=6,
                             UIA_ScrollHorizontalScrollPercentPropertyId=7)
    if failure == "registration":
        client.AddPropertyChangedEventHandlerNativeArray.side_effect = OSError(failure)
    if failure == "removal":
        client.RemovePropertyChangedEventHandler.side_effect = OSError(failure)
    with pytest.raises(OSError, match=failure), uia_events._handlers(client, module, root, sink):
        if failure == "readback":
            raise OSError(failure)
    client.AddStructureChangedEventHandler.assert_called_once_with(root, 7, None, sink)
    args = client.AddPropertyChangedEventHandlerNativeArray.call_args.args
    assert args[:4] == (root, 7, None, sink)
    assert list(args[4]) == list(range(1, 8))
    client.RemoveStructureChangedEventHandler.assert_called_once_with(root, sink)
    assert uia_events._REMOVAL_FAILED.is_set() == (failure == "removal")
    if failure == "registration":
        client.RemovePropertyChangedEventHandler.assert_not_called()
    else:
        client.RemovePropertyChangedEventHandler.assert_called_once_with(root, sink)


@pytest.mark.parametrize("mode", ["success", "timeout", "unavailable"])
def test_single_bounded_event_thread_and_cleanup(monkeypatch, caplog, mode):
    calls = []
    done = threading.Event()

    def record(operation):
        calls.append((operation, threading.get_ident()))

    def listen(hwnd, change, ready, stop):
        assert hwnd == 8
        record("register")
        if mode == "unavailable":
            raise OSError("contenido reservado")
        if mode == "success":
            change.set()
            ready.set()
        assert stop.wait(2)
        record("unregister")

    def finish():
        record("uninitialize")
        done.set()

    com = SimpleNamespace(CoInitializeEx=lambda flag: record(flag), COINIT_MULTITHREADED=0, CoUninitialize=finish)
    monkeypatch.setitem(sys.modules, "comtypes", com)
    monkeypatch.setattr(uia_events, "_listen", listen)
    monkeypatch.setattr(uia_events, "_START_S", 0.02 if mode == "timeout" else 1.0)
    with uia_events.watch(8) as change:
        assert change.is_set() == (mode == "success")
        if mode == "success":
            with uia_events.watch(9) as another:
                assert not another.is_set()
    assert done.wait(1)
    assert "contenido reservado" not in caplog.text
    assert len({tid for _, tid in calls}) == 1
    assert calls[0][1] != threading.get_ident()
    assert [op for op, _ in calls] == [0, "register"] + ([] if mode == "unavailable" else ["unregister"]) + ["uninitialize"]


def _form(handles, toggle, stop):
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.CreateWindowExW.restype = wintypes.HWND
    form = user.CreateWindowExW(0x08000080, "#32770", "Antares UIA fixture", 0x80000000,
                                -18000, -18000, 180, 80, None, None, None, None)
    try:
        button = user.CreateWindowExW(0, "Button", "Toggle", 0x50000000, 5, 5, 90, 35,
                                     wintypes.HWND(form), None, None, None)
        assert form and button
        user.ShowWindow(wintypes.HWND(form), 4)
        handles.put(form)
        message = wintypes.MSG()
        while not stop.is_set():
            user.MsgWaitForMultipleObjects(0, None, False, 10, 0x04FF)
            while user.PeekMessageW(ctypes.byref(message), None, 0, 0, 1):
                user.TranslateMessage(ctypes.byref(message))
                user.DispatchMessageW(ctypes.byref(message))
            if toggle.is_set():
                toggle.clear()
                user.EnableWindow(wintypes.HWND(button), False)
                user.ShowWindow(wintypes.HWND(button), 0)
                user.NotifyWinEvent(0x8004, wintypes.HWND(form), -4, 0)
    finally:
        if form:
            user.DestroyWindow(wintypes.HWND(form))


@pytest.mark.skipif(sys.platform != "win32" or os.environ.get("ANTARES_TEST_UIA_EVENTS") != "1",
                    reason="Formulario Win32 efímero, sin activación")
def test_real_mta_subscription_observes_only_our_form(monkeypatch):
    monkeypatch.setattr(uia_events, "_START_S", 3.0)
    driver.uia_module()
    handles = queue.Queue()
    toggle, stop = threading.Event(), threading.Event()
    ui = threading.Thread(target=_form, args=(handles, toggle, stop), daemon=True)
    ui.start()
    try:
        hwnd = handles.get(timeout=3)
        with uia_events.watch(hwnd) as changed:
            assert uia_events._OWNER.locked()
            changed.clear()
            toggle.set()
            assert changed.wait(2.5)
        assert uia_events._OWNER.acquire(timeout=1.0)
        uia_events._OWNER.release()
    finally:
        stop.set()
        ui.join(timeout=2.0)
        assert not ui.is_alive()
