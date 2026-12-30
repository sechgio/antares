import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from backend.core.agent import leases, memory
from backend.core.exceptions import ValidationError
from backend.handlers import agent_internal
from tests.test_agent_memory_search import reopen_memory as reopen_memory
from tests.test_agent_memory_search import store as store


@pytest.fixture()
def provider():
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append((self.headers.get("Authorization"), body))
            rows = [{"index": i, "embedding": [1, 0] if "auto" in t or "Vehículo" in t else [0, 1]}
                    for i, t in enumerate(body["input"])]
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"data": rows[::-1]}).encode())

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1/embeddings", requests
        finally:
            server.shutdown()
            thread.join()


def test_agent_embedding_settings_survive_restart_and_bind_key_to_endpoint(
        store, provider, reopen_memory, monkeypatch, tmp_path, test_vault_cipher):
    from backend.core.agent import memory_embeddings

    path = tmp_path / "embeddings.dpapi"
    monkeypatch.setattr(memory_embeddings, "user_data_path", lambda _: path)
    monkeypatch.setattr(leases, "_prompt_password", lambda *args: "test-value")
    url, requests = provider
    read = agent_internal.HANDLERS["agent_embeddings_get"]
    save = agent_internal.HANDLERS["agent_internal_embeddings_set"]
    assert not read({})["enabled"]
    params = {"enabled": True, "provider": "local", "url": url, "model": "v1", "parent": "1"}
    saved = save({**params, "key_action": "replace"})
    assert saved == read({}) and saved["has_key"]
    assert "test-value" not in str(saved) and b"test-value" not in path.read_bytes()
    car = memory.memory_for(store).remember("s1", {"kind": "fact", "title": "Vehículo", "content": "Placa ABC"})
    mem = reopen_memory()
    assert mem.search("auto")[0]["id"] == car["id"]
    assert requests[0][0] == "Bearer test-value"
    context = agent_internal.HANDLERS["agent_internal_memory_context"]
    payload = {"session_id": "s1", "text": "auto"}
    assert context(payload)["semantic_search"]
    requests.clear()
    assert not context({**payload, "incognito": True}).get("semantic_search")
    assert not requests
    context({**payload, "incognito": False, "text": "auto, mi contraseña es ejemplo123"})
    assert "ejemplo123" not in str(requests)
    similarity = agent_internal.HANDLERS["agent_internal_memory_similarity"]
    batch = {"query": "auto", "texts": ["Vehículo de reparto", "Almacén"]}
    assert similarity(batch)["scores"] == [1.0, 0.0]
    assert requests[-1][0] == "Bearer test-value"
    safe_batch = {**batch, "texts": ["Vehículo token=[REDACTADO]", "Vehículo contraseña=privada"]}
    assert similarity(safe_batch)["scores"] == [1.0, 0.0]
    assert "privada" not in str(requests)
    requests.clear()
    assert not save({**params, "url": url + "/other", "model": "v2"})["has_key"]
    assert mem.search("auto")[0]["id"] == car["id"]
    assert all(auth is None for auth, _ in requests)
    assert any("Vehículo" in str(body["input"]) for _, body in requests)
    for bad in ("https://example.org", "http://localhost@evil.test", url + "?key=x"):
        with pytest.raises(ValidationError):
            save({**params, "url": bad})
    with pytest.raises(ValidationError):
        save({**params, "provider": "remote", "url": "http://example.org/v1/embeddings"})
    save({**params, "enabled": False})
    requests.clear()
    assert not similarity(batch)["scores"]
    assert not reopen_memory().search("auto")
    assert mem.search("vehículo") and not requests

def test_app_can_disable_legacy_provider_without_a_model(monkeypatch, tmp_path, test_vault_cipher):
    from backend.core.agent import memory_embeddings

    monkeypatch.setattr(memory_embeddings, "user_data_path", lambda _: tmp_path / "embeddings.dpapi")
    monkeypatch.setenv("ANTARES_MEMORY_EMBEDDINGS", "1")
    monkeypatch.setenv("ANTARES_MEMORY_EMBEDDINGS_URL", "http://127.0.0.1:11434/v1/embeddings")
    monkeypatch.delenv("ANTARES_MEMORY_EMBEDDINGS_MODEL", raising=False)
    read = agent_internal.HANDLERS["agent_embeddings_get"]
    save = agent_internal.HANDLERS["agent_internal_embeddings_set"]
    assert read({})["enabled"]
    save({"provider": "local", "url": read({})["url"], "model": "", "enabled": False, "parent": "1"})
    assert not read({})["enabled"]
