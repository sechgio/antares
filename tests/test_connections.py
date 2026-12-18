from __future__ import annotations

import base64
import json
import os
import threading

import pytest

from backend.core.integrations import connections, vault

_VAULT_FIXTURE_PAYLOAD = {"access_token": "fixture-vault-legacy", "refresh_token": "fixture-vault-refresh"}
_LEGACY_VAULT_DATA = (
    "AAECAwQFBgcICQoLDA0OD6u2krDDnx7tHNQCrjUxFjTXXSuC9qz1v08RQkXhhSLIHav43PmhqZc9bDOa5ST8Tl51/WHv"
    "SpZkgQ3Vy0fz9gBWDkUn9Es6i8Dv/Muny+N7T2UkPpJGGIoBBZ3J64R0CCKc6GGkQTSu5xZJxN8wCw=="
)
_RANDOM_KEY_VAULT_DATA = (
    "AAECAwQFBgcICQoLDA0ODxF42wltLMOKjGS8J5U+kQMjXiFdgVHl1TbcexfblW3DpSICQxl5irDZS1qwAP2anpQv66O0"
    "XtMk3h9RjBljAu2c7pr30PJa1LRr8AdNAxUFvafie2HuKPZ3ctXfW8vhSiAGL6lh0e49AnlCQQtGHQ=="
)


@pytest.mark.windows_only(reason="Cifrado y descifrado con DPAPI real")
def test_vault_roundtrip(tmp_path):
    path = tmp_path / "conn.json"
    vault.seal("github", path, {"access_token": "abc", "refresh_token": "r"})
    assert vault.open_sealed("github", path) == {"access_token": "abc", "refresh_token": "r"}
    assert json.loads(path.read_text(encoding="utf-8"))["kind"] == "dpapi"


def test_vault_seal_requires_dpapi(monkeypatch, tmp_path):
    monkeypatch.setattr(vault, "_dpapi_available", lambda: False)
    path = tmp_path / "conn.json"
    with pytest.raises(ValueError, match="DPAPI"):
        vault.seal("github", path, {"access_token": "abc"})
    assert not path.exists(), "el fallo de cifrado no deja ningún sobre en disco"


@pytest.fixture()
def legacy_vault(tmp_path, monkeypatch):
    monkeypatch.setattr(vault, "user_data_path", lambda rel: tmp_path / rel)
    realpath = os.path.realpath

    def fixture_realpath(path, **kwargs):
        if path == tmp_path:
            return r"C:\vault-test\Antares"
        return realpath(path, **kwargs)

    monkeypatch.setattr(os.path, "realpath", fixture_realpath)
    path = tmp_path / "legacy.json"
    path.write_text(json.dumps({
        "v": 3,
        "kind": "hmac-sha256-stream",
        "data": _LEGACY_VAULT_DATA,
        "savedAt": "2026-01-01T00:00:00+00:00",
    }), encoding="utf-8")
    return path


def test_vault_migrates_legacy_hmac_envelope_once(legacy_vault, monkeypatch, caplog, test_vault_cipher):
    original = json.loads(legacy_vault.read_text(encoding="utf-8"))
    key_path = legacy_vault.parent / ".vault-key"
    key_path.write_bytes(bytes(range(32)))
    caplog.set_level("INFO", logger=vault.__name__)

    assert vault.open_sealed("legacy", legacy_vault) == _VAULT_FIXTURE_PAYLOAD
    migrated = legacy_vault.read_bytes()
    envelope = json.loads(migrated)
    assert (envelope["v"], envelope["kind"]) == (2, "dpapi")
    assert envelope["data"] != original["data"]
    assert envelope["savedAt"] == original["savedAt"]
    assert key_path.read_bytes() == bytes(range(32))

    monkeypatch.setattr(vault, "_legacy_machine_key", pytest.fail)
    assert vault.open_sealed("legacy", legacy_vault) == _VAULT_FIXTURE_PAYLOAD
    assert legacy_vault.read_bytes() == migrated
    assert caplog.messages.count("Credenciales antiguas del vault migradas a DPAPI") == 1
    for secret in _VAULT_FIXTURE_PAYLOAD.values():
        assert secret not in caplog.text
        assert secret.encode() not in migrated
    assert original["data"] not in caplog.text
    assert envelope["data"] not in caplog.text


def test_vault_reads_random_key_without_legacy_fallback(legacy_vault, monkeypatch):
    (legacy_vault.parent / ".vault-key").write_bytes(bytes(range(32)))
    original = legacy_vault.read_text(encoding="utf-8").replace(_LEGACY_VAULT_DATA, _RANDOM_KEY_VAULT_DATA)
    legacy_vault.write_text(original, encoding="utf-8")
    monkeypatch.setattr(vault, "_legacy_machine_key", pytest.fail)

    assert vault.open_sealed("legacy", legacy_vault) == _VAULT_FIXTURE_PAYLOAD
    assert legacy_vault.read_text(encoding="utf-8") == original


@pytest.mark.parametrize("failure", [
    pytest.param("dpapi", marks=pytest.mark.windows_only(reason="Fallo del adaptador DPAPI al migrar")),
    "replace",
])
def test_vault_preserves_legacy_envelope_on_migration_failure(
    legacy_vault, monkeypatch, caplog, failure, test_vault_cipher,
):
    original = legacy_vault.read_bytes()
    caplog.set_level("INFO", logger=vault.__name__)
    with monkeypatch.context() as patch:
        if failure == "dpapi":
            patch.setattr(vault, "_crypt32_dll", lambda: None)
            with pytest.raises(ValueError, match="DPAPI"):
                vault.open_sealed("legacy", legacy_vault)
        else:
            replace = os.replace

            def fail_replace(src, dst):
                if dst == legacy_vault:
                    raise OSError("reemplazo simulado")
                return replace(src, dst)

            patch.setattr(os, "replace", fail_replace)
            with pytest.raises(OSError, match="reemplazo simulado"):
                vault.open_sealed("legacy", legacy_vault)
    assert legacy_vault.read_bytes() == original
    assert list(legacy_vault.parent.iterdir()) == [legacy_vault]
    assert not caplog.messages
    assert vault.open_sealed("legacy", legacy_vault) == _VAULT_FIXTURE_PAYLOAD
    assert json.loads(legacy_vault.read_bytes())["kind"] == "dpapi"


def test_vault_rejects_tampered_legacy_payload(legacy_vault):
    raw = json.loads(legacy_vault.read_bytes())
    buf = bytearray(base64.b64decode(raw["data"]))
    buf[-1] ^= 1
    raw["data"] = base64.b64encode(buf).decode("ascii")
    legacy_vault.write_text(json.dumps(raw), encoding="utf-8")
    original = legacy_vault.read_bytes()

    with pytest.raises(ValueError, match="payload del vault corrupto o clave distinta"):
        vault.open_sealed("legacy", legacy_vault)
    assert legacy_vault.read_bytes() == original


@pytest.mark.windows_only(reason="Rechazo de un blob de DPAPI real manipulado")
def test_vault_rejects_tampered_payload(tmp_path):
    path = tmp_path / "conn.json"
    payload = {"access_token": "abc"}
    vault.seal("github", path, payload)
    assert vault.open_sealed("github", path) == payload
    raw = json.loads(path.read_text(encoding="utf-8"))
    data = bytearray(base64.b64decode(raw["data"]))
    data[-1] ^= 1
    raw["data"] = base64.b64encode(data).decode("ascii")
    path.write_text(json.dumps(raw), encoding="utf-8")
    with pytest.raises(ValueError):
        vault.open_sealed("github", path)


@pytest.mark.parametrize("payload", ["{bad", "[]", "{}", '{"kind":"dpapi"}'])
def test_vault_corruption_is_not_a_missing_connection(tmp_path, payload):
    path = tmp_path / "conn.json"
    path.write_text(payload, encoding="utf-8")
    with pytest.raises(ValueError, match="vault"):
        vault.open_sealed("github", path)
    assert path.read_text(encoding="utf-8") == payload


def test_vault_missing_returns_none(tmp_path):
    assert vault.open_sealed("github", tmp_path / "none.json") is None


def test_missing_or_invalid_provider_catalog_is_an_error(tmp_path):
    from backend.core.integrations.catalog import load_catalog_providers

    path = tmp_path / "providers.json"
    with pytest.raises(ValueError, match="catálogo"):
        load_catalog_providers(path)
    path.write_text("{}", encoding="utf-8")
    with pytest.raises(ValueError, match="catálogo"):
        load_catalog_providers(path)


def test_provider_specs_loaded():
    specs = connections.load_provider_specs()
    assert "github" in specs
    assert "slack" in specs
    assert specs["github"]["auth"]["token_url"].startswith("https://")


def test_tokens_roundtrip(tmp_path, monkeypatch, test_vault_cipher):
    monkeypatch.setattr(connections, "user_data_path", lambda rel: tmp_path / rel)
    connections.put_tokens("github", {"access_token": "tok", "refresh_token": "r", "expiry_date": 9_999_999_999_999})
    loaded = connections.get_tokens("github")
    assert loaded is not None and loaded["access_token"] == "tok"
    assert connections.status("github")["connected"] is True
    connections.delete_tokens("github")
    assert connections.get_tokens("github") is None


def test_unknown_provider_rejected():
    with pytest.raises(ValueError, match="desconocido"):
        connections.put_tokens("nope", {"access_token": "x"})


def test_fresh_access_token_refreshes(tmp_path, monkeypatch, test_vault_cipher):
    monkeypatch.setattr(connections, "user_data_path", lambda rel: tmp_path / rel)
    connections.put_tokens(
        "github",
        {
            "access_token": "old",
            "refresh_token": "r",
            "client_id": "cid",
            "client_secret": "cs",
            "expiry_date": 1,
        },
    )
    calls: list[dict] = []

    def fake_post(url, fields, basic):
        calls.append({"url": url, "fields": fields})
        return {"access_token": "new-tok", "expires_in": 3600}

    monkeypatch.setattr(connections, "_post_form", fake_post)
    assert connections.fresh_tokens("github")["access_token"] == "new-tok"
    assert calls[0]["url"] == connections.load_provider_specs()["github"]["auth"]["token_url"]
    tokens = connections.get_tokens("github")
    assert tokens is not None and tokens["access_token"] == "new-tok"


def test_fresh_access_token_requires_connection(tmp_path, monkeypatch):
    monkeypatch.setattr(connections, "user_data_path", lambda rel: tmp_path / rel)
    with pytest.raises(ValueError, match="Sin conexión"):
        connections.fresh_tokens("github")["access_token"]


@pytest.fixture()
def expired_connection(tmp_path, monkeypatch, test_vault_cipher):
    monkeypatch.setattr(connections, "user_data_path", lambda rel: tmp_path / rel)
    monkeypatch.setattr(vault, "user_data_path", lambda rel: tmp_path / rel)
    connections.put_tokens("zoom", {
        "access_token": "old", "refresh_token": "old-refresh", "client_id": "client", "expiry_date": 1,
    })
    return "zoom"


@pytest.mark.parametrize("change", ["disconnect", "replace"])
def test_refresh_cannot_restore_changed_connection(expired_connection, monkeypatch, change):
    provider = expired_connection
    entered, release = threading.Event(), threading.Event()
    results = []

    def post(*args):
        entered.set()
        assert release.wait(3)
        return {"access_token": "refreshed", "refresh_token": "new-refresh", "expires_in": 3600}

    def refresh():
        try:
            results.append(connections.fresh_tokens(provider)["access_token"])
        except ValueError as exc:
            results.append(exc)

    monkeypatch.setattr(connections, "_post_form", post)
    worker = threading.Thread(target=refresh)
    worker.start()
    try:
        assert entered.wait(3)
        if change == "disconnect":
            connections.delete_tokens(provider)
        else:
            connections.put_tokens(provider, {"access_token": "replacement"})
    finally:
        release.set()
        worker.join(timeout=3)
    assert not worker.is_alive()
    assert len(results) == 1 and isinstance(results[0], ValueError)
    tokens = connections.get_tokens(provider)
    assert tokens is None if change == "disconnect" else tokens["access_token"] == "replacement"


def test_concurrent_refresh_reuses_rotated_token(expired_connection, monkeypatch):
    entered, release = threading.Event(), threading.Event()
    calls, results = [], []

    def post(url, fields, basic):
        calls.append(fields["refresh_token"])
        if len(calls) > 1:
            raise ValueError("invalid_grant")
        entered.set()
        assert release.wait(3)
        return {"access_token": "refreshed", "refresh_token": "new-refresh", "expires_in": 3600}

    def refresh():
        try:
            results.append(connections.fresh_tokens(expired_connection)["access_token"])
        except ValueError as exc:
            results.append(exc)

    monkeypatch.setattr(connections, "_post_form", post)
    first, second = threading.Thread(target=refresh), threading.Thread(target=refresh)
    first.start()
    try:
        assert entered.wait(3)
        second.start()
        second.join(timeout=0.1)
    finally:
        release.set()
        first.join(timeout=3)
        if second.ident is not None:
            second.join(timeout=3)
    assert not first.is_alive() and not second.is_alive()
    assert calls == ["old-refresh"]
    assert results == ["refreshed", "refreshed"]
