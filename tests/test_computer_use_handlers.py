from __future__ import annotations

import pytest

from backend.handlers import computer_use as handlers


def test_window_state_rejects_invalid_requests_before_driver(monkeypatch):
    monkeypatch.setattr(handlers.driver, "window_state", lambda *a, **kw: pytest.fail("unexpected observation"))
    with pytest.raises(ValueError, match="window_id"):
        handlers.computer_use_window_state({})
    for limit in (0, True):
        with pytest.raises(ValueError, match="max_elements"):
            handlers.computer_use_window_state({"window_id": "w1", "max_elements": limit})


def test_action_rejects_invalid_requests_before_driver(monkeypatch):
    monkeypatch.setattr(handlers.driver, "perform_action", lambda *a, **kw: pytest.fail("unexpected action"))
    with pytest.raises(ValueError, match="window_id"):
        handlers.computer_use_action({})
    with pytest.raises(ValueError, match="acción"):
        handlers.computer_use_action({"window_id": "w1"})
    with pytest.raises(ValueError, match="element_id"):
        handlers.computer_use_action({"window_id": "w1", "action": "click", "element_id": ""})
    with pytest.raises(ValueError, match="params"):
        handlers.computer_use_action({"window_id": "w1", "action": "click", "params": "x"})


def test_handlers_registry_exposes_catalog_names():
    assert set(handlers.HANDLERS) == {
        "computer_use_enumerate",
        "computer_use_window_state",
        "computer_use_action",
    }
