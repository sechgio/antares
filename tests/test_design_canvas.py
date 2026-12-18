from __future__ import annotations

import json
from pathlib import Path

import pytest

from backend.core.design.canvas import MAX_BOARDS, DesignCanvasStore, normalize_canvas
from backend.core.design.canvas_export import canvas_print_html
from backend.core.exceptions import NotFoundError, UnsupportedFormatVersionError, ValidationError
from backend.handlers import design as design_handlers


@pytest.fixture(autouse=True)
def _no_legacy_migration(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(design_handlers, "migrate_legacy_decks_once", lambda *_: None)


def test_normalize_canvas_strips_scripts_and_drops_invalid_entries() -> None:
    canvas = normalize_canvas(
        {
            "id": "c1",
            "title": "  App   móvil ",
            "boards": {
                "Home.html": {"x": 10, "y": 20, "w": 390, "h": 844, "html": "<p>hola</p><script>alert(1)</script>"},
                "../evil.html": {"html": "<p>x</p>"},
                "Other.html": "no es un objeto",
            },
            "order": ["Missing.html", "Home.html"],
            "notes": {
                "n1": {"x": 0, "y": 0, "text": "Idea", "fill": "purple"},
                "row0": {"x": 0, "y": -240, "text": "Onboarding", "kind": "title1"},
                "bad id!": {"text": "x"},
                "n2": {"x": 0},
            },
        }
    )
    assert canvas["title"] == "App móvil"
    assert list(canvas["boards"]) == ["Home.html"]
    assert canvas["boards"]["Home.html"]["html"] == "<p>hola</p>"
    assert canvas["order"] == ["Home.html"]
    assert canvas["notes"]["n1"]["fill"] == "yellow"
    assert canvas["notes"]["row0"] == {"x": 0, "y": -240, "text": "Onboarding", "kind": "title1"}
    assert set(canvas["notes"]) == {"n1", "row0"}


def test_normalize_canvas_clamps_geometry_and_board_count() -> None:
    boards = {f"B{i}.html": {"w": 1, "h": 99_999, "x": "nope"} for i in range(MAX_BOARDS + 5)}
    canvas = normalize_canvas({"boards": boards})
    assert len(canvas["boards"]) == MAX_BOARDS
    first = canvas["boards"]["B0.html"]
    assert (first["x"], first["w"], first["h"]) == (0, 40, 8_000)
    assert canvas["id"]


def test_normalize_canvas_refuses_newer_format() -> None:
    with pytest.raises(UnsupportedFormatVersionError):
        normalize_canvas({"version": 2, "id": "c1"})


def test_store_round_trip_keeps_newer_files_listed(tmp_path: Path) -> None:
    store = DesignCanvasStore(tmp_path)
    created = store.create_empty("Nuevo")
    created["boards"] = {"Home.html": {"x": 0, "y": 0, "w": 390, "h": 844, "html": "<p>hola</p>"}}
    saved = store.save(created)["canvas"]
    assert saved["revision"] == created["revision"] + 1
    reopened = store.get(created["id"])
    assert reopened == saved
    assert store.get(created["id"]) == reopened
    (tmp_path / "future.json").write_text(
        json.dumps({"version": 9, "id": "future", "title": "Futuro"}), encoding="utf-8"
    )
    listed = {item["id"]: item for item in store.list_canvases()}
    assert listed[created["id"]]["boardCount"] == 1
    assert "future" in listed
    with pytest.raises(UnsupportedFormatVersionError):
        store.get("future")
    assert (tmp_path / "future.json").is_file()
    assert store.delete(created["id"]) is True
    assert store.get(created["id"]) is None


@pytest.mark.parametrize("raw", ["{", "[]", "null"])
def test_unreadable_canvas_cannot_be_overwritten(tmp_path, raw):
    store = DesignCanvasStore(tmp_path)
    created = store.create_empty("Nuevo")
    path = tmp_path / f"{created['id']}.json"
    path.write_text(raw, encoding="utf-8")
    with pytest.raises(ValueError, match="lienzo"):
        store.save(created)
    assert path.read_text(encoding="utf-8") == raw
    with pytest.raises(ValueError, match="lienzo"):
        DesignCanvasStore(tmp_path).list_canvases()


def test_failed_history_purge_keeps_the_trash_entry_for_retry(tmp_path, monkeypatch):
    store = DesignCanvasStore(tmp_path)
    doc = store.create_empty("Nuevo")
    store.update(doc["id"], lambda draft: draft.update(title="Editado"), "cambio")
    assert store.history(doc["id"])
    assert store.delete(doc["id"])

    def fail(*args, **kwargs):
        raise PermissionError("locked")

    with monkeypatch.context() as patch:
        patch.setattr("shutil.rmtree", fail)
        with pytest.raises(PermissionError, match="locked"):
            store.purge_deleted(doc["id"])
    assert DesignCanvasStore(tmp_path).purge_deleted(doc["id"])


def test_canvas_handlers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_handlers.design_canvas_module, "get_canvas_store", lambda: store)
    created = design_handlers.design_canvas_create_empty({})["canvas"]
    saved = design_handlers.design_canvas_save({"canvas": {**created, "title": "Editado"}})["canvas"]
    assert saved["title"] == "Editado"
    assert design_handlers.design_canvas_get({"id": created["id"]})["canvas"]["title"] == "Editado"
    assert [c["id"] for c in design_handlers.design_canvas_list({})["canvases"]] == [created["id"]]
    with pytest.raises((ValidationError, ValueError)):
        design_handlers.design_canvas_save({"canvas": {"title": "sin id"}})
    design_handlers.design_canvas_view({"id": created["id"], "board": "Home.html", "path": "h1", "label": "<h1>"})
    assert store.view(created["id"]) == {"board": "Home.html", "path": "h1", "label": "<h1>"}
    design_handlers.design_canvas_view({"id": created["id"]})
    assert store.view(created["id"]) is None
    with pytest.raises(ValidationError):
        design_handlers.design_canvas_view({"id": created["id"], "board": "nope"})
    design_handlers.design_canvas_delete({"id": created["id"]})
    with pytest.raises(NotFoundError):
        design_handlers.design_canvas_get({"id": created["id"]})


def test_store_rejects_stale_saves_and_keeps_binding(tmp_path: Path) -> None:
    store = DesignCanvasStore(tmp_path)
    created = store.create_empty("Nuevo")
    bound = store.bind_session(created["id"], "sess1")
    stale = store.save({**created, "title": "viejo"}, base_revision=created["revision"])
    assert stale["conflict"] is True
    assert stale["canvas"]["revision"] == bound["revision"]
    fresh = store.save({**created, "title": "nuevo", "agentSessionId": "otra"}, base_revision=bound["revision"])[
        "canvas"
    ]
    assert fresh["title"] == "nuevo"
    assert fresh["agentSessionId"] == "sess1"
    assert store.find_by_session("sess1")["id"] == created["id"]
    assert store.find_by_session("nadie") is None


def test_store_update_keeps_history_and_restores(tmp_path: Path) -> None:
    store = DesignCanvasStore(tmp_path)
    created = store.create_empty("Nuevo")
    store.update(created["id"], lambda draft: draft.update(title="Uno"), "cambio 1")
    store.update(created["id"], lambda draft: draft.update(title="Dos"), "cambio 2")
    versions = store.history(created["id"])
    assert [v["reason"] for v in versions] == ["cambio 2", "cambio 1"]
    restored = store.restore(created["id"], versions[0]["versionId"])
    assert restored["title"] == "Uno"
    assert store.get(created["id"])["title"] == "Uno"
    with pytest.raises(ValueError):
        store.restore(created["id"], "../x")


def test_store_save_keeps_agent_revision_and_coalesces_hand_edits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = [1000.0]
    monkeypatch.setattr("backend.core.design.canvas.time.monotonic", lambda: clock[0])
    store = DesignCanvasStore(tmp_path)
    board = {"x": 0, "y": 0, "w": 390, "h": 844, "html": "<p>A</p>"}
    created = store.create_empty("Nuevo")
    first = store.save({**created, "boards": {"Home.html": board}}, base_revision=created["revision"])["canvas"]
    assert store.history(created["id"]) == []

    second = store.save({**first, "title": "a mano 1"}, base_revision=first["revision"])["canvas"]
    clock[0] += 10
    third = store.save({**second, "title": "a mano 2"}, base_revision=second["revision"])["canvas"]
    assert [v["revision"] for v in store.history(created["id"])] == [first["revision"]]

    agent = store.update(
        created["id"], lambda d: d["boards"]["Home.html"].update(html="<p>agente</p>"), "Agente: editar Home.html"
    )
    store.save({**agent, "title": "encima del agente"}, base_revision=agent["revision"])
    versions = store.history(created["id"])
    assert [v["revision"] for v in versions] == [agent["revision"], third["revision"], first["revision"]]
    assert versions[0]["reason"] == "Edición a mano"
    restored = store.restore(created["id"], versions[0]["versionId"])
    assert restored["boards"]["Home.html"]["html"] == "<p>agente</p>"

    after_restore = store.save({**restored, "title": "tras restaurar"}, base_revision=restored["revision"])["canvas"]
    clock[0] += 299
    store.save({**after_restore, "title": "aún pronto"}, base_revision=after_restore["revision"])
    assert store.history(created["id"])[0]["revision"] == restored["revision"]
    clock[0] += 2
    latest = store.get(created["id"])
    store.save({**latest, "title": "más tarde"}, base_revision=latest["revision"])
    assert store.history(created["id"])[0]["revision"] == latest["revision"]


def test_canvas_print_html_gives_each_board_its_own_page() -> None:
    canvas = normalize_canvas(
        {
            "id": "c1",
            "title": "App <b>",
            "boards": {
                "Home.html": {"x": 0, "y": 0, "w": 390, "h": 844, "html": "<style>:host{color:red}</style><p>Hola</p>"},
                "Wide.html": {"x": 500, "y": 0, "w": 1200, "h": 800, "html": "<p>Ancho</p>"},
            },
            "order": ["Wide.html", "Home.html"],
        }
    )
    html = canvas_print_html(canvas)
    assert "@page b0 { size: 1200px 800px" in html
    assert "@page b1 { size: 390px 844px" in html
    assert html.index("Ancho") < html.index("Hola")
    assert "#b1{color:red}" in html
    assert "<title>App &lt;b&gt;</title>" in html


def test_canvas_export_pdf_handler(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_handlers.design_canvas_module, "get_canvas_store", lambda: store)
    printed: list[str] = []
    monkeypatch.setattr(design_handlers, "write_pdf_sanitized", lambda html: printed.append(html) or b"%PDF-1")
    empty = store.create_empty("Vacío")
    with pytest.raises(ValidationError):
        design_handlers.design_canvas_export_pdf({"id": empty["id"]})
    with pytest.raises(NotFoundError):
        design_handlers.design_canvas_export_pdf({"id": "missing"})
    saved = store.save(
        {
            **empty,
            "title": "Mi app",
            "boards": {"A.html": {"x": 0, "y": 0, "w": 100, "h": 100, "html": "<p>A</p>"}},
            "order": ["A.html"],
        }
    )
    result = design_handlers.design_canvas_export_pdf({"id": saved["canvas"]["id"]})
    assert result == {"pdf_base64": "JVBERi0x", "filename": "Mi app.pdf"}
    assert "<p>A</p>" in printed[0]


def _png(size: int, seed: int = 0) -> str:
    import base64
    import random

    data = random.Random(seed).randbytes(size)
    return "data:image/png;base64," + base64.b64encode(data).decode("ascii")


def test_store_keeps_images_as_assets_and_hands_them_back_inline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_handlers.design_canvas_module, "get_canvas_store", lambda: store)
    big, small = _png(3_000_000), _png(100, seed=1)
    html = f'<img src="{big}"><img src="{small}"><div style="background:url({big})"></div>'
    created = design_handlers.design_canvas_create_empty({})["canvas"]
    board = {"x": 0, "y": 0, "w": 390, "h": 844, "html": html}
    saved = design_handlers.design_canvas_save({"canvas": {**created, "boards": {"Home.html": board}}})["canvas"]
    assert saved["boards"]["Home.html"]["html"] == html

    on_disk = (tmp_path / f"{created['id']}.json").read_text(encoding="utf-8")
    assert big not in on_disk and small in on_disk
    assets = list((tmp_path / "assets").iterdir())
    assert len(assets) == 1 and assets[0].suffix == ".png"
    stored = store.get(created["id"])["boards"]["Home.html"]["html"]
    assert stored.count(f"img/{assets[0].name}") == 2
    assert design_handlers.design_canvas_get({"id": created["id"]})["canvas"]["boards"]["Home.html"]["html"] == html


def test_store_reads_legacy_inline_images_and_cleans_unused_assets(tmp_path: Path) -> None:
    store = DesignCanvasStore(tmp_path)
    image = _png(5_000)
    legacy = normalize_canvas(
        {
            "id": "old",
            "title": "Viejo",
            "boards": {"Home.html": {"x": 0, "y": 0, "w": 10, "h": 10, "html": f'<img src="{image}">'}},
        }
    )
    (tmp_path / "old.json").write_text(json.dumps(legacy), encoding="utf-8")
    assert store.get("old")["boards"]["Home.html"]["html"] == f'<img src="{image}">'

    again = store.save(legacy, base_revision=legacy["revision"])["canvas"]
    assert "img/" in again["boards"]["Home.html"]["html"]
    assert store.inline(again)["boards"]["Home.html"]["html"] == f'<img src="{image}">'
    other = store.save({"id": "other", "boards": {"A.html": {"html": f'<img src="{image}">'}}})["canvas"]

    store.delete("old")
    store.delete(other["id"])
    assert len(list((tmp_path / "assets").iterdir())) == 1
    assert store.purge_deleted("old") is True
    assert len(list((tmp_path / "assets").iterdir())) == 1
    store.purge_deleted(other["id"])
    assert list((tmp_path / "assets").iterdir()) == []


def test_store_refuses_board_html_over_the_limit_instead_of_cutting_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_handlers.design_canvas_module, "get_canvas_store", lambda: store)
    created = store.create_empty("Nuevo")
    huge = {"x": 0, "y": 0, "w": 10, "h": 10, "html": "<p>" + "x" * 2_000_001 + "</p>"}
    with pytest.raises(ValidationError, match=r"Home\.html supera"):
        design_handlers.design_canvas_save({"canvas": {**created, "boards": {"Home.html": huge}}})
    with pytest.raises(ValueError, match=r"Home\.html supera"):
        store.update(created["id"], lambda d: d["boards"].update({"Home.html": huge}), "Agente")
    assert store.get(created["id"])["boards"] == {}


def test_canvas_export_png_renders_one_board_at_twice_its_size(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import base64
    import io

    from PIL import Image

    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_handlers.design_canvas_module, "get_canvas_store", lambda: store)
    boards = {
        "Home.html": {
            "x": 0,
            "y": 0,
            "w": 200,
            "h": 100,
            "title": "Portada",
            "html": '<div style="height:100%;background:#ff0000"></div>',
        },
        "Other.html": {"x": 300, "y": 0, "w": 50, "h": 50, "html": "<p>otro</p>"},
    }
    created = store.save({"title": "Lienzo", "boards": boards})["canvas"]
    out = design_handlers.design_canvas_export_png({"id": created["id"], "board": "Home.html"})
    assert out["filename"] == "Portada.png"
    image = Image.open(io.BytesIO(base64.b64decode(out["png_base64"])))
    assert image.size == (400, 200)
    assert image.convert("RGB").getpixel((200, 100)) == (255, 0, 0)
    with pytest.raises(NotFoundError):
        design_handlers.design_canvas_export_png({"id": created["id"], "board": "Nope.html"})


def test_deleted_canvas_goes_to_trash_and_comes_back(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_handlers.design_canvas_module, "get_canvas_store", lambda: store)
    board = {"x": 0, "y": 0, "w": 10, "h": 10, "html": "<p>a</p>"}
    created = store.save({"title": "Receta", "boards": {"Home.html": board}})["canvas"]
    store.update(created["id"], lambda d: d.update(title="Receta 2"), "Agente: título")
    design_handlers.design_canvas_delete({"id": created["id"]})
    assert design_handlers.design_canvas_list({})["canvases"] == []
    [trashed] = design_handlers.design_canvas_trash({})["canvases"]
    assert trashed["name"] == "Receta 2" and trashed["boardCount"] == 1 and trashed["deletedAt"]

    back = design_handlers.design_canvas_trash_restore({"id": created["id"]})["canvas"]
    assert back["title"] == "Receta 2" and "deletedAt" not in back
    assert design_handlers.design_canvas_trash({})["canvases"] == []
    assert len(store.history(created["id"])) == 1
    with pytest.raises(NotFoundError):
        design_handlers.design_canvas_trash_restore({"id": created["id"]})

    design_handlers.design_canvas_delete({"id": created["id"]})
    design_handlers.design_canvas_trash_purge({"id": created["id"]})
    assert design_handlers.design_canvas_trash({})["canvases"] == []
    assert store.history(created["id"]) == []


def test_trash_forgets_after_thirty_days_but_never_on_an_unreadable_date(tmp_path: Path) -> None:
    store = DesignCanvasStore(tmp_path)
    old = store.save({"id": "old", "title": "Viejo"})["canvas"]
    odd = store.save({"id": "odd", "title": "Raro"})["canvas"]
    fresh = store.save({"id": "fresh", "title": "Nuevo"})["canvas"]
    for canvas in (old, odd, fresh):
        store.delete(canvas["id"])
    trash = tmp_path / ".trash"
    for name, stamp in (("old", "2000-01-01T00:00:00.000Z"), ("odd", "ayer")):
        data = json.loads((trash / f"{name}.json").read_text(encoding="utf-8"))
        (trash / f"{name}.json").write_text(json.dumps({**data, "deletedAt": stamp}), encoding="utf-8")
    assert sorted(item["id"] for item in store.trash()) == ["fresh", "odd"]


def test_handlers_can_answer_with_image_references_and_serve_the_images(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import base64
    import hashlib

    store = DesignCanvasStore(tmp_path)
    monkeypatch.setattr(design_handlers.design_canvas_module, "get_canvas_store", lambda: store)
    raw = bytes(range(256)) * 8
    image = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
    name = hashlib.sha256(raw).hexdigest() + ".png"
    created = design_handlers.design_canvas_create_empty({"refs": True})["canvas"]
    board = {"x": 0, "y": 0, "w": 10, "h": 10, "html": f'<img src="{image}">'}
    saved = design_handlers.design_canvas_save({"canvas": {**created, "boards": {"Home.html": board}}, "refs": True})
    assert saved["canvas"]["boards"]["Home.html"]["html"] == f'<img src="img/{name}">'
    again = design_handlers.design_canvas_get({"id": created["id"], "refs": True})["canvas"]
    assert again["boards"]["Home.html"]["html"] == f'<img src="img/{name}">'
    assert (
        design_handlers.design_canvas_get({"id": created["id"]})["canvas"]["boards"]["Home.html"]["html"]
        == board["html"]
    )

    served = design_handlers.design_canvas_assets({"names": [name, "../canvas.json", "f" * 64 + ".png"]})["assets"]
    assert served == {name: base64.b64encode(raw).decode("ascii")}
    with pytest.raises(ValidationError):
        design_handlers.design_canvas_assets({"names": [name] * 51})


def test_find_by_session_follows_bind_delete_and_restore(tmp_path: Path) -> None:
    store = DesignCanvasStore(tmp_path)
    first = store.create_empty("Uno")
    second = store.create_empty("Dos")
    assert store.find_by_session("s1") is None
    store.bind_session(first["id"], "s1")
    assert store.find_by_session("s1")["id"] == first["id"]
    assert DesignCanvasStore(tmp_path).find_by_session("s1")["id"] == first["id"]
    store.save({**store.get(first["id"]), "title": "Uno bis"})
    assert store.find_by_session("s1")["title"] == "Uno bis"
    store.bind_session(second["id"], "s2")
    assert [c.get("agentSessionId") for c in sorted(store.list_canvases(), key=lambda c: c["name"])] == ["s2", "s1"]
    store.delete(first["id"])
    assert store.find_by_session("s1") is None
    store.restore_deleted(first["id"])
    assert store.find_by_session("s1")["id"] == first["id"]
    assert store.find_by_session("s2")["id"] == second["id"]
