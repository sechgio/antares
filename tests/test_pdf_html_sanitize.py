from __future__ import annotations

import threading

import pytest
import weasyprint

from backend.utils import pdf_html
from backend.utils.pdf_html import deny_external_url_fetcher, write_pdf_sanitized


@pytest.fixture(autouse=True)
def _reset_pdf_cache() -> None:
    pdf_html.reset_pdf_cache_for_tests()
    yield
    pdf_html.reset_pdf_cache_for_tests()


def test_deny_external_url_fetcher_blocks_http() -> None:
    resp = deny_external_url_fetcher("https://evil.example/x.png")
    file_obj = getattr(resp, "_file_obj", None)
    assert file_obj is not None
    assert file_obj.read() == b""


def test_write_pdf_sanitized_produces_pdf_from_data_uri() -> None:
    tiny = (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )
    html = (
        "<!DOCTYPE html><html><head><meta charset='utf-8'></head>"
        f"<body><img src='data:image/png;base64,{tiny}'/></body></html>"
    )
    pdf = write_pdf_sanitized(html)
    assert pdf.startswith(b"%PDF")


def test_font_config_is_reused_only_within_the_same_thread() -> None:
    configs: list[tuple[object, object]] = []
    barrier = threading.Barrier(2)

    def worker() -> None:
        barrier.wait()
        configs.append((pdf_html._thread_font_config(), pdf_html._thread_font_config()))

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(configs) == 2
    assert all(first is second for first, second in configs)
    assert configs[0][0] is not configs[1][0]


def test_write_pdf_sanitized_reuses_only_equivalent_html(monkeypatch: pytest.MonkeyPatch) -> None:
    configs: list[object] = []
    sentinel = object()
    monkeypatch.setattr(pdf_html, "_thread_font_config", lambda: sentinel)
    sanitized: list[str] = []
    original = pdf_html.sanitize_html_for_pdf

    def sanitize(html: str) -> str:
        sanitized.append(html)
        return original(html)

    class FakeHTML:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def write_pdf(self, target, **kwargs) -> None:
            configs.append(kwargs.get("font_config"))
            target.write(f"%PDF-{len(configs)}".encode("ascii"))

    monkeypatch.setattr(weasyprint, "HTML", FakeHTML)
    monkeypatch.setattr(pdf_html, "sanitize_html_for_pdf", sanitize)
    html = "<html><body>same-payload</body></html>"
    equivalent_html = html + "<!-- irrelevant change -->"
    for source in (html, html, equivalent_html, equivalent_html):
        assert write_pdf_sanitized(source) == b"%PDF-1"
    assert configs == [sentinel]
    assert sanitized == [html, equivalent_html]

    assert write_pdf_sanitized("<html><body>different</body></html>") == b"%PDF-2"
    assert configs == [sentinel, sentinel]


def test_write_pdf_sanitized_does_not_cache_oversized_pdf(monkeypatch) -> None:
    calls = {"n": 0}
    oversized = b"%PDF-" + (b"x" * (pdf_html._PDF_CACHE_MAX_BYTES + 1))

    class FakeHTML:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def write_pdf(self, target, **kwargs) -> None:
            calls["n"] += 1
            target.write(oversized)

    monkeypatch.setattr(weasyprint, "HTML", FakeHTML)
    html = "<html><body>huge</body></html>"
    assert write_pdf_sanitized(html) == oversized
    assert write_pdf_sanitized(html) == oversized
    assert calls["n"] == 2
