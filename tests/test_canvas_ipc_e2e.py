from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from tests.conftest import await_ready, spawn_backend, stop_backend


def _user_data_env(tmp_path: Path) -> dict[str, str]:
    env = os.environ.copy()
    if sys.platform == "win32":
        env["LOCALAPPDATA"] = str(tmp_path)
    elif sys.platform == "darwin":
        env["HOME"] = str(tmp_path)
    else:
        env["XDG_DATA_HOME"] = str(tmp_path)
    return env


@pytest.fixture
def backend(tmp_path: Path):
    proc, stderr_lines = spawn_backend(_user_data_env(tmp_path))
    await_ready(proc, stderr_lines)
    yield proc, stderr_lines
    stop_backend(proc)


def _rpc_call(proc: subprocess.Popen, method: str, params: dict, timeout: float = 5.0) -> dict:
    req_id = str(int(time.time() * 1000))
    request = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}
    proc.stdin.write(json.dumps(request) + "\n")
    proc.stdin.flush()

    start = time.time()
    while time.time() - start < timeout:
        line = proc.stdout.readline()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        if msg.get("id") == req_id:
            return msg
    pytest.fail(f"No response for {method} within {timeout}s")


def _text_layer(layer_id: str, name: str, value: str) -> dict:
    return {
        "id": layer_id,
        "type": "text",
        "name": name,
        "value": value,
        "locked": False,
        "cssVars": {
            "--width": "40mm",
            "--height": "10mm",
            "--translate-x": "10mm",
            "--translate-y": "10mm",
        },
    }


class TestCanvasIpcE2E:

    def test_agent_can_lay_out_an_a4_in_one_call_and_read_exact_content(self, backend):
        proc, _stderr = backend
        doc = _rpc_call(proc, "canvas_create", {"name": "A4 del agente"})["result"]["document"]
        layers = []
        for index, name in enumerate(["Cabecera", "Título", "Subtítulo", "Cuerpo"]):
            layers.append({
                "type": "rect" if index == 0 else "text", "name": name, "pageIndex": 0,
                "value": "" if index == 0 else f"Texto {index}",
                "cssVars": {"--translate-x": "10mm", "--translate-y": f"{10 + index * 30}mm",
                            "--width": "190mm", "--height": "20mm", "--font-size": "14pt",
                            "--font-family": "Arial", "--color": "#123456", "--background-color": "#abcdef",
                            "--text-align": "center", "--border-radius": "2mm", "--opacity": "0.9"},
            })
        params = {"id": doc["id"], "expected_updated_at": doc["updatedAt"], "layers": layers}
        response = _rpc_call(proc, "agent_canvas_apply_layers", params)
        assert "result" in response, response
        result = response["result"]
        assert result["updatedAt"] != doc["updatedAt"]
        assert [item["name"] for item in result["createdLayers"]] == [item["name"] for item in layers]
        persisted = _rpc_call(proc, "canvas_get", {"id": doc["id"]})["result"]["document"]
        assert persisted["layers"] == result["layers"]
        assert persisted["updatedAt"] == result["updatedAt"]
        for expected, actual in zip(layers, persisted["layers"][1:], strict=True):
            assert all(actual[key] == value for key, value in expected.items())
        stale = _rpc_call(proc, "agent_canvas_apply_layers", params)
        assert stale["error"]["category"] == "RESOURCE_LOCKED"

    def test_conditional_save_rejects_stale_revision(self, backend) -> None:
        proc, _stderr = backend
        base = _rpc_call(proc, "canvas_create", {"name": "Base"})["result"]["document"]
        local = {**base, "name": "Local", "updatedAt": "2099-01-01T00:00:00Z"}
        saved = _rpc_call(proc, "canvas_save", {"document": local, "touch": False})["result"]["document"]
        assert saved == local
        listed = _rpc_call(proc, "canvas_list", {})["result"]["documents"]
        assert listed[0]["updatedAt"] == local["updatedAt"]
        stale = _rpc_call(proc, "canvas_save", {
            "document": {**base, "name": "Remote"},
            "touch": False,
            "expected_updated_at": base["updatedAt"],
        })
        assert stale.get("error", {}).get("category") == "RESOURCE_LOCKED", stale
        current = _rpc_call(proc, "canvas_get", {"id": base["id"]})["result"]["document"]
        assert "cambió" in stale["error"]["message"]
        assert current == local
        accepted = _rpc_call(proc, "canvas_save", {
            "document": {**current, "name": "Remote"}, "touch": False, "slim": True,
            "expected_updated_at": current["updatedAt"],
        })
        assert accepted["result"]["document"]["name"] == "Remote"

    def test_canvas_full_crud_roundtrip(self, backend) -> None:
        proc, _stderr = backend

        assert _rpc_call(proc, "canvas_bootstrap", {})["result"] == {"documents": [], "document": None}

        resp = _rpc_call(proc, "canvas_create", {"name": "E2E"})
        assert "result" in resp, resp
        doc = resp["result"]["document"]
        doc_id = doc["id"]
        assert doc["name"] == "E2E"
        assert doc["version"] == 2
        assert doc["updatedAt"]
        assert doc["page"] == {"widthMm": 210, "heightMm": 297}
        assert [layer["type"] for layer in doc["layers"]] == ["frame"]

        doc["layers"].append(_text_layer("e2e-layer-1", "Hola", "Hola mundo"))
        resp = _rpc_call(proc, "canvas_save", {"document": doc})
        assert "result" in resp, resp
        saved = resp["result"]["document"]
        assert saved["id"] == doc_id
        assert any(lyr["id"] == "e2e-layer-1" for lyr in saved["layers"])

        large_text = "x" * 200_000
        saved["layers"].append(_text_layer("e2e-layer-large", "Big", large_text))
        slim_save = _rpc_call(proc, "canvas_save", {"document": saved, "slim": True})["result"]
        assert slim_save["slim"] is True
        meta = slim_save["document"]
        assert meta["id"] == doc_id
        assert meta["name"] == "E2E"
        assert meta["updatedAt"]
        assert set(meta) <= {"id", "name", "updatedAt", "version", "page", "pages"}

        resp = _rpc_call(proc, "canvas_list", {})
        assert "result" in resp, resp
        items = resp["result"]["documents"]
        assert len(items) == 1
        assert items[0]["id"] == doc_id
        assert items[0]["name"] == "E2E"

        resp = _rpc_call(proc, "canvas_get", {"id": doc_id})
        assert "result" in resp, resp
        fetched = resp["result"]["document"]
        assert fetched["id"] == doc_id
        assert any(
            lyr["id"] == "e2e-layer-1" and lyr["type"] == "text" and lyr["value"] == "Hola mundo"
            for lyr in fetched["layers"]
        )
        assert next(lyr for lyr in fetched["layers"] if lyr["id"] == "e2e-layer-large")["value"] == large_text
        assert _rpc_call(proc, "canvas_bootstrap", {})["result"] == {"documents": items, "document": fetched}

        resp = _rpc_call(proc, "canvas_duplicate", {"id": doc_id})
        assert "result" in resp, resp
        dup = resp["result"]["document"]
        dup_id = dup["id"]
        assert dup_id != doc_id
        assert dup["name"].startswith("E2E")
        assert any(lyr["type"] == "text" for lyr in dup["layers"])

        resp = _rpc_call(proc, "canvas_list", {})
        assert "result" in resp, resp
        ids = {d["id"] for d in resp["result"]["documents"]}
        assert ids == {doc_id, dup_id}

        resp = _rpc_call(proc, "canvas_delete", {"id": doc_id})
        assert "result" in resp, resp
        assert resp["result"]["success"] is True
        assert resp["result"]["deleted_id"] == doc_id

        resp = _rpc_call(proc, "canvas_get", {"id": doc_id})
        assert resp["error"]["category"] == "NOT_FOUND"
        assert "Documento no encontrado" in resp["error"]["message"]
        assert resp["error"]["details"] == {"local_absence_confirmed": True}

        resp = _rpc_call(proc, "canvas_delete", {"id": doc_id})
        assert resp["error"]["category"] == "NOT_FOUND"
        assert "Documento no encontrado" in resp["error"]["message"]

        resp = _rpc_call(proc, "canvas_list", {})
        assert "result" in resp, resp
        remaining = resp["result"]["documents"]
        assert len(remaining) == 1
        assert remaining[0]["id"] == dup_id

        resp = _rpc_call(proc, "canvas_delete", {"id": dup_id})
        assert "result" in resp, resp
        assert resp["result"]["success"] is True

        resp = _rpc_call(proc, "canvas_list", {})
        assert "result" in resp, resp
        assert resp["result"]["documents"] == []
