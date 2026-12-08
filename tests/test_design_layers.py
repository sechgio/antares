from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from backend.core.agent import agent_tools, design_project
from backend.core.design import layer_ops, layers
from backend.core.design.canvas import DesignCanvasStore, frame_document

BOARD = """<style>:host { background: #fff }</style>
<div style="padding: 40px; display: flex">
<h1 style="margin: 0">Arc &amp; lamp</h1>
<p>Warm <b>light</b></p>
<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>
<ul><li>a<li>b</ul>
</div>"""


def _ids(source: str) -> list[str]:
    return layers.layer_ids(source)


def test_stamp_gives_unique_ids_and_keeps_markup() -> None:
    stamped = layers.stamp(BOARD)
    ids = _ids(stamped)
    assert len(ids) == len(set(ids)) == 8
    assert 'viewBox="0 0 24 24"' in stamped
    assert '<path d="M0 0"/>' in stamped
    assert layers.stamp(stamped) == stamped


def test_stamp_replaces_duplicated_ids() -> None:
    copied = '<p data-id="a1">x</p><p data-id="a1">y</p>'
    ids = _ids(layers.stamp(copied))
    assert ids[0] == "a1" and ids[1] != "a1"


def test_implicit_list_items_are_siblings() -> None:
    outline = layers.outline(layers.stamp(BOARD))
    items = [line for line in outline.splitlines() if line.strip().startswith("li ")]
    assert len({line.index("li") for line in items}) == 1


def test_operations_edit_by_id() -> None:
    stamped = layers.stamp(BOARD)
    div, h1, paragraph = _ids(stamped)[:3]
    result = layer_ops.apply(
        stamped,
        [
            {"op": "set_text", "id": h1, "text": "Nuevo <título>"},
            {"op": "set_styles", "id": h1, "styles": {"font-size": "48px", "margin": None}},
            {"op": "insert_html", "parent_id": div, "before_id": h1, "html": "<span>badge</span>"},
            {"op": "duplicate", "id": paragraph},
            {"op": "set_attributes", "id": div, "attributes": {"onclick": "x()", "data-name": "Hero"}},
        ],
    )
    html = result["html"]
    assert "Nuevo &lt;título&gt;" in html
    assert 'style="font-size: 48px"' in html
    assert html.index("badge") < html.index("Nuevo")
    assert html.count("Warm") == 2
    assert "onclick" not in html and 'data-name="Hero"' in html
    assert len(result["created"]) == 2
    duplicate = result["duplicates"][0]
    assert duplicate["source"] == paragraph and duplicate["id"] != paragraph
    assert [layer["text"] for layer in duplicate["text_layers"]] == ["Warm", "light"]
    assert any("onclick" in reason for reason in result["dropped"])
    assert len(set(_ids(html))) == len(_ids(html))


def test_move_and_delete() -> None:
    stamped = layers.stamp(BOARD)
    div, h1, paragraph = _ids(stamped)[:3]
    moved = layer_ops.apply(stamped, [{"op": "move", "id": h1, "parent_id": div, "before_id": None}])["html"]
    assert moved.index("Warm") < moved.index("Arc")
    gone = layer_ops.apply(moved, [{"op": "delete", "id": paragraph}])["html"]
    assert "Warm" not in gone
    with pytest.raises(ValueError, match="dentro de sí misma"):
        layer_ops.apply(stamped, [{"op": "move", "id": div, "parent_id": h1}])


def test_batch_is_atomic_and_names_the_failing_operation() -> None:
    stamped = layers.stamp(BOARD)
    div, h1 = _ids(stamped)[:2]
    with pytest.raises(ValueError, match=r"operations\[1\] \(set_text sobre la capa " + div):
        layer_ops.apply(stamped, [{"op": "set_text", "id": h1, "text": "ok"}, {"op": "set_text", "id": div, "text": "x"}])
    with pytest.raises(ValueError, match="no existe la capa nope"):
        layer_ops.apply(stamped, [{"op": "delete", "id": "nope"}])


def test_unsafe_values_are_refused_or_dropped() -> None:
    stamped = layers.stamp(BOARD)
    div = _ids(stamped)[0]
    with pytest.raises(ValueError, match="mal formado"):
        layer_ops.apply(stamped, [{"op": "set_styles", "id": div, "styles": {"color": "red; background: blue"}}])
    result = layer_ops.apply(
        stamped,
        [
            {"op": "set_attributes", "id": div, "attributes": {"href": "javascript:alert(1)"}},
            {"op": "set_styles", "id": div, "styles": {"background": "url(javascript:x)"}},
            {"op": "insert_html", "parent_id": div, "html": "<p>a</p><script>x()</script>"},
        ],
    )
    assert "javascript" not in result["html"] and "<script" not in result["html"]
    assert len(result["dropped"]) == 3


def test_find_and_outline() -> None:
    stamped = layers.stamp(BOARD)
    found = layers.find(stamped, text="light")
    assert found["total"] == 1 and found["matches"][0]["tag"] == "b"
    outline = layers.outline(stamped, depth=1)
    assert outline.splitlines()[0].startswith("div ") and "+4 hijos" in outline


def test_frame_document_matches_the_editor_frame() -> None:
    document = frame_document("<style>:host{color:red}</style><script>x()</script><p>a</p>")
    assert ":root>body{color:red}" in document
    assert "<script" not in document
    assert "script-src 'none'" in document


@pytest.fixture
def bound(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[DesignCanvasStore, str]:
    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_project.canvas_module, "get_canvas_store", lambda: store)
    monkeypatch.setattr(design_project, "send_notification", lambda method, params: None)
    canvas = store.create_empty("App")
    store.bind_session(canvas["id"], "sess1")
    design_project._reviews_owed.clear()
    return store, canvas["id"]


class _Store:
    def drafts_dir(self, session_id: str) -> Path:
        return Path(session_id)


def _run(name: str, args: dict[str, Any]) -> dict[str, Any]:
    return agent_tools.run(name, args, _Store(), "sess1")  # type: ignore[arg-type]


def test_layer_tools_read_stamp_and_edit(bound: tuple[DesignCanvasStore, str]) -> None:
    store, canvas_id = bound
    _run("design_board_write", {"name": "Home.html", "html": BOARD})
    read = _run("design_layers_read", {"name": "Home.html"})
    saved = store.get(canvas_id)
    assert saved is not None
    ids = _ids(saved["boards"]["Home.html"]["html"])
    assert read["revision"] == saved["revision"] and ids[0] in read["outline"]
    again = _run("design_layers_read", {"name": "Home.html", "find": {"tag": "h1"}})
    assert again["revision"] == read["revision"] and again["matches"][0]["id"] == ids[1]
    edited = _run("design_layers_edit", {"name": "Home.html", "operations": [{"op": "set_text", "id": ids[1], "text": "Hola"}]})
    assert edited["revision"] == read["revision"] + 1
    assert "Hola" in store.get(canvas_id)["boards"]["Home.html"]["html"]  # type: ignore[index]
    with pytest.raises(ValueError, match="El lienzo cambió"):
        _run("design_layers_edit", {"name": "Home.html", "expected_revision": 0,
                                    "operations": [{"op": "delete", "id": ids[1]}]})


def test_review_verdict_is_owed_after_a_screenshot(bound: tuple[DesignCanvasStore, str]) -> None:
    _run("design_board_write", {"name": "Home.html", "html": BOARD})
    document = design_project.board_document("sess1", "Home.html", review=True)
    assert document["w"] == 640 and "<!doctype html>" in document["html"] and document["review"]
    assert "notice" in _run("design_board_write", {"name": "Home.html", "title": "Inicio"})
    assert "notice" not in _run("design_board_write", {"name": "Home.html", "title": "Otra"})
    design_project.board_document("sess1", "Home.html", review=True)
    assert "notice" not in _run("design_board_write", {"name": "Home.html", "title": "Ya", "verdict": "Bien"})
    design_project.board_document("sess1", "Home.html", review=False)
    assert "notice" not in _run("design_board_write", {"name": "Home.html", "title": "Medido"})
    with pytest.raises(ValueError, match="No existe el artboard"):
        design_project.board_document("sess1", "Nope.html", review=True)


def test_guide_carries_the_method(bound: tuple[DesignCanvasStore, str]) -> None:
    guide = _run("design_project_read", {"guide": True})["guide"]
    assert "Brief antes de la primera escritura" in guide and "design_board_screenshot" in guide


def test_selection_path_resolves_to_its_layer(bound: tuple[DesignCanvasStore, str]) -> None:
    store, canvas_id = bound
    stamped = layers.stamp(BOARD)
    ids = _ids(stamped)
    assert layers.resolve_path(stamped, "div > p") == ids[2]
    assert layers.resolve_path(stamped, "div > ul > li:nth-of-type(2)") == ids[-1]
    assert layers.resolve_path(stamped, "div > p:nth-of-type(3)") == ""
    assert layers.resolve_path(stamped, "div > [weird]") == ""
    _run("design_board_write", {"name": "Home.html", "html": stamped})
    store.set_view(canvas_id, "Home.html", "div > h1", "<h1>")
    assert _run("design_project_read", {})["selection"]["id"] == ids[1]


def test_change_notifications_name_the_board_and_touched_layers(
    bound: tuple[DesignCanvasStore, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(design_project, "send_notification", lambda method, params: sent.append(params))
    _run("design_board_write", {"name": "Home.html", "html": BOARD})
    assert sent[-1]["board"] == "Home.html" and "layers" not in sent[-1]
    read = _run("design_layers_read", {"name": "Home.html"})
    assert "board" not in sent[-1]
    title = read["outline"].splitlines()[1].split()[1]
    edited = _run(
        "design_layers_edit",
        {"name": "Home.html", "operations": [
            {"op": "set_text", "id": title, "text": "Hola"},
            {"op": "insert_html", "html": "<p>Nuevo</p>"},
            {"op": "delete", "id": title},
        ]},
    )
    assert sent[-1]["layers"] == [title, *edited["created"]]
    assert sent[-1]["revision"] == edited["revision"]
    _run("design_notes_write", {"notes": [{"id": "n1", "text": "x", "x": 0, "y": 0}]})
    assert "board" not in sent[-1]
