import json
from collections.abc import Iterator
from pathlib import Path
from unittest.mock import patch

import pytest

from backend.core.ubicaciones import geocode as geo
from backend.handlers import ubicaciones as ubi

CITY = {"lat": "-12.04", "lon": "-77.02", "place_rank": 16}
STREET = {"lat": "-12.05", "lon": "-77.03", "place_rank": 26}


@pytest.fixture(autouse=True)
def isolated_geocoding(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    geo._clear_geocode_state()
    monkeypatch.setattr(geo, "user_data_path", lambda name: tmp_path / name)
    monkeypatch.setattr(geo, "_GEOCODE_MIN_INTERVAL_S", 0)
    yield
    geo._clear_geocode_state()


def test_street_address_skips_a_city_and_uses_a_street_candidate() -> None:
    query = "Av X 123, Lima"
    data = {"direccion": "Av X 123", "distrito": "Lima", "localidad": ""}
    responses = [json.dumps([CITY]).encode(), json.dumps([CITY, STREET]).encode()]

    with patch.object(geo, "_http_get", side_effect=responses) as http:
        assert geo.geocode_address(query, country="pe") == (-12.04, -77.02)
        geo._clear_geocode_state()
        assert ubi._try_geocode(data, enabled=True, country="pe") == (-12.05, -77.03)
        geo._clear_geocode_state()
        assert ubi._try_geocode(data, enabled=True, country="pe") == (-12.05, -77.03)

    assert http.call_count == 2


def test_street_address_rejects_a_city_only_but_can_geocode_a_locality() -> None:
    address_data = {"direccion": "Av X 123", "distrito": "Lima", "localidad": ""}
    locality_data = {**address_data, "direccion": ""}
    with patch.object(geo, "_http_get", return_value=json.dumps([CITY]).encode()):
        assert ubi._try_geocode(address_data, enabled=True, country="pe") is None
        assert ubi._try_geocode(locality_data, enabled=True, country="pe") == (-12.04, -77.02)
