import pytest

from backend.core.agent.cancel import _CancelEvent, await_or_cancel


def test_graceful_keeps_current_step_and_prevents_the_next():
    token = _CancelEvent()
    token.cancel("graceful")
    assert token.stopping and not token.cancelled
    assert await_or_cancel(lambda: "resultado", token) == "resultado"
    token.finish_step()
    assert token.cancelled


def test_hard_stop_can_escalate_and_never_downgrades():
    token = _CancelEvent()
    token.cancel("graceful")
    token.cancel()
    assert token.wait(0)
    token.cancel("graceful")
    assert token.cancelled
    with pytest.raises(ValueError):
        token.cancel("invalid")
