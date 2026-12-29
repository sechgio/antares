import json
import threading
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from backend.core.agent import _desktop_observation, agent
from backend.core.agent import computer_desktop as desktop
from backend.core.computer_use import input_guard, policy


@pytest.fixture()
def display(monkeypatch):
    def cursor(point):
        point._obj.x, point._obj.y = user.position
        return True

    def owner(hwnd, pid):
        pid._obj.value = user.pid
        return 1

    user = SimpleNamespace(
        GetForegroundWindow=lambda: 1, WindowFromPoint=lambda point: 1, GetAncestor=lambda hwnd, mode: hwnd,
        GetWindowThreadProcessId=owner, pid=42, position=(15, 30), GetCursorPos=cursor,
        SetCursorPos=Mock(return_value=True), GetWindowRect=lambda hwnd, rect: True,
        SendInput=Mock(side_effect=lambda count, *_: count),
    )
    guard = SimpleNamespace(begin=Mock(), end=Mock(), broken=False)
    monkeypatch.setattr(desktop, "_last", None)
    monkeypatch.setattr(input_guard, "InputGuard", lambda: guard)
    monkeypatch.setattr(desktop, "_user32", lambda: user)
    monkeypatch.setattr(desktop, "_ensure_dpi", lambda: None)
    monkeypatch.setattr(desktop, "_screen", lambda: (1920, 1080))
    monkeypatch.setattr(desktop, "_windows", lambda: [
        {"_hwnd": 1, "title": "Formulario", "active": True, "minimized": False},
    ])
    monkeypatch.setattr(_desktop_observation, "capture", lambda root: {
        "width": 1280, "height": 720, "path": "test.jpg", "mime": "image/jpeg",
    })
    monkeypatch.setattr(_desktop_observation, "_elements", lambda window, scale: [])
    monkeypatch.setattr(desktop, "_SETTLE_S", 0)
    monkeypatch.setattr(desktop.uia_events, "watch", lambda hwnd: nullcontext(threading.Event()))
    monkeypatch.setattr(desktop.driver, "focused_target", lambda: "1,2")
    return user, guard


@pytest.mark.parametrize("method", ["desktop_click", "desktop_scroll"])
@pytest.mark.parametrize("mode", ["outside", "move_failed", "clipped", "overlay", "changed_pid", "other_session", "human"])
def test_pointer_refuses_a_stale_or_unreachable_position(display, tmp_path, method, mode):
    user, guard = display
    desktop.observe(tmp_path)
    params = {"x": 10, "y": 20, "amount": 1}
    if mode == "outside":
        params.update(x=-10, y=900)
    elif mode == "move_failed":
        user.SetCursorPos.return_value = False
    elif mode == "clipped":
        user.position = (14, 30)
    elif mode == "overlay":
        user.WindowFromPoint = lambda point: 2
    elif mode == "changed_pid":
        user.pid = 24
    elif mode == "other_session":
        tmp_path = tmp_path / "another"
    elif mode == "human":
        guard.broken = True
    with pytest.raises(ValueError):
        desktop.run(method, params, tmp_path)
    user.SendInput.assert_not_called()


@pytest.mark.parametrize("scale", [1, 1.5, 2])
def test_pointer_acknowledges_only_the_observed_window(display, monkeypatch, tmp_path, scale):
    user, _ = display
    monkeypatch.setattr(desktop, "_screen", lambda: (int(1280 * scale), int(720 * scale)))
    user.position = int(10 * scale), int(20 * scale)
    first = desktop.observe(tmp_path)
    result = desktop.run("desktop_click", {"x": 10, "y": 20}, tmp_path)
    user.SetCursorPos.assert_called_once_with(*user.position)
    user.SendInput.assert_called_once()
    assert first["active_window_id"] == result["observation"]["active_window_id"]
    assert desktop.observe(tmp_path / "s2")["active_window_id"] != first["active_window_id"]


def test_click_failure_after_input_is_uncertain(display, tmp_path, monkeypatch):
    user, _ = display
    runner = agent.AgentRunner(agent.AgentStore(tmp_path), Mock())
    root = runner._store.drafts_dir("s1")
    original = desktop.observe(root)
    monkeypatch.setattr(_desktop_observation, "_elements", Mock(side_effect=TimeoutError("UIA")))
    call = {"session_id": "s1", "name": "desktop_click", "params": {"x": 10, "y": 20}}
    user.SetCursorPos.return_value = False
    refused = json.loads(runner._execute(call))
    assert "error" in refused and not refused.get("uncertain")
    user.SendInput.assert_not_called()
    user.SetCursorPos.return_value = True
    result = json.loads(runner._execute(call))
    assert "UIA" in result["error"] and result["uncertain"]
    assert result["active_window_id"] == original["active_window_id"]
    user.SendInput.assert_called_once()
    assert "error" in json.loads(runner._execute(call))
    user.SendInput.assert_called_once()
    monkeypatch.setattr(_desktop_observation, "_elements", lambda window, scale: [])
    assert desktop.observe(tmp_path / "s2")["active_window_id"] != result["active_window_id"]
    assert desktop.observe(root)["active_window_id"] == result["active_window_id"]


def test_shortcut_rechecks_focus_before_pasting(display, monkeypatch, tmp_path):
    user, _ = display
    desktop.observe(tmp_path)
    focus = Mock(side_effect=["1,2", policy.DriverRefused("contraseña")])
    monkeypatch.setattr(desktop.driver, "focused_target", focus)
    with pytest.raises(desktop.DesktopUncertain, match="contraseña"):
        desktop.run("desktop_key", {"keys": "tab ctrl+v"}, tmp_path)
    user.SendInput.assert_called_once()


@pytest.mark.parametrize("transition", ["password", "moved", "unknown"])
def test_typing_stops_after_tab_inside_the_same_window(display, tmp_path, monkeypatch, transition):
    user, _ = display

    def focus():
        if user.SendInput.call_count:
            if transition == "password":
                raise policy.DriverRefused("contraseña")
            if transition == "unknown":
                raise ValueError("UIA")
            return "2,3"
        return "1,2"

    monkeypatch.setattr(desktop.driver, "focused_target", focus)
    with pytest.raises(ValueError, match="1 lote"):
        desktop.run("desktop_type", {"text": "A\tB"}, tmp_path)
    user.SendInput.assert_called_once()


@pytest.mark.parametrize("name,args", [("desktop_type", {"text": "x"}), ("desktop_key", {"keys": "enter"})])
def test_keyboard_refuses_a_reused_handle(display, tmp_path, name, args):
    user, _ = display
    desktop.observe(tmp_path)
    with pytest.raises(policy.DriverRefused, match="ventana activa cambió"):
        desktop.run(name, args, tmp_path / "other")
    user.pid += 1
    with pytest.raises(policy.DriverRefused, match="ventana activa cambió"):
        desktop.run(name, args, tmp_path)
    user.SendInput.assert_not_called()


def test_focus_does_not_acknowledge_a_window_that_lost_focus(display, tmp_path, monkeypatch):
    user, _ = display
    monkeypatch.setattr(desktop, "_matching_window", lambda _: {"title": "Formulario", "_hwnd": 1})
    user.GetForegroundWindow = Mock(side_effect=[1, 2])
    with pytest.raises(desktop.DesktopUncertain, match="ventana activa cambió"):
        desktop.run("desktop_focus", {"title": "Formulario"}, tmp_path)
    user.SendInput.assert_not_called()


def test_only_the_written_control_is_refreshed_and_the_snapshot_is_partial(display, tmp_path, monkeypatch):
    user, _ = display
    driver = desktop.driver
    row = {"runtime_id": "1,2", "name": "Nombre", "role": "edit", "enabled": True, "is_password": False,
           "value": "nuevo", "rect": [0, 0, 40, 40]}
    control = SimpleNamespace(CurrentHasKeyboardFocus=True, CachedIsOffscreen=False)
    cache = Mock(return_value=control)
    monkeypatch.setattr(driver, "_run_on_worker", lambda fn, timeout: fn())
    monkeypatch.setattr(driver, "_iuia", lambda: SimpleNamespace(GetFocusedElementBuildCache=cache))
    monkeypatch.setattr(driver, "_uia_cache_request", lambda _: "request")
    monkeypatch.setattr(driver, "_entry_from_cached", lambda *args: row)
    monkeypatch.setattr(driver, "known_control_types", lambda: {})
    monkeypatch.setattr(_desktop_observation, "_elements", lambda window, scale: pytest.fail("recorrió toda la ventana"))

    for text in ("nuevo", "original"):
        row["value"] = text
        result = desktop.run("desktop_type", {"text": text}, tmp_path)
        assert result["observation"]["controls_partial"]
        assert text in result["observation"]["controls_summary"]
    assert cache.call_count == user.SendInput.call_count == 2
    for field, value in (("runtime_id", "otro"), ("is_password", True), ("enabled", False)):
        with monkeypatch.context() as patch:
            patch.setitem(row, field, value)
            with pytest.raises(policy.DriverRefused):
                driver.read_focused_target("1,2")


def test_capture_resizes_and_retains_only_recent_images(tmp_path, monkeypatch):
    from PIL import Image, ImageGrab

    grab = Mock(return_value=Image.new("RGB", (1920, 1080)))
    monkeypatch.setattr(ImageGrab, "grab", grab)
    folder = _desktop_observation._screens_dir(tmp_path / "session")
    for index in range(_desktop_observation._KEEP_SCREENS):
        (folder / f"{index:02}.jpg").touch()
    shot = _desktop_observation.capture(tmp_path / "session")
    grab.assert_called_once_with(all_screens=False)
    with Image.open(shot["path"]) as saved:
        assert saved.size == (shot["width"], shot["height"]) == (1280, 720)
    assert not (folder / "00.jpg").exists()
    assert len(list(folder.glob("*.jpg"))) == _desktop_observation._KEEP_SCREENS


def test_uia_view_preserves_scale_and_truncation(monkeypatch):
    row = {"role": "button", "name": "Aceptar", "rect": [30, 60, 60, 30]}
    driver = desktop.driver
    monkeypatch.setattr(driver, "_run_on_worker", lambda fn, timeout: fn())
    monkeypatch.setattr(driver, "known_control_types", lambda: {1: "Button"})
    walk = Mock(return_value=([row], {}, True))
    monkeypatch.setattr(driver, "_walk_elements", walk)
    result = {}
    _desktop_observation.read_controls(result, {"_hwnd": 1}, None, 1.5)
    walk.assert_called_once_with(1, driver._MAX_ELEMENTS_CAP, control_view=True)
    assert result == {"controls_summary": "Button «Aceptar» (40,50)", "truncated": True}


@pytest.mark.parametrize("elements", [False, True])
def test_observation_without_controls_reports_no_coordinates(display, tmp_path, elements):
    result = desktop.observe(tmp_path, elements=elements)
    assert not result.get("controls_summary")
    assert "sin coordenadas" in result["note"].lower()
    assert "captura" not in result["note"].lower()


def test_observation_keeps_whole_controls_and_prioritizes_the_enabled_target(display, tmp_path, monkeypatch):
    controls = [{"type": "Button", "name": f"Opción {i:03}", "enabled": False, "center_x": 1, "center_y": 2}
                for i in range(160)]
    controls.append({"type": "Edit", "name": "Último", "center_x": 3, "center_y": 4})
    monkeypatch.setattr(_desktop_observation, "_elements", lambda window, scale: controls)
    result = desktop.observe(tmp_path)
    lines = result["controls_summary"].splitlines()
    assert lines[0] == "Edit «Último» (3,4)"
    assert result["truncated"] and len(lines) > 1
    assert all(line.endswith("[deshabilitado]") for line in lines[1:])
    assert "adjunta" not in result["note"]
    assert "captura" not in result["note"].lower() and "controls_summary" in result["note"]


def test_partial_send_and_second_click_on_another_window_are_uncertain(display, tmp_path):
    user, _ = display
    desktop.observe(tmp_path)
    user.SendInput.side_effect = lambda *_: 1
    with pytest.raises(desktop.DesktopUncertain, match="parte"):
        desktop.run("desktop_click", {"x": 10, "y": 20}, tmp_path)
    user.SendInput.reset_mock()
    user.SendInput.side_effect = lambda count, *_: count
    user.WindowFromPoint = lambda point: 2 if user.SendInput.called else 1
    with pytest.raises(desktop.DesktopUncertain, match="1 lote"):
        desktop.run("desktop_click", {"x": 10, "y": 20, "double": True}, tmp_path)
    user.SendInput.assert_called_once()


def test_uia_stops_unwrapping_after_the_first_extra_visible_control(monkeypatch):
    driver = desktop.driver
    called = []
    found = SimpleNamespace(Length=10000, GetElement=lambda index: called.append(index) or index)
    root = SimpleNamespace(BuildUpdatedCache=lambda req: -1, FindAllBuildCache=lambda *args: found)
    uia = SimpleNamespace(ElementFromHandle=lambda hwnd: root, CreateTrueCondition=lambda: True)
    monkeypatch.setattr(driver, "_iuia", lambda: uia)
    monkeypatch.setattr(driver, "uia_module", lambda: SimpleNamespace(TreeScope_Descendants=4))
    monkeypatch.setattr(driver, "known_control_types", lambda: {})
    monkeypatch.setattr(driver, "_uia_cache_request", lambda _: "request")
    monkeypatch.setattr(driver, "_entry_from_cached", lambda el, names: {"runtime_id": str(el)})
    entries, _, cut = driver._walk_elements(1, 2)
    assert cut and len(entries) == 2 and called == [0, 1]


def test_settle_returns_on_window_change_and_honors_cancellation(display, tmp_path, monkeypatch):
    from backend.core.agent.cancel import RunCancelled, _CancelEvent

    monkeypatch.setattr(desktop.time, "sleep", lambda _: pytest.fail("espera innecesaria"))
    result = desktop._settled(tmp_path, {"pressed": "enter"}, hwnd=2, delay=1.0)
    assert result["observation"]["active_window"] == "Formulario"
    token = _CancelEvent()
    token.cancel()
    with pytest.raises(RunCancelled):
        desktop._settled(tmp_path, {"pressed": "enter"}, token, hwnd=1, delay=1.0)


@pytest.mark.parametrize("method,args", [
    ("desktop_click", {"x": 10, "y": 20}),
    ("desktop_scroll", {"x": 10, "y": 20, "amount": 1}),
    ("desktop_key", {"keys": "enter"}),
])
def test_event_shortens_wait_but_still_requires_readback(display, tmp_path, monkeypatch, method, args):
    user, _ = display
    observed = desktop.observe(tmp_path)
    changed = threading.Event()
    changed.set()
    watch = Mock(return_value=nullcontext(changed))
    monkeypatch.setattr(desktop.uia_events, "watch", watch)
    monkeypatch.setattr(desktop, "_SETTLE_S", 0.8)
    wait = Mock(wraps=changed.wait)
    monkeypatch.setattr(changed, "wait", wait)

    def send(count, *_):
        assert not changed.is_set()
        changed.set()
        return count

    user.SendInput.side_effect = send
    monkeypatch.setattr(_desktop_observation, "_elements", Mock(side_effect=TimeoutError("UIA")))
    with pytest.raises(desktop.DesktopUncertain, match="UIA") as error:
        desktop.run(method, args, tmp_path)
    assert error.value.active_window_id == observed["active_window_id"]
    wait.assert_called_once()
    watch.assert_called_once_with(1)
    user.SendInput.assert_called_once()


def test_missing_events_wait_until_deadline_or_cancellation(display, monkeypatch):
    from backend.core.agent.cancel import RunCancelled, _CancelEvent

    signal = threading.Event()
    now = [0.0]
    monkeypatch.setattr(desktop.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(signal, "wait", lambda duration: now.__setitem__(0, now[0] + duration))
    desktop._wait_after_input(1, 0.8, None, signal)
    assert now[0] == 0.8
    token = _CancelEvent()
    monkeypatch.setattr(signal, "wait", lambda duration: token.cancel())
    with pytest.raises(RunCancelled):
        desktop._wait_after_input(1, 0.8, token, signal)


def test_human_takeover_while_registering_or_waiting(display, tmp_path, monkeypatch):
    user, guard = display
    desktop.observe(tmp_path)
    changed = threading.Event()

    def watch(hwnd):
        guard.begin.assert_called_once()
        guard.broken = True
        return nullcontext(changed)

    monkeypatch.setattr(desktop.uia_events, "watch", watch)
    with pytest.raises(policy.DriverRefused, match="tomó el control"):
        desktop.run("desktop_click", {"x": 10, "y": 20}, tmp_path)
    user.SendInput.assert_not_called()
    guard.end.assert_called_once()
    guard.broken = False
    monkeypatch.setattr(desktop.uia_events, "watch", lambda hwnd: nullcontext(changed))
    monkeypatch.setattr(desktop, "_SETTLE_S", 0.8)
    monkeypatch.setattr(changed, "wait", lambda delay: setattr(guard, "broken", True) or True)
    with pytest.raises(desktop.DesktopUncertain, match="tomó el control"):
        desktop.run("desktop_click", {"x": 10, "y": 20}, tmp_path)
    user.SendInput.assert_called_once()
    assert guard.end.call_count == 2


def test_window_identity_is_stable_across_rect_and_screen(tmp_path):
    from backend.core.computer_use.desktop_target import Observation, Window

    first = Window(tmp_path, 7, 42, (1920, 1080), (0, 0, 800, 600))
    moved = Window(tmp_path, 7, 42, (2560, 1440), (100, 50, 900, 700))
    other = Window(tmp_path / "other", 7, 42, (1920, 1080), (0, 0, 800, 600))
    assert Observation(first, (1280, 720)).window_id == Observation(moved, (1280, 720)).window_id
    assert Observation(first, (1280, 720)).window_id != Observation(other, (1280, 720)).window_id
