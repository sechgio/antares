from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

from backend.core.ubicaciones.client import _redact_url_for_log


def test_redact_url_masks_provider_credentials_and_keeps_public_params() -> None:
    url = (
        "https://maps.example/static?center=1,2&key=super-secret-key&zoom=18"
        "&token=tok456&access_token=acc789&apikey=api000&api_key=api001&foo=bar"
    )
    redacted = _redact_url_for_log(url)
    for value in ("super-secret-key", "tok456", "acc789", "api000", "api001"):
        assert value not in redacted
    query = parse_qs(urlsplit(redacted).query)
    for key in ("key", "token", "access_token", "apikey", "api_key"):
        assert query[key] == ["***"]
    assert query["foo"] == ["bar"]


def test_redact_url_hides_geocoding_query() -> None:
    url = "https://nominatim.openstreetmap.org/search?q=Av+Privada+123&format=jsonv2"
    redacted = _redact_url_for_log(url)
    assert "Av+Privada+123" not in redacted
    assert "q=%2A%2A%2A" in redacted or "q=***" in redacted


def test_redact_url_without_query_unchanged() -> None:
    url = "https://tile.openstreetmap.org/1/2/3.png"
    assert _redact_url_for_log(url) == url
