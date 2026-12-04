from __future__ import annotations

import hashlib
import threading
from collections import OrderedDict
from io import BytesIO
from typing import Any

from backend.utils.html_sanitizer import sanitize_html_for_pdf

_FONT_CONFIG = threading.local()

_PDF_CACHE_MAX_ENTRIES = 2
_PDF_CACHE_MAX_BYTES = 8 * 1024 * 1024
_PDF_CACHE: OrderedDict[str, tuple[str, bytes]] = OrderedDict()
_PDF_CACHE_LOCK = threading.Lock()


def reset_pdf_cache_for_tests() -> None:
    with _PDF_CACHE_LOCK:
        _PDF_CACHE.clear()


def _thread_font_config() -> Any:
    config = getattr(_FONT_CONFIG, "value", None)
    if config is None:
        from weasyprint import text

        config = text.fonts.FontConfiguration()
        _FONT_CONFIG.value = config
    return config


def deny_external_url_fetcher(url: str, **kwargs: Any) -> Any:
    from weasyprint import urls

    if str(url).strip().lower().startswith("data:"):
        return urls.URLFetcher().fetch(url, **kwargs)
    return urls.URLFetcherResponse(url, body=b"")


def _cache_get_source(source_digest: str) -> bytes | None:
    with _PDF_CACHE_LOCK:
        for digest, (cached_source, pdf) in _PDF_CACHE.items():
            if cached_source == source_digest:
                _PDF_CACHE.move_to_end(digest)
                return pdf
    return None


def _cache_get(digest: str, source_digest: str) -> bytes | None:
    with _PDF_CACHE_LOCK:
        cached = _PDF_CACHE.get(digest)
        if cached is None:
            return None
        _, pdf = cached
        _PDF_CACHE[digest] = (source_digest, pdf)
        _PDF_CACHE.move_to_end(digest)
        return pdf


def _cache_put(digest: str, source_digest: str, pdf: bytes) -> None:
    if len(pdf) > _PDF_CACHE_MAX_BYTES:
        return
    with _PDF_CACHE_LOCK:
        _PDF_CACHE[digest] = (source_digest, pdf)
        _PDF_CACHE.move_to_end(digest)
        while len(_PDF_CACHE) > _PDF_CACHE_MAX_ENTRIES:
            _PDF_CACHE.popitem(last=False)


def _prepare_pdf_source(source: str) -> bytes | tuple[str, str, str]:
    source_digest = hashlib.sha256(source.encode("utf-8", errors="surrogatepass")).hexdigest()
    cached = _cache_get_source(source_digest)
    if cached is not None:
        return cached
    cleaned = sanitize_html_for_pdf(source)
    digest = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()
    cached = _cache_get(digest, source_digest)
    return cached if cached is not None else (cleaned, digest, source_digest)


def write_pdf_sanitized(html_string: str) -> bytes:
    from backend.core.import_guard import serialized_import

    prepared = _prepare_pdf_source(str(html_string))
    if isinstance(prepared, bytes):
        return prepared
    cleaned, digest, source_digest = prepared
    with serialized_import():
        from weasyprint import HTML

    pdf_buffer = BytesIO()
    HTML(string=cleaned, url_fetcher=deny_external_url_fetcher).write_pdf(
        pdf_buffer,
        font_config=_thread_font_config(),
    )
    pdf = pdf_buffer.getvalue()
    _cache_put(digest, source_digest, pdf)
    return pdf
