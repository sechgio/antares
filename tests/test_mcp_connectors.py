"""Complementos con servidor MCP remoto: tokens del proveedor, servidor vinculado y catálogo del agente."""

from __future__ import annotations

import pytest

from backend.core.agent import agent_chat
from backend.core.integrations import connections, mcp_client, mcp_servers, vault
from backend.handlers import integrations


@pytest.fixture()
def store(tmp_path, monkeypatch, test_vault_cipher):
    monkeypatch.setattr(mcp_servers, "user_data_path", lambda rel: tmp_path / rel)
    monkeypatch.setattr(vault, "user_data_path", lambda rel: tmp_path / rel)
    monkeypatch.setattr(connections, "user_data_path", lambda rel: tmp_path / rel)
    return tmp_path


def _put(provider: str, **extra: object) -> None:
    integrations.HANDLERS["connections_token_put"]({
        "provider": provider,
        "tokens": {"access_token": "acc-1", "refresh_token": "ref-1", "client_id": "dyn-client", **extra},
    })


def test_connecting_an_mcp_app_publishes_its_server_and_disconnecting_removes_it(store):
    _put("notion", token_url="https://mcp.notion.com/token", resource="https://mcp.notion.com/mcp")
    server = mcp_servers.get_server("app-notion")
    assert server["provider"] == "notion"
    assert server["url"] == "https://mcp.notion.com/mcp"
    assert [s["id"] for s in mcp_servers.list_servers()] == ["app-notion"]

    integrations.HANDLERS["connections_token_delete"]({"provider": "notion"})
    assert mcp_servers.list_servers() == []


def test_native_apps_do_not_create_mcp_servers(store):
    _put("github")
    assert mcp_servers.list_servers() == []


def test_linked_server_sends_the_provider_bearer(store):
    _put("linear", token_url="https://mcp.linear.app/token")
    headers = mcp_servers._http_headers(mcp_servers.get_server("app-linear"), {})
    assert headers["Authorization"] == "Bearer acc-1"


def test_refresh_uses_the_discovered_token_endpoint_and_resource(store, monkeypatch):
    _put("notion", token_url="https://mcp.notion.com/token", resource="https://mcp.notion.com/mcp")
    calls = []

    def fake_post(url, fields, basic):
        calls.append((url, fields))
        return {"access_token": "acc-2", "expires_in": 3600}

    monkeypatch.setattr(connections, "_post_form", fake_post)
    tokens = connections.fresh_tokens("notion", force=True)
    assert tokens["access_token"] == "acc-2"
    assert tokens["token_url"] == "https://mcp.notion.com/token"
    url, fields = calls[0]
    assert url == "https://mcp.notion.com/token"
    assert fields["resource"] == "https://mcp.notion.com/mcp"
    assert fields["client_id"] == "dyn-client"


def test_token_url_must_be_https(store):
    _put("notion", token_url="http://evil.example/token")
    assert "token_url" not in (connections.get_tokens("notion") or {})


def test_agent_specs_carry_server_id_provider_and_read_only(store, monkeypatch):
    _put("notion", token_url="https://mcp.notion.com/token")
    monkeypatch.setattr(mcp_client, "list_tools_http", lambda url, headers: [
        {"name": "notion-search", "description": "Busca", "annotations": {"readOnlyHint": True}},
        {"name": "notion-create-pages", "description": "Crea"},
    ])
    specs = {s["mcp_tool"]: s for s in agent_chat.tool_specs() if s.get("mcp_server_id") == "app-notion"}
    assert specs["notion-search"]["read_only"] is True
    assert specs["notion-create-pages"]["read_only"] is False
    assert specs["notion-search"]["providers"] == ["notion"]


def test_linked_servers_do_not_count_against_the_user_limit(store, monkeypatch):
    monkeypatch.setattr(mcp_servers, "MAX_SERVERS", 1)
    _put("notion", token_url="https://mcp.notion.com/token")
    mcp_servers.add_server("Propio", "http", url="https://mcp.example.com/mcp")
    with pytest.raises(ValueError, match="Máximo"):
        mcp_servers.add_server("Otro", "http", url="https://mcp.example.com/otro")
