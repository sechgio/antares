from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from backend.core.agent import agent_tools, design_project
from backend.core.design.canvas import DesignCanvasStore


@pytest.fixture
def bound(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[DesignCanvasStore, str, list[Any]]:
    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_project.canvas_module, "get_canvas_store", lambda: store)
    sent: list[Any] = []
    monkeypatch.setattr(design_project, "send_notification", lambda method, params: sent.append((method, params)))
    canvas = store.create_empty("App")
    store.bind_session(canvas["id"], "sess1")
    return store, canvas["id"], sent


class _Store:
    def drafts_dir(self, session_id: str) -> Path:
        return Path(session_id)


def _run(name: str, args: dict[str, Any], session: str = "sess1") -> dict[str, Any]:
    return agent_tools.run(name, args, _Store(), session)  # type: ignore[arg-type]


def test_tools_are_registered_and_ungated() -> None:
    for name in design_project.NAMES:
        assert agent_tools.SPECS[name]["module"] == "design"
        assert name in agent_tools.READ_TOOLS


def test_project_access_is_limited_to_the_bound_conversation(bound: tuple[DesignCanvasStore, str, list[Any]]) -> None:
    store, canvas_id, sent = bound
    before = store.get(canvas_id)
    with pytest.raises(ValueError, match="proyecto de Design"):
        _run("design_board_write", {"name": "Home.html", "html": "<p>x</p>"}, session="otra")
    assert design_project.project_title("sess1") == "App"
    assert design_project.project_title("otra") is None
    assert store.get(canvas_id) == before
    assert sent == []


def test_write_edit_read_delete_notify(bound: tuple[DesignCanvasStore, str, list[Any]]) -> None:
    store, canvas_id, sent = bound
    out = _run(
        "design_board_write",
        {"name": "Home.html", "title": "Inicio", "w": 390, "h": 844, "html": "<h1>Hola</h1><script>x()</script>"},
    )
    assert [b["name"] for b in out["boards"]] == ["Home.html"]
    second = _run("design_board_write", {"name": "Detail.html", "html": "<p>b</p>"})
    detail = second["boards"][1]
    assert detail["x"] == 390 + 80
    _run("design_board_edit", {"name": "Home.html", "edits": [{"find": "Hola", "replace": "Buenas"}]})
    read = _run("design_project_read", {"boards": ["Home.html"], "guide": True})
    assert read["html"]["Home.html"] == "<h1>Buenas</h1>"
    assert "fragmento HTML" in read["guide"]
    with pytest.raises(ValueError, match="2 veces"):
        store.update(canvas_id, lambda d: d["boards"]["Home.html"].update(html="<p>a</p><p>a</p>"), "t")
        _run("design_board_edit", {"name": "Home.html", "edits": [{"find": "<p>a</p>", "replace": "b"}]})
    _run("design_notes_write", {"notes": [{"id": "row0", "text": "Onboarding", "kind": "title1", "x": 0, "y": -240}]})
    _run("design_board_delete", {"names": ["Detail.html"]})
    final = store.get(canvas_id)
    assert final is not None
    assert final["order"] == ["Home.html"]
    assert final["notes"]["row0"]["kind"] == "title1"
    assert final["agentSessionId"] == "sess1"
    assert sent and all(method == design_project.CHANGED for method, _ in sent)
    assert sent[-1][1]["revision"] == final["revision"]
    assert len(store.history(canvas_id)) >= 5


def test_new_board_requires_html(bound: tuple[DesignCanvasStore, str, list[Any]]) -> None:
    with pytest.raises(ValueError, match="necesita html"):
        _run("design_board_write", {"name": "Empty.html", "title": "x"})


def test_read_reports_what_the_person_selected(bound: tuple[DesignCanvasStore, str, list[Any]]) -> None:
    store, canvas_id, _sent = bound
    _run("design_board_write", {"name": "Home.html", "html": "<h1>Hola</h1>"})
    assert "selection" not in _run("design_project_read", {})
    store.set_view(canvas_id, "Home.html", "div > h1", "<h1> «Hola»")
    assert _run("design_project_read", {})["selection"] == {
        "board": "Home.html",
        "path": "div > h1",
        "label": "<h1> «Hola»",
    }
    _run("design_board_delete", {"names": ["Home.html"]})
    assert "selection" not in _run("design_project_read", {})
    store.set_view(canvas_id, "")
    assert store.view(canvas_id) is None
    with pytest.raises(ValueError):
        store.set_view(canvas_id, "../x.html")


def test_agent_sees_image_references_not_base64(bound: tuple[DesignCanvasStore, str, list[Any]]) -> None:
    import base64

    store, canvas_id, _sent = bound
    image = "data:image/png;base64," + base64.b64encode(bytes(range(256)) * 8).decode("ascii")
    _run("design_board_write", {"name": "Home.html", "html": f'<img src="{image}" alt="logo">'})
    html = _run("design_project_read", {"boards": ["Home.html"]})["html"]["Home.html"]
    assert "base64" not in html and html.startswith('<img src="img/') and html.endswith('.png" alt="logo">')
    _run("design_board_edit", {"name": "Home.html", "edits": [{"find": 'alt="logo"', "replace": 'alt="Logo"'}]})
    canvas = store.get(canvas_id)
    assert canvas is not None
    shown = store.inline(canvas)["boards"]["Home.html"]["html"]
    assert shown == f'<img src="{image}" alt="Logo">'
