from __future__ import annotations

import email.message
import urllib.error
from datetime import UTC, datetime
from email.utils import format_datetime

import pytest

from backend.core.agent import agent_chat


def _http_error(code: int, retry_after: str | None = None) -> urllib.error.HTTPError:
    headers = email.message.Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return urllib.error.HTTPError("https://provider.test/chat", code, "error", headers, None)


class _JsonResponse:
    def __init__(self, payload: bytes) -> None:
        self.headers = email.message.Message()
        self.headers["Content-Type"] = "application/json"
        self._payload = payload

    def __enter__(self) -> _JsonResponse:
        return self

    def __exit__(self, *args: object) -> bool:
        return False

    def read(self, amount: int) -> bytes:
        return self._payload[:amount]


def test_only_rate_limits_and_transient_server_errors_are_retryable() -> None:
    assert {429, 500, 502, 503, 504, 529} == agent_chat._RETRYABLE_HTTP


_NOW = datetime(2026, 10, 31, 12, 0, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    "first,second,expected,use_jitter",
    [
        ((429, "7"), (503, "45"), [7.0, 30.0], False),
        ((429, format_datetime(_NOW.replace(second=10), usegmt=True)), (429, "-1"), [10.0, 0.0], False),
        ((503, "soon"), (504, None), [1.25, 5.0], True),
    ],
    ids=["seconds", "date", "fallback"],
)
def test_post_json_observes_retry_after_or_uses_backoff(monkeypatch, first, second, expected, use_jitter) -> None:
    monkeypatch.setattr(agent_chat.time, "time", lambda: _NOW.timestamp())
    if use_jitter:
        monkeypatch.setattr(agent_chat.random, "uniform", lambda _low, high: high)
    else:
        monkeypatch.setattr(agent_chat.random, "uniform", lambda *_: pytest.fail("Retry-After no usa jitter"))
    attempts = iter([_http_error(*first), _http_error(*second)])
    delays: list[float] = []

    def open_once(*_args: object, **_kwargs: object) -> _JsonResponse:
        error = next(attempts, None)
        if error is not None:
            raise error
        return _JsonResponse(b'{"ok": true}')

    monkeypatch.setattr(agent_chat.http_guard.no_redirect_opener, "open", open_once)
    monkeypatch.setattr(agent_chat.time, "sleep", delays.append)

    assert agent_chat._post_json("https://provider.test/chat", {}, {"model": "test"}) == {"ok": True}
    assert delays == expected


def test_post_json_does_not_retry_permanent_501(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[int] = []

    def open_once(*_args: object, **_kwargs: object) -> _JsonResponse:
        calls.append(1)
        raise _http_error(501)

    monkeypatch.setattr(agent_chat.http_guard.no_redirect_opener, "open", open_once)
    monkeypatch.setattr(agent_chat.time, "sleep", lambda _seconds: pytest.fail("501 no se reintenta"))

    with pytest.raises(ValueError, match="HTTP 501"):
        agent_chat._post_json("https://provider.test/chat", {}, {"model": "test"})
    assert len(calls) == 1
