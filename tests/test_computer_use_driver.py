from __future__ import annotations

import queue
import sys
import threading
from collections.abc import Iterator

import pytest

from backend.core.computer_use import driver
from backend.core.computer_use import win32_input as wxi
from backend.core.computer_use.targets import DriverError


@pytest.fixture(scope="module", autouse=True)
def isolate_comtypes_cache(tmp_path_factory: pytest.TempPathFactory) -> Iterator[None]:
    if sys.platform != "win32":
        yield
        return

    import comtypes.client
    import comtypes.gen

    directory = str(tmp_path_factory.mktemp("comtypes-gen"))
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(comtypes.client, "gen_dir", directory)
        patch.setattr(comtypes.gen, "__path__", [directory])
        comtypes.CoInitialize()
        try:
            yield
        finally:
            comtypes.CoUninitialize()


def _legacy_stream(text: str):
    stream = []
    for char in text.replace("\r\n", "\n"):
        if char == "\n":
            stream.extend((wxi.key(0x0D), wxi.key(0x0D, up=True)))
        elif char == "\t":
            stream.extend((wxi.key(0x09), wxi.key(0x09, up=True)))
        else:
            encoded = char.encode("utf-16-le")
            units = [int.from_bytes(encoded[i:i + 2], "little") for i in range(0, len(encoded), 2)]
            stream.extend(wxi.unicode_input(unit) for unit in units)
            stream.extend(wxi.unicode_input(unit, up=True) for unit in units)
    return stream


def _signature(inputs) -> list[tuple[int, int, int]]:
    return [(i.u.ki.wVk, i.u.ki.wScan, i.u.ki.dwFlags) for i in inputs]


def test_text_input_batches_respeta_unicode_y_se_detiene_despues_de_enter_y_tab():
    parts = ["a" * 31 + "𝄞", "b" * 31 + "\r\n", "cd\t", "eñÑ€"]
    batches = wxi.text_input_batches("".join(parts))
    assert [_signature(batch) for batch in batches] == [_signature(_legacy_stream(part)) for part in parts]


def test_text_input_batches_vacio():
    assert wxi.text_input_batches("") == []


class _FakeRect:
    left, top, right, bottom = 10, 20, 110, 60


class _FakeRaw:
    def __init__(self, runtime_id=(42, 100), *, raises=False):
        self._runtime_id = runtime_id
        self._raises = raises
        self.CachedBoundingRectangle = _FakeRect()
        self.CachedControlType = 50004
        self.CachedName = "Editor"
        self.CachedAutomationId = "editor"
        self.CachedIsEnabled = True
        self.CachedIsOffscreen = False

    def BuildUpdatedCache(self, _request):
        if self._raises:
            raise OSError("elemento muerto")
        return self

    def GetCachedPropertyValue(self, prop):
        if prop == 30019:
            return False
        if prop == 30045:
            return "texto"
        return self._runtime_id


@pytest.mark.parametrize("value", [None, "unknown", OSError("UIA")])
def test_focus_requires_a_verified_password_flag(monkeypatch, value):
    from types import SimpleNamespace

    def read(_prop):
        if isinstance(value, Exception):
            raise value
        return value

    control = SimpleNamespace(GetCurrentPropertyValue=read)
    monkeypatch.setattr(driver, "_iuia", lambda: SimpleNamespace(GetFocusedElement=lambda: control))
    monkeypatch.setattr(driver, "_run_on_worker", lambda fn, timeout: fn())
    with pytest.raises(DriverError, match="contraseña"):
        driver.focused_is_password()


def test_cache_does_not_read_values_from_password_or_unverified_controls(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(driver, "uia_module", lambda: SimpleNamespace(UIA_RuntimeIdPropertyId=1))
    control = _FakeRaw()
    calls = []

    def read(prop):
        calls.append(prop)
        return (42, 100) if prop == 1 else True

    control.GetCachedPropertyValue = read
    assert driver._entry_from_cached(control, {})["is_password"] is True
    assert driver.UIA_VALUEVALUE not in calls
    control.GetCachedPropertyValue = lambda prop: (42, 100) if prop == 1 else None
    with pytest.raises(DriverError, match="contraseña"):
        driver._entry_from_cached(control, {})


def test_worker_reports_com_init_failure_and_retries(monkeypatch):
    from types import SimpleNamespace

    jobs = queue.Queue()
    boxes = [{"cancelled": threading.Event(), "done": threading.Event()} for _ in range(2)]
    for box in boxes:
        jobs.put((lambda: "ok", box))
    attempts = []

    def initialize():
        attempts.append(1)
        if len(attempts) == 1:
            raise OSError("COM")

    monkeypatch.setattr(driver, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setitem(sys.modules, "comtypes", SimpleNamespace(CoInitialize=initialize))
    monkeypatch.setattr(driver, "_worker_queue", SimpleNamespace(get=jobs.get_nowait))
    with pytest.raises(queue.Empty):
        driver._worker_loop()
    assert isinstance(boxes[0]["error"], DriverError)
    assert "result" not in boxes[0]
    assert boxes[1]["result"] == "ok"


def test_missing_control_state_cannot_authorize_input(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(driver, "uia_module", lambda: SimpleNamespace(UIA_RuntimeIdPropertyId=1))
    control = _FakeRaw()
    del control.CachedIsEnabled
    with pytest.raises(DriverError, match="propiedades"):
        driver._entry_from_cached(control, {})


class _ResolveCache:
    def __init__(self, element, raw):
        self._element = element
        self._raw = raw

    def element(self, window_id, element_id):
        if self._element is None:
            raise DriverError("elemento desconocido")
        return self._element

    def raw_element(self, window_id, element_id):
        return self._raw


def _entry(element_id="e0", runtime_id="42,100"):
    return {"element_id": element_id, "runtime_id": runtime_id, "is_password": False}


@pytest.mark.windows_only(reason="UI Automation requiere comtypes y COM de Windows")
def test_resolve_element_valida_solo_el_elemento_con_cache_viva(monkeypatch):
    monkeypatch.setattr(driver, "_CACHE", _ResolveCache(_entry(), _FakeRaw()))

    def forbidden_walk(*_args):
        raise AssertionError("no debería recorrer el árbol con el raw en caché")

    monkeypatch.setattr(driver, "_walk_elements", forbidden_walk)
    fresh, raw = driver._resolve_element(0x1111, "w1", "e0")
    assert fresh["element_id"] == "e0"
    assert fresh["center"] == [60, 40]
    assert fresh["value"] == "texto"
    assert fresh["role"] == "edit"
    assert raw is not None


@pytest.mark.windows_only(reason="UI Automation requiere comtypes y COM de Windows")
def test_resolve_element_obsoleto_si_muere_o_cambia_runtime_id(monkeypatch):
    monkeypatch.setattr(driver, "_CACHE", _ResolveCache(_entry(), _FakeRaw(raises=True)))
    with pytest.raises(DriverError, match="obsoleto"):
        driver._resolve_element(0x1111, "w1", "e0")
    monkeypatch.setattr(driver, "_CACHE", _ResolveCache(_entry(), _FakeRaw(runtime_id=(42, 999))))
    with pytest.raises(DriverError, match="obsoleto"):
        driver._resolve_element(0x1111, "w1", "e0")


def test_resolve_element_cae_al_arbol_sin_raw_cacheado(monkeypatch):
    monkeypatch.setattr(driver, "_CACHE", _ResolveCache(_entry(), None))
    walked = []

    class _FallbackCache(_ResolveCache):
        def check_element(self, window_id, element_id, runtime_ids_now):
            return {"runtime_id": "42,100", "element_id": element_id, "center": [1, 2]}

    monkeypatch.setattr(driver, "_CACHE", _FallbackCache(_entry(), None))

    def fake_walk(hwnd, max_nodes, control_view=False):
        walked.append(hwnd)
        return [{"runtime_id": "42,100"}], {"42,100": object()}, False

    monkeypatch.setattr(driver, "_walk_elements", fake_walk)
    fresh, _raw = driver._resolve_element(0x1111, "w1", "e0")
    assert walked == [0x1111]
    assert fresh["center"] == [1, 2]


class _ActionCache:
    generation = 1

    def __init__(self, raw=None):
        self._raw = raw

    def window(self, window_id):
        return {"window_id": window_id, "title": "Prueba", "elevated": False}

    def element(self, window_id, element_id):
        return {"element_id": element_id, "runtime_id": "42,100", "is_password": False}

    def raw_element(self, window_id, element_id):
        return self._raw


class _GuardOk:
    broken = False

    def begin(self):
        pass

    def end(self):
        pass


def _preparar_accion(monkeypatch, cache):
    monkeypatch.setattr(driver, "_CACHE", cache)
    monkeypatch.setattr(driver, "_GUARD", _GuardOk())
    monkeypatch.setattr(driver, "_prepare_window", lambda window: 0x1111)
    monkeypatch.setattr(driver, "_window_rect", lambda hwnd: [0, 0, 300, 200])
    monkeypatch.setattr(driver, "_ensure_foreground", lambda hwnd: None)


def test_press_key_sin_objetivo_no_recorre_el_arbol(monkeypatch):
    _preparar_accion(monkeypatch, _ActionCache())

    def forbidden_walk(*_args, **_kwargs):
        raise AssertionError("press_key sin elemento no debería recorrer el árbol")

    monkeypatch.setattr(driver, "_walk_elements", forbidden_walk)
    monkeypatch.setattr(driver, "_ACTION_IMPL", {
        "press_key": lambda hwnd, target, element_id, params, ctx: {"pressed": "enter"},
    })
    result = driver.perform_action("w1", "press_key", None, {"keys": "enter"})
    assert result["performed"] is True


@pytest.mark.windows_only(reason="UI Automation requiere comtypes y COM de Windows")
def test_accion_con_raw_en_cache_no_recorre_el_arbol(monkeypatch):
    _preparar_accion(monkeypatch, _ActionCache(raw=_FakeRaw()))

    def forbidden_walk(*_args, **_kwargs):
        raise AssertionError("con raw en caché no debería recorrer el árbol")

    monkeypatch.setattr(driver, "_walk_elements", forbidden_walk)
    monkeypatch.setattr(driver, "_ACTION_IMPL", {
        "click": lambda hwnd, target, element_id, params, ctx: {"clicked": target["center"]},
    })
    result = driver.perform_action("w1", "click", "e0", {})
    assert result["clicked"] == [60, 40]


def test_type_text_batchado_respeta_el_orden_y_aborta_por_chunk(monkeypatch):
    sent: list[list[tuple[int, int, int]]] = []
    monkeypatch.setattr(driver, "_send", lambda *inputs: sent.append(_signature(inputs)))
    guard = _GuardOk()
    monkeypatch.setattr(driver, "_GUARD", guard)
    monkeypatch.setattr(driver, "_ensure_element_focus", lambda ctx, target: None)
    text = "ab\r\n" + "c" * 40
    target = {"runtime_id": "42", "center": [1, 1]}
    ctx = {"raws": {}, "window_rect": [0, 0, 9, 9]}
    result = driver._act_type_text(0x1111, target, "e0", {"text": text}, ctx)
    assert result == {"typed": 43}
    assert len(sent) == 3
    assert [item for chunk in sent for item in chunk] == _signature(_legacy_stream(text))

    def send_and_break_lease(*inputs):
        sent.append(_signature(inputs))
        guard.broken = True

    monkeypatch.setattr(driver, "_send", send_and_break_lease)
    sent.clear()
    with pytest.raises(Exception, match="entrada física"):
        driver._act_type_text(0x1111, target, "e0", {"text": text}, ctx)
    assert sent == [_signature(_legacy_stream("ab\r\n"))]

    sent.clear()
    with pytest.raises(Exception, match="entrada física"):
        driver._act_type_text(0x1111, target, "e0", {"text": text}, ctx)
    assert sent == []


@pytest.mark.windows_only(reason="UI Automation requiere comtypes y COM de Windows")
def test_uia_real_recorre_una_ventana_y_nombra_los_controles():
    import ctypes

    user32 = ctypes.windll.user32
    hwnd = user32.FindWindowW("Shell_TrayWnd", None) or user32.GetDesktopWindow()
    elements, raws, _truncated = driver._run_on_worker(lambda: driver._walk_elements(hwnd, 5), 30.0)
    assert len(elements) == len(raws) <= 5
    names = driver._run_on_worker(driver.known_control_types, 30.0)
    assert names[0] == "InvalidControlType"
    assert names[50000] == "Button"
