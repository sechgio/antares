from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest

from backend.core.canvas import store as canvas_store_mod
from backend.core.canvas.models import (
    create_empty_document,
    duplicate_document,
    next_copy_name,
    normalize_document,
)
from backend.core.canvas.store import CanvasStore, encode_canvas_json, migrate_legacy_canvas_documents
from backend.core.exceptions import NotFoundError, ResourceLockedError, ValidationError
from backend.handlers import canvas as canvas_handlers
from backend.utils.paths import user_data_path
from tests.canvas_fixtures import box_css, canvas_layer


def test_create_empty_document_has_a4_frame() -> None:
    doc = create_empty_document(name="Demo")
    assert doc["version"] == 2
    assert doc["name"] == "Demo"
    assert doc["updatedAt"]
    assert doc["page"] == {"widthMm": 210, "heightMm": 297}
    assert len(doc["layers"]) == 1
    assert doc["layers"][0]["type"] == "frame"


def test_store_save_can_preserve_updated_at(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Panel")
    stamped = {**created, "updatedAt": "2020-01-01T00:00:00.000Z", "name": "Renamed"}
    saved = store.save(stamped, touch=False)
    assert saved["updatedAt"] == "2020-01-01T00:00:00.000Z"
    assert saved["name"] == "Renamed"
    listed = store.list_documents()
    assert listed[0]["updatedAt"] == "2020-01-01T00:00:00.000Z"


def test_canvas_save_does_not_publish_a_reference_to_a_collected_asset(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    document = store.create(name="Before")
    asset_id = "b" * 64
    document["layers"].append(canvas_layer("photo", "image", "Foto", {}, value=f"canvas-asset:{asset_id}"))
    marker = user_data_path(f"canvas/.collected-assets/{asset_id}")
    asset = user_data_path(f"canvas/assets/{asset_id}")
    marker.parent.mkdir(parents=True, exist_ok=True)
    try:
        marker.touch()
        with pytest.raises(ValueError, match="imagen"):
            store.save(document)
        reopened = CanvasStore(tmp_path)
        assert not any(layer["id"] == "photo" for layer in reopened.get(document["id"])["layers"])

        asset.parent.mkdir(parents=True, exist_ok=True)
        asset.write_bytes(b"restored asset bytes")
        saved = reopened.save(document)
        assert any(layer["id"] == "photo" for layer in saved["layers"])
    finally:
        marker.unlink(missing_ok=True)
        asset.unlink(missing_ok=True)


def test_store_failed_save_preserves_legacy_filename(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    document = create_empty_document(name="Legacy")
    path = tmp_path / "legacy-filename.json"
    original = encode_canvas_json(document)
    path.write_bytes(original)
    updated = {**document, "name": "Updated"}

    def fail_write(path: Path, encoded: bytes) -> None:
        raise PermissionError("cannot commit document")

    with monkeypatch.context() as patch:
        patch.setattr(canvas_store_mod, "_write_atomic", fail_write)
        with pytest.raises(PermissionError, match="cannot commit document"):
            store.save(updated)

    assert path.read_bytes() == original
    reopened = CanvasStore(tmp_path)
    assert reopened.get(document["id"])["name"] == "Legacy"
    saved = reopened.save(updated)
    assert not path.exists()
    assert CanvasStore(tmp_path).get(saved["id"]) == saved


def test_store_save_existing_document_preserves_files_with_shared_internal_id(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    document = store.create(name="Original")
    copy_path = tmp_path / "z-separate-copy.json"
    original = encode_canvas_json({**document, "name": "Separate file"})
    copy_path.write_bytes(original)

    saved = store.save({**document, "name": "Updated"})

    assert copy_path.read_bytes() == original
    assert store.get(saved["id"]) == saved
    names = {row["name"] for row in CanvasStore(tmp_path).list_documents()}
    assert names == {"Updated", "Separate file"}


def test_store_save_preserves_ambiguous_legacy_files(tmp_path: Path) -> None:
    document = create_empty_document(name="Canonical document")
    originals = {
        tmp_path / f"{stem}.json": encode_canvas_json({**document, "name": name})
        for stem, name in (("a", "First copy"), ("z", "Second copy"))
    }
    for path, encoded in originals.items():
        path.write_bytes(encoded)
    store = CanvasStore(tmp_path)

    saved = store.save(document)

    assert {path: path.read_bytes() for path in originals} == originals
    reopened = CanvasStore(tmp_path)
    assert reopened.get(saved["id"]) == saved
    assert reopened.delete(saved["id"])
    assert [row["name"] for row in reopened.list_documents()] == ["First copy", "Second copy"]


def test_store_conditional_save_preserves_concurrent_local_edit(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    base = store.save({**create_empty_document(), "updatedAt": "2026-09-01T00:00:00Z"}, touch=False)
    local = store.save({**base, "name": "Local", "updatedAt": "2026-09-03T00:00:00Z"}, touch=False)
    with pytest.raises(ResourceLockedError, match="cambió"):
        store.save({**base, "name": "Remote"}, touch=False, expected_updated_at=base["updatedAt"])
    assert store.get(base["id"]) == local


def test_store_conditional_save_requires_expected_presence(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    doc = create_empty_document()
    saved = store.save(doc, touch=False, expected_updated_at="")
    with pytest.raises(ResourceLockedError):
        store.save(doc, touch=False, expected_updated_at="")
    updated = store.save({**saved, "name": "Remote"}, touch=False, expected_updated_at=saved["updatedAt"])
    assert updated["name"] == "Remote"
    store.delete(doc["id"])
    with pytest.raises(ResourceLockedError):
        store.save(updated, touch=False, expected_updated_at=saved["updatedAt"])
    assert store.get(doc["id"]) is None


def test_store_rejects_document_above_local_storage_budget(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr(canvas_store_mod, "MAX_CANVAS_DOCUMENT_BYTES", 256, raising=False)
    document = create_empty_document(name="x" * 512)

    with pytest.raises(ValueError, match="límite de almacenamiento"):
        store.save(document)

    assert list(tmp_path.glob("*.json")) == []


def test_store_rejects_history_above_aggregate_storage_budget(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="History budget")
    monkeypatch.setattr(canvas_store_mod, "_MAX_HISTORY_ENTRY_BYTES", 200)
    monkeypatch.setattr(canvas_store_mod, "MAX_CANVAS_HISTORY_BYTES", 256, raising=False)
    entry = {"type": "diff", "ops": [{"v": "x" * 100}]}

    with pytest.raises(ValueError, match="límite agregado"):
        store.save_history(created["id"], [entry, entry], [])

    assert not store._history_path_for(created["id"]).exists()


def test_canvas_storage_budget_constants_match_frontend_contract() -> None:
    assert getattr(canvas_store_mod, "MAX_CANVAS_DOCUMENT_BYTES", None) == 16 * 1024 * 1024
    assert getattr(canvas_store_mod, "MAX_CANVAS_HISTORY_BYTES", None) == 64 * 1024 * 1024


def test_history_delta_over_budget_preserves_base_and_reports_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    doc_id = store.create(name="Budget")["id"]
    entry = {"type": "diff", "ops": [{"v": "x" * 100}]}
    store.save_history(doc_id, [entry], [])
    monkeypatch.setattr(canvas_store_mod, "MAX_CANVAS_HISTORY_BYTES", 256)
    with pytest.raises(ValueError, match="límite agregado"):
        store.save_history_delta(
            doc_id, past_prefix=1, past_suffix=[], future_prefix=0, future_suffix=[entry],
            base_digest=store.get_history_digest(doc_id),
        )
    assert store.get_history(doc_id) == {"past": [entry], "future": []}


def test_normalize_accepts_new_layer_types() -> None:
    raw = create_empty_document()
    raw["layers"].extend(
        [
            canvas_layer(
                "g1", "grid", "Grid",
                box_css("0mm", "0mm", "100mm", "100mm"),
                meta={"cols": 3, "rows": 3, "gapMm": 2},
            ),
            canvas_layer(
                "cb1", "checkbox", "Check",
                box_css("10mm", "10mm", "6mm", "6mm"),
                meta={"key": "SERVICIO_A", "checked": True},
            ),
            canvas_layer(
                "ar1", "arrow", "Flecha", box_css("10mm", "20mm", "50mm", "24mm", {"--background-color": "#000000"})
            ),
            canvas_layer("pg1", "polygon", "Polígono", box_css("10mm", "50mm", "40mm", "40mm")),
            canvas_layer("st1", "star", "Estrella", box_css("10mm", "100mm", "40mm", "40mm")),
        ]
    )
    doc = normalize_document(raw)
    types = [layer["type"] for layer in doc["layers"]]
    assert "grid" in types
    assert "checkbox" in types
    assert "arrow" in types
    assert "polygon" in types
    assert "star" in types
    assert doc["version"] == 2
    assert doc["pages"]


def test_normalize_preserves_shared_styles_and_layer_links() -> None:
    raw = create_empty_document()
    raw["styles"] = [
        {
            "id": "style-1",
            "name": "Brand red",
            "kind": "color",
            "cssVars": {"--background-color": "#FF0000", "--fill-visible": "1"},
        }
    ]
    raw["layers"].append(
        canvas_layer(
            "rect-1", "rect", "Box",
            box_css("10mm", "10mm", "40mm", "20mm", {"--background-color": "#FF0000"}),
            fillStyleId="style-1",
        )
    )
    doc = normalize_document(raw)
    assert len(doc["styles"]) == 1
    assert doc["styles"][0]["id"] == "style-1"
    assert doc["styles"][0]["kind"] == "color"
    assert doc["styles"][0]["cssVars"] == {
        "--background-color": "#FF0000",
        "--fill-visible": "1",
    }
    assert "--width" not in doc["styles"][0]["cssVars"]
    linked = next(layer for layer in doc["layers"] if layer["id"] == "rect-1")
    assert linked["fillStyleId"] == "style-1"


def test_normalize_rejects_unknown_layer_types() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer("bad", "video", "x", box_css("0mm", "0mm", "10mm", "10mm"))
    )
    raw["layers"].append(
        canvas_layer("ok", "field", "NIS", box_css("5mm", "5mm", "20mm", "8mm"), meta={"key": "NIS", "fallback": "-"})
    )
    doc = normalize_document(raw)
    types = [layer["type"] for layer in doc["layers"]]
    assert "video" not in types
    assert "field" in types
    field = next(layer for layer in doc["layers"] if layer["type"] == "field")
    assert field["meta"]["key"] == "NIS"


def test_normalize_preserves_editor_settings_and_guides() -> None:
    raw = create_empty_document()
    raw["settings"] = {
        "imagesPerPage": 4,
        "showRulers": False,
        "snapToGrid": True,
        "gridSizeMm": 2.5,
        "gridRules": [{"whenImages": 4, "cols": 2, "rows": 2}],
    }
    raw["guides"] = [
        {"id": "g-x", "axis": "x", "posMm": 42},
        {"id": "g-y", "axis": "y", "posMm": 10.5},
        {"id": "bad", "axis": "z", "posMm": 1},
    ]
    doc = normalize_document(raw)
    assert doc["settings"]["showRulers"] is False
    assert doc["settings"]["snapToGrid"] is True
    assert doc["settings"]["gridSizeMm"] == 2.5
    assert doc["settings"]["imagesPerPage"] == 4
    assert doc["settings"]["gridRules"] == [{"whenImages": 4, "cols": 2, "rows": 2}]
    assert doc["guides"] == [
        {"id": "g-x", "axis": "x", "posMm": 42.0, "pageIndex": 0},
        {"id": "g-y", "axis": "y", "posMm": 10.5, "pageIndex": 0},
    ]


def test_normalize_preserves_grid_tracks() -> None:
    raw = create_empty_document()
    raw["layers"] = [
        {
            "id": "grid-1",
            "type": "grid",
            "name": "Grid",
            "cssVars": box_css("0mm", "0mm", "100mm", "100mm"),
            "meta": {
                "cols": 2,
                "rows": 2,
                "gapMm": 2.0,
                "colTracks": [1.5, 2.0],
                "rowTracks": [1.0, 3.0],
            },
        }
    ]
    doc = normalize_document(raw)
    grid = next(layer for layer in doc["layers"] if layer["id"] == "grid-1")
    assert grid["meta"]["colTracks"] == [1.5, 2.0]
    assert grid["meta"]["rowTracks"] == [1.0, 3.0]


def test_normalize_meta_preserves_valid_auto_layout() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "grp", "group", "Stack",
            box_css("0mm", "0mm", "100mm", "40mm"),
            pageIndex=0,
            meta={
                "autoLayout": {
                    "direction": "row",
                    "gapMm": 4,
                    "padMm": 2.5,
                    "alignMain": "center",
                    "alignCross": "stretch",
                    "sizing": "hug",
                },
                "constraintH": "end",
                "constraintV": "scale",
            },
        )
    )
    doc = normalize_document(raw)
    grp = next(layer for layer in doc["layers"] if layer["id"] == "grp")
    assert grp["meta"]["autoLayout"] == {
        "direction": "row",
        "gapMm": 4.0,
        "padMm": 2.5,
        "alignMain": "center",
        "alignCross": "stretch",
        "sizing": "hug",
    }
    assert grp["meta"]["constraintH"] == "end"
    assert grp["meta"]["constraintV"] == "scale"


def test_normalize_meta_omits_invalid_auto_layout() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "bad", "group", "Bad",
            box_css("0mm", "0mm", "40mm", "10mm"),
            pageIndex=0,
            meta={
                "autoLayout": {
                    "direction": "diagonal",
                    "gapMm": -1,
                    "padMm": 2,
                    "alignMain": "center",
                    "alignCross": "start",
                    "sizing": "hug",
                },
                "constraintH": "diagonal",
                "key": "keep-me",
            },
        )
    )
    doc = normalize_document(raw)
    bad = next(layer for layer in doc["layers"] if layer["id"] == "bad")
    assert "autoLayout" not in bad["meta"]
    assert "constraintH" not in bad["meta"]
    assert bad["meta"]["key"] == "keep-me"


def test_normalize_meta_rejects_non_finite_auto_layout_values_and_non_boolean_wrap() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "non-finite", "group", "Non-finite",
            box_css("0mm", "0mm", "40mm", "10mm"),
            pageIndex=0,
            meta={
                "autoLayout": {
                    "direction": "row",
                    "gapMm": float("inf"),
                    "padMm": 2,
                    "alignMain": "center",
                    "alignCross": "start",
                    "sizing": "hug",
                },
            },
        )
    )
    raw["layers"].append(
        canvas_layer(
            "invalid-options", "group", "Invalid options",
            box_css("0mm", "0mm", "40mm", "10mm"),
            pageIndex=0,
            meta={
                "autoLayout": {
                    "direction": "row",
                    "gapMm": 1,
                    "padMm": 2,
                    "padTopMm": float("inf"),
                    "wrap": "false",
                    "crossGapMm": float("nan"),
                    "alignMain": "center",
                    "alignCross": "start",
                    "sizing": "hug",
                },
            },
        )
    )

    doc = normalize_document(raw)
    non_finite = next(layer for layer in doc["layers"] if layer["id"] == "non-finite")
    invalid_options = next(layer for layer in doc["layers"] if layer["id"] == "invalid-options")
    assert "meta" not in non_finite
    assert invalid_options["meta"]["autoLayout"] == {
        "direction": "row",
        "gapMm": 1.0,
        "padMm": 2.0,
        "alignMain": "center",
        "alignCross": "start",
        "sizing": "hug",
    }


def _strict_json_loads(text: str) -> Any:
    def _reject(literal: str) -> None:
        raise AssertionError(f"literal no-JSON en disco: {literal}")

    return json.loads(text, parse_constant=_reject)


def test_normalize_rejects_non_finite_values_across_the_document() -> None:
    raw = create_empty_document()
    raw["page"] = {"widthMm": float("inf"), "heightMm": float("nan")}
    raw["settings"] = {
        "imagesPerPage": float("inf"),
        "gridSizeMm": float("inf"),
        "pageMarginMm": float("nan"),
        "gridRules": [{"whenImages": float("inf"), "cols": 1, "rows": 1}],
    }
    raw["guides"] = [{"id": "g1", "axis": "x", "posMm": float("inf"), "pageIndex": float("nan")}]
    raw["layers"].append(
        {
            "id": "slot",
            "type": "imageSlot",
            "name": "Slot",
            "value": "",
            "pageIndex": float("inf"),
            "meta": {
                "gapMm": float("inf"),
                "index": float("nan"),
                "rules": [{"whenImages": float("inf"), "cols": 1, "rows": 1}],
                "colTracks": [10.0, float("inf")],
            },
        }
    )
    raw["layers"].append(
        {
            "id": "shape",
            "type": "polygon",
            "name": "Shape",
            "value": "",
            "meta": {
                "path": {
                    "points": [
                        {"x": float("inf"), "y": 1.0},
                        {"x": 2.0, "y": 3.0},
                        {"x": 3.0, "y": 4.0},
                    ],
                    "closed": True,
                },
            },
        }
    )

    doc = normalize_document(raw)

    assert doc["page"] == {"widthMm": 210, "heightMm": 297}
    assert doc["settings"] == {}
    assert doc["guides"] == []

    slot = next(layer for layer in doc["layers"] if layer["id"] == "slot")
    assert slot["pageIndex"] == 0
    assert slot["meta"]["gapMm"] == 2.0
    assert slot["meta"]["index"] == 0
    assert "rules" not in slot["meta"]
    assert "colTracks" not in slot["meta"]

    shape = next(layer for layer in doc["layers"] if layer["id"] == "shape")
    assert [point["x"] for point in shape["meta"]["path"]["points"]] == [2.0, 3.0]

    encode_canvas_json(doc)


def test_encode_canvas_json_refuses_non_finite_payload() -> None:
    with pytest.raises(ValueError):
        encode_canvas_json({"layers": [{"meta": {"gapMm": float("inf")}}]})


def test_store_roundtrip_of_non_finite_document_stays_strict_json(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    document = create_empty_document(name="Con Infinity")
    document["layers"][0]["meta"] = {"gapMm": float("inf")}

    saved = store.save(document)
    on_disk = (tmp_path / f"{saved['id']}.json").read_text(encoding="utf-8")

    assert _strict_json_loads(on_disk)
    recovered = store.get(saved["id"])
    assert recovered is not None
    assert recovered["layers"][0]["meta"]["gapMm"] == 2.0


def test_store_get_treats_unnormalizable_document_as_unreadable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = CanvasStore(tmp_path)
    saved = store.save(create_empty_document(name="Roto"))

    def _boom(_raw: Any) -> dict[str, Any]:
        raise ValueError("normalizador no soporta este valor")

    monkeypatch.setattr(canvas_store_mod, "normalize_document", _boom)

    assert store.get(saved["id"]) is None


def test_spill_comparison_reports_unknown_when_mtime_is_unreadable(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    target = tmp_path / "doc-1.json"
    target.write_text("{}", encoding="utf-8")
    unreadable = tmp_path / "spill" / "document__doc-1.json"

    assert store._spill_comparison(unreadable, target) == canvas_store_mod._SPILL_UNKNOWN


def test_document_spill_survives_an_unreadable_comparison(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = CanvasStore(tmp_path / "documents")
    spill_dir = tmp_path / "spill"
    spill_dir.mkdir(parents=True, exist_ok=True)
    spill = spill_dir / "document__doc-1.json"
    spill.write_text(json.dumps(create_empty_document(name="Edicion sin guardar")), encoding="utf-8")
    target = store.docs_dir / "doc-1.json"
    target.write_text("{}", encoding="utf-8")

    monkeypatch.setattr(
        CanvasStore,
        "_spill_comparison",
        staticmethod(lambda *_args: canvas_store_mod._SPILL_UNKNOWN),
    )
    store._recover_document_spill(spill)

    assert spill.exists()
    assert target.read_text(encoding="utf-8") == "{}"


def test_stale_document_spill_is_still_discarded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path / "documents")
    spill_dir = tmp_path / "spill"
    spill_dir.mkdir(parents=True, exist_ok=True)
    spill = spill_dir / "document__doc-1.json"
    spill.write_text("{}", encoding="utf-8")

    monkeypatch.setattr(
        CanvasStore,
        "_spill_comparison",
        staticmethod(lambda *_args: canvas_store_mod._SPILL_DISCARD),
    )
    store._recover_document_spill(spill)

    assert not spill.exists()


@pytest.mark.parametrize("newer_spill", [False, True])
def test_document_spill_is_compared_with_its_legacy_file(tmp_path: Path, newer_spill: bool) -> None:
    document = create_empty_document(name="Último guardado")
    doc_id = document["id"]
    legacy = tmp_path / "legacy-filename.json"
    original = encode_canvas_json(document)
    legacy.write_bytes(original)
    spill_dir = tmp_path / "spill"
    spill_dir.mkdir()
    spill = spill_dir / f"document__{doc_id}.json"
    spill.write_bytes(encode_canvas_json({**document, "name": "Edición recuperada"}))
    saved_time = 1_700_000_000
    spill_time = saved_time + (60 if newer_spill else -60)
    os.utime(legacy, (saved_time, saved_time))
    os.utime(spill, (spill_time, spill_time))

    restored = CanvasStore(tmp_path).get(doc_id)

    assert restored is not None
    assert not spill.exists()
    if newer_spill:
        assert restored["name"] == "Edición recuperada"
    else:
        assert restored["name"] == "Último guardado"
        assert legacy.read_bytes() == original
        assert not (tmp_path / f"{doc_id}.json").exists()


def test_store_init_removes_orphan_tmp_files(tmp_path: Path) -> None:
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir()
    (docs_dir / "doc-1.json").write_text(
        json.dumps(create_empty_document()), encoding="utf-8"
    )
    orphan_doc_tmp = docs_dir / "doc-1.json.deadbeef.tmp"
    orphan_doc_tmp.write_bytes(b"partial")

    history_dir = docs_dir / "history"
    history_dir.mkdir()
    orphan_history_tmp = history_dir / "doc-1_history.json.cafe.tmp"
    orphan_history_tmp.write_bytes(b"partial")

    spill_dir = docs_dir / "spill"
    spill_dir.mkdir()
    orphan_spill_tmp = spill_dir / "document__x.json.abc.tmp"
    orphan_spill_tmp.write_bytes(b"partial")

    CanvasStore(docs_dir)

    assert not orphan_doc_tmp.exists()
    assert not orphan_history_tmp.exists()
    assert not orphan_spill_tmp.exists()
    assert (docs_dir / "doc-1.json").exists()


def test_default_docs_dir_uses_user_data(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    user_root = tmp_path / "AntaresUser"
    monkeypatch.setattr(
        canvas_store_mod,
        "user_data_path",
        lambda rel: user_root / rel,
    )
    monkeypatch.setattr(
        canvas_store_mod,
        "resource_path",
        lambda rel: tmp_path / "legacy_unused" / rel,
    )
    assert canvas_store_mod._default_docs_dir() == user_root / "canvas" / "documents"


def test_migrate_legacy_copies_missing_json_only(tmp_path: Path) -> None:
    legacy = tmp_path / "legacy"
    dest = tmp_path / "user"
    legacy.mkdir()
    dest.mkdir()
    (legacy / "a.json").write_text('{"id":"a","name":"A"}', encoding="utf-8")
    (legacy / "b.json").write_text('{"id":"b","name":"B"}', encoding="utf-8")
    (dest / "b.json").write_text('{"id":"b","name":"KEEP"}', encoding="utf-8")

    copied = migrate_legacy_canvas_documents(source=legacy, dest=dest)
    assert copied == 1
    assert (dest / "a.json").is_file()
    assert (dest / "b.json").read_text(encoding="utf-8") == '{"id":"b","name":"KEEP"}'


def test_store_migrates_legacy_when_using_default_dir(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    user_docs = tmp_path / "user" / "canvas" / "documents"
    legacy = tmp_path / "legacy" / "data" / "canvas" / "documents"
    legacy.mkdir(parents=True)
    doc = create_empty_document(name="Migrada")
    doc["id"] = "mig"
    (legacy / "mig.json").write_text(json.dumps(doc), encoding="utf-8")
    monkeypatch.setattr(canvas_store_mod, "user_data_path", lambda rel: tmp_path / "user" / rel)
    monkeypatch.setattr(
        canvas_store_mod,
        "resource_path",
        lambda rel: tmp_path / "legacy" / rel,
    )

    store = CanvasStore()
    assert store.docs_dir == user_docs
    loaded = store.get("mig")
    assert loaded is not None
    assert loaded["name"] == "Migrada"


def test_store_crud_roundtrip(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Panel A")
    assert created["id"]
    listed = store.list_documents()
    assert len(listed) == 1
    assert listed[0]["name"] == "Panel A"

    created["layers"].append(
        canvas_layer(
            "t1", "text", "Titulo", box_css("10mm", "20mm", "40mm", "10mm", {"--color": "#000"}), value="Hola"
        )
    )
    saved = store.save(created)
    loaded = store.get(saved["id"])
    assert loaded is not None
    assert any(layer["type"] == "text" for layer in loaded["layers"])

    dup = store.duplicate(saved["id"])
    assert dup["id"] != saved["id"]
    assert len(store.list_documents()) == 2

    assert store.delete(saved["id"]) is True
    assert store.get(saved["id"]) is None


def test_store_uses_per_document_locks(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    stem_a = store._safe_stem("doc-a")
    stem_b = store._safe_stem("doc-b")
    with store._doc_lock("doc-a"):
        entry_a = store._doc_locks[stem_a]
        with store._doc_lock("doc-a"):
            assert store._doc_locks[stem_a] is entry_a
        with store._doc_lock("doc-b"):
            assert store._doc_locks[stem_b] is not entry_a
    assert store._doc_locks == {}


def test_store_concurrent_saves_distinct_docs(tmp_path: Path) -> None:
    import concurrent.futures

    store = CanvasStore(tmp_path)
    docs = [store.create(name=f"Doc {i}") for i in range(8)]
    errors: list[BaseException] = []

    def hammer(doc: dict[str, Any]) -> None:
        try:
            for round_no in range(10):
                doc["name"] = f"{doc['name']} r{round_no}"
                store.save(doc)
                store.get(doc["id"])
                store.save_history(doc["id"], [doc], [])
                store.get_history(doc["id"])
        except BaseException as exc:
            errors.append(exc)

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(hammer, docs))

    assert not errors
    assert len(store.list_documents()) == 8
    for doc in docs:
        assert store.get(doc["id"]) is not None


def test_store_delete_evicts_document_lock(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Lock evict")
    doc_id = str(created["id"])
    stem = store._safe_stem(doc_id)
    with store._doc_lock(doc_id):
        assert stem in store._doc_locks
    assert stem not in store._doc_locks

    assert store.delete(doc_id) is True
    assert stem not in store._doc_locks


def test_store_document_lock_registry_tracks_waiters_and_preserves_one_logical_lock(tmp_path: Path) -> None:
    import threading
    import time

    store = CanvasStore(tmp_path)
    doc_id = "shared-doc"
    stem = store._safe_stem(doc_id)
    entered = [threading.Event() for _ in range(3)]
    releases = [threading.Event() for _ in range(3)]
    state_guard = threading.Lock()
    entry_ids: list[int] = []
    active = 0
    max_active = 0

    def hold_lock(index: int) -> None:
        nonlocal active, max_active
        with store._doc_lock(doc_id):
            with state_guard:
                entry_ids.append(id(store._doc_locks[stem]))
                active += 1
                max_active = max(max_active, active)
            entered[index].set()
            assert releases[index].wait(timeout=2)
            with state_guard:
                active -= 1

    threads = [threading.Thread(target=hold_lock, args=(index,)) for index in range(3)]
    threads[0].start()
    assert entered[0].wait(timeout=2)
    threads[1].start()
    threads[2].start()

    users = 0
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        with store._doc_locks_guard:
            entry = store._doc_locks.get(stem)
            users = int(getattr(entry, "users", 0))
        if users == 3:
            break
        time.sleep(0.005)

    for release in releases:
        release.set()
    for thread in threads:
        thread.join(timeout=2)

    assert users == 3
    assert all(not thread.is_alive() for thread in threads)
    assert max_active == 1
    assert len(entry_ids) == 3
    assert len(set(entry_ids)) == 1
    assert stem not in store._doc_locks


def test_store_delete_cleans_pending_spills(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Spill delete")
    doc_id = str(created["id"])
    spill_dir = tmp_path / "spill"
    spill_dir.mkdir(parents=True)
    doc_spill = spill_dir / f"{doc_id}.json"
    history_spill = spill_dir / f"{doc_id}_history.json"
    doc_spill.write_text("{}", encoding="utf-8")
    history_spill.write_text('{"past":[],"future":[]}', encoding="utf-8")

    assert store.delete(doc_id) is True
    assert not doc_spill.exists()
    assert not history_spill.exists()


def test_failed_document_delete_preserves_history_and_spills(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    document = store.create(name="Locked")
    doc_id = document["id"]
    path = tmp_path / f"{doc_id}.json"
    store.save_history(doc_id, [document], [])
    history = store.get_history(doc_id)
    store.spill_dir.mkdir()
    spill = store.spill_dir / f"{doc_id}.json"
    pending = encode_canvas_json({**document, "name": "Pending"})
    spill.write_bytes(pending)
    original = Path.replace

    def replace(self: Path, target: Path) -> Path:
        if self == path:
            raise PermissionError("document is locked")
        return original(self, target)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "replace", replace)
        with pytest.raises(PermissionError, match="document is locked"):
            canvas_handlers.canvas_delete({"id": doc_id})

    assert store.get(doc_id) == document
    assert store.get_history(doc_id) == history
    assert spill.read_bytes() == pending
    assert canvas_handlers.canvas_delete({"id": doc_id}) == {"success": True, "deleted_id": doc_id}
    reopened = CanvasStore(tmp_path)
    assert reopened.get(doc_id) is None
    assert reopened.get_history(doc_id) == {"past": [], "future": []}


@pytest.mark.parametrize("interrupted_restore", [False, True])
def test_committed_delete_spares_a_replacement_spill(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, interrupted_restore: bool,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    doc = store.create(name="Original")
    doc_id = doc["id"]
    fresh = {**doc, "name": "Restored after deletion"}
    store.spill_dir.mkdir()
    spill = canvas_handlers._spill_file_path(doc_id)
    spill.write_bytes(encode_canvas_json({**doc, "name": "Before deletion"}))
    store.save_history(doc_id, [doc], [])
    history = store.history_dir / f"{doc_id}_history.json"
    original_unlink = Path.unlink

    def blocked_unlink(self: Path, missing_ok: bool = False) -> None:
        if self in (spill, history):
            raise PermissionError("file is locked")
        original_unlink(self, missing_ok=missing_ok)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", blocked_unlink)
        assert store.delete(doc_id) is True
        reopened = CanvasStore(tmp_path)
        assert reopened.get(doc_id) is None
        for instance in (store, reopened):
            assert instance.get_history(doc_id)["past"] == []
            assert instance.get_history_digest(doc_id) is None
        assert spill.is_file()
        if interrupted_restore:
            temporary = spill.with_name(f"{spill.name}.{'b' * 32}.tmp")
            temporary.write_bytes(encode_canvas_json(fresh))
            older = spill.stat().st_mtime - 60
            os.utime(temporary, (older, older))
            assert CanvasStore(tmp_path).get(doc_id) is None
            assert temporary.is_file()

    assert store.get_history(doc_id)["past"] == []
    assert spill.is_file()
    if not interrupted_restore:
        assert canvas_handlers._spill_payload(doc_id, fresh) == str(spill)
    store.save_history(doc_id, [fresh], [])
    restored = CanvasStore(tmp_path)
    assert restored.get(doc_id) == fresh
    assert restored.get_history(doc_id)["past"] == [fresh]
    assert not spill.exists()
    assert CanvasStore(tmp_path).get(doc_id) == fresh


@pytest.mark.parametrize("interruption", ["writing_journal", "before_commit", "after_commit"])
def test_interrupted_document_delete_resolves_before_spill_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, interruption: str,
) -> None:
    store = CanvasStore(tmp_path)
    document = store.create(name="On disk")
    doc_id = document["id"]
    canonical = tmp_path / f"{doc_id}.json"
    store.spill_dir.mkdir()
    pending = {**document, "name": "Pending edit"}
    temporary = store.spill_dir / f"document__{doc_id}.json.{'a' * 32}.tmp"
    temporary.write_bytes(encode_canvas_json(pending))
    history = store.spill_dir / f"history__{doc_id}.json"
    history.write_bytes(encode_canvas_json({"past": [document], "future": []}))
    now = canonical.stat().st_mtime + 10
    os.utime(temporary, (now, now))
    original_replace = Path.replace

    def replace(self: Path, target: Path) -> Path:
        if interruption == "before_commit" and self == canonical:
            raise KeyboardInterrupt
        if interruption == "writing_journal" and target.name == "sidecars.json":
            raise KeyboardInterrupt
        return original_replace(self, target)

    def stop_after_removal(_stem: str) -> None:
        raise KeyboardInterrupt

    with monkeypatch.context() as patch:
        if interruption == "after_commit":
            patch.setattr(store, "_drop_index_entry", stop_after_removal)
        else:
            patch.setattr(Path, "replace", replace)
        with pytest.raises(KeyboardInterrupt):
            store.delete(doc_id)

    committed = interruption == "after_commit"
    for _ in range(2):
        reopened = CanvasStore(tmp_path)
        assert reopened.get(doc_id) == (None if committed else pending)
        assert reopened.get_history(doc_id)["past"] == ([] if committed else [document])


@pytest.mark.parametrize("legacy_filename", [False, True])
def test_canvas_get_confirms_absence_only_after_the_file_is_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, legacy_filename: bool,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    document = create_empty_document(name="Unavailable")
    doc_id = document["id"]
    path = tmp_path / f"{'legacy-file' if legacy_filename else doc_id}.json"
    path.write_bytes(encode_canvas_json(document))
    read_text = Path.read_text

    def locked_read(self: Path, *, encoding: str) -> str:
        if self == path:
            raise PermissionError("document is locked")
        return read_text(self, encoding=encoding)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "read_text", locked_read)
        with pytest.raises(NotFoundError) as unavailable:
            canvas_handlers.canvas_get({"id": doc_id})
        assert unavailable.value.details == {"local_absence_confirmed": False}

    assert canvas_handlers.canvas_get({"id": doc_id})["document"]["name"] == "Unavailable"
    path.unlink()
    with pytest.raises(NotFoundError) as absent:
        canvas_handlers.canvas_get({"id": doc_id})
    assert absent.value.details == {"local_absence_confirmed": True}


def test_duplicate_document_new_ids() -> None:
    source = create_empty_document(name="Orig")
    source["layers"].append(
        canvas_layer("layer-a", "logo", "Logo", box_css("5mm", "5mm", "30mm", "15mm"), meta={"side": "left"})
    )
    dup = duplicate_document(source)
    assert dup["id"] != source["id"]
    assert dup["name"] == "Orig (copia)"
    assert dup["layers"][0]["id"] != source["layers"][0]["id"]


def test_duplicate_document_remaps_parent_ids() -> None:
    source = create_empty_document(name="Src")
    gid = "group-old"
    cid = "child-old"
    source["layers"].append(
        canvas_layer(gid, "group", "G", box_css("0mm", "0mm", "10mm", "10mm"), pageIndex=0)
    )
    source["layers"].append(
        canvas_layer(cid, "text", "T", box_css("0mm", "0mm", "10mm", "10mm"), value="x", parentId=gid, pageIndex=0)
    )
    dup = duplicate_document(source)
    child = next(layer for layer in dup["layers"] if layer["type"] == "text")
    group = next(layer for layer in dup["layers"] if layer["type"] == "group")
    assert child["parentId"] == group["id"]
    assert child["parentId"] != gid


def test_next_copy_name_avoids_nested_suffixes() -> None:
    assert next_copy_name("Sin título") == "Sin título (copia)"
    assert next_copy_name("Sin título (copia)", {"Sin título (copia)"}) == "Sin título (copia 2)"
    assert next_copy_name(
        "Sin título (copia) (copia)",
        {"Sin título (copia)", "Sin título (copia 2)"},
    ) == "Sin título (copia 3)"


def test_store_duplicate_uses_unique_copy_names(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    original = store.create(name="Panel")
    first = store.duplicate(original["id"])
    second = store.duplicate(first["id"])
    third = store.duplicate(second["id"])
    names = {item["name"] for item in store.list_documents()}
    assert first["name"] == "Panel (copia)"
    assert second["name"] == "Panel (copia 2)"
    assert third["name"] == "Panel (copia 3)"
    assert names == {"Panel", "Panel (copia)", "Panel (copia 2)", "Panel (copia 3)"}


def test_path_traversal_rejected(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    with pytest.raises(ValueError):
        store.get("../secrets")


def test_list_uses_stem_when_body_id_mismatches(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    body = create_empty_document(name="Mismatch")
    body["id"] = "inner-id"
    (tmp_path / "file-stem.json").write_text(json.dumps(body), encoding="utf-8")

    listed = store.list_documents()
    assert len(listed) == 1
    assert listed[0]["id"] == "file-stem"

    by_stem = store.get("file-stem")
    assert by_stem is not None
    assert by_stem["id"] == "file-stem"
    assert by_stem["name"] == "Mismatch"

    by_inner = store.get("inner-id")
    assert by_inner is not None
    assert by_inner["id"] == "file-stem"

    saved = store.save(by_stem)
    assert saved["id"] == "file-stem"
    assert (tmp_path / "file-stem.json").exists()


def test_corrupt_document_is_logged_and_skipped(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    store = CanvasStore(tmp_path)
    store.create(name="Good")
    (tmp_path / "broken.json").write_text("{not valid json", encoding="utf-8")

    with caplog.at_level("WARNING", logger="backend.core.canvas.store"):
        items = store.list_documents()

    assert [item["name"] for item in items] == ["Good"]
    assert any("broken.json" in record.getMessage() for record in caplog.records)


@pytest.mark.parametrize("layers_first", [False, True], ids=["canonical", "layers-first"])
def test_list_large_document_uses_top_level_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, layers_first: bool,
) -> None:
    store = CanvasStore(tmp_path)
    name = 'Documento "grande"'
    body = create_empty_document(name=name)
    body["id"] = "inner-diseño"
    body["updatedAt"] = "2026-08-02T12:00:00.000Z"
    body["layers"].append(
        canvas_layer("img1", "image", "Pad", {}, value=f"data:image/jpeg;base64,{'A' * 80_000}", pageIndex=0),
    )
    if layers_first:
        body = {"layers": body.pop("layers"), **body}
    path = tmp_path / "large-stem.json"
    path.write_text(json.dumps(body), encoding="utf-8")
    assert path.stat().st_size >= 65536
    full_reads = 0
    original = Path.read_text

    def read_text(self: Path, *, encoding: str) -> str:
        nonlocal full_reads
        full_reads += self == path
        return original(self, encoding=encoding)

    monkeypatch.setattr(Path, "read_text", read_text)
    listed = store.list_documents()
    assert full_reads == int(layers_first)
    assert len(listed) == 1
    assert listed[0]["id"] == "large-stem"
    assert listed[0]["name"] == name
    assert listed[0]["updatedAt"] == "2026-08-02T12:00:00.000Z"

    by_inner = store.get(body["id"])
    assert by_inner is not None
    assert by_inner["id"] == "large-stem"
    assert by_inner["name"] == name


def test_corrupt_document_get_returns_none_and_logs(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    store = CanvasStore(tmp_path)
    (tmp_path / "broken.json").write_text("{not valid json", encoding="utf-8")

    with caplog.at_level("WARNING", logger="backend.core.canvas.store"):
        result = store.get("broken")

    assert result is None
    assert any("broken.json" in record.getMessage() for record in caplog.records)


def test_handlers_with_injected_store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)

    def _get_store() -> CanvasStore:
        return store

    monkeypatch.setattr("backend.core.canvas.get_canvas_store", _get_store)

    assert canvas_handlers.canvas_list({}) == {"documents": []}
    assert canvas_handlers.canvas_bootstrap({}) == {"documents": [], "document": None}
    created = canvas_handlers.canvas_create({"name": "X"})
    assert created["document"]["name"] == "X"
    listed = canvas_handlers.canvas_list({})
    assert len(listed["documents"]) == 1

    got = canvas_handlers.canvas_get({"id": created["document"]["id"]})
    assert got["document"]["id"] == created["document"]["id"]

    boot = canvas_handlers.canvas_bootstrap({})
    assert boot["documents"][0]["id"] == created["document"]["id"]
    assert boot["document"]["id"] == created["document"]["id"]

    dup = canvas_handlers.canvas_duplicate({"id": created["document"]["id"]})
    assert dup["document"]["id"] != created["document"]["id"]

    canvas_handlers.canvas_delete({"id": created["document"]["id"]})
    with pytest.raises(NotFoundError, match="Documento no encontrado"):
        canvas_handlers.canvas_get({"id": created["document"]["id"]})

    with pytest.raises(NotFoundError, match="Documento no encontrado"):
        canvas_handlers.canvas_delete({"id": "missing-id"})

    with pytest.raises(ValidationError, match="document debe ser un objeto"):
        canvas_handlers.canvas_save({"document": "not-an-object"})


def test_bootstrap_returns_most_recently_updated_document(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = CanvasStore(tmp_path)

    def _get_store() -> CanvasStore:
        return store

    monkeypatch.setattr("backend.core.canvas.get_canvas_store", _get_store)

    older = create_empty_document(name="Viejo")
    older["id"] = "aaa-older"
    older["updatedAt"] = "2020-01-01T00:00:00.000Z"
    newer = create_empty_document(name="Reciente")
    newer["id"] = "zzz-newer"
    newer["updatedAt"] = "2026-01-01T00:00:00.000Z"
    store.save(older, touch=False)
    store.save(newer, touch=False)

    boot = canvas_handlers.canvas_bootstrap({})
    assert boot["document"]["id"] == "zzz-newer"
    assert boot["document"]["name"] == "Reciente"


def test_normalize_preserves_layer_meta_path() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "line-1", "line", "Linea Vector",
            box_css("5mm", "5mm", "60mm", "10mm"),
            meta={
                "path": {
                    "points": [
                        {"x": 0.0, "y": 5.0, "hin": None, "hout": {"x": 2.0, "y": 0.0}},
                        {"x": 60.0, "y": 5.0, "hin": {"x": -2.0, "y": 0.0}, "hout": None},
                    ],
                    "closed": False,
                }
            },
        )
    )
    doc = normalize_document(raw)
    line_layer = next(layer for layer in doc["layers"] if layer["id"] == "line-1")
    assert "meta" in line_layer
    assert "path" in line_layer["meta"]
    path = line_layer["meta"]["path"]
    assert path["closed"] is False
    assert len(path["points"]) == 2
    assert path["points"][0]["x"] == 0.0
    assert path["points"][1]["hin"] == {"x": -2.0, "y": 0.0}


def test_normalize_clamps_out_of_range_page_index() -> None:
    raw = create_empty_document()
    raw["pages"] = [{"id": "p1", "name": "Página 1"}, {"id": "p2", "name": "Página 2"}]
    raw["layers"].append(
        canvas_layer("ghost", "text", "Ghost", box_css("10mm", "10mm", "40mm", "10mm"), value="x", pageIndex=999)
    )
    doc = normalize_document(raw)
    ghost = next(layer for layer in doc["layers"] if layer["id"] == "ghost")
    assert ghost["pageIndex"] == 1


def test_normalize_clamps_negative_page_index_to_zero() -> None:
    doc = create_empty_document(name="Neg")
    doc["layers"][0]["pageIndex"] = -5
    normalized = normalize_document(doc)
    assert normalized["layers"][0]["pageIndex"] == 0


def test_normalize_meta_bool_strings() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "cb-false", "checkbox", "Off",
            box_css("0mm", "0mm", "10mm", "10mm"),
            pageIndex=0,
            meta={"checked": "false"},
        )
    )
    raw["layers"].append(
        canvas_layer(
            "cb-true", "checkbox", "On",
            box_css("20mm", "0mm", "10mm", "10mm"),
            pageIndex=0,
            meta={"checked": "true"},
        )
    )
    raw["layers"].append(
        canvas_layer(
            "cb-bool", "checkbox", "Bool",
            box_css("40mm", "0mm", "10mm", "10mm"),
            pageIndex=0,
            meta={"checked": True},
        )
    )
    raw["layers"].append(
        canvas_layer(
            "slot", "imageSlot", "Foto",
            box_css("0mm", "20mm", "40mm", "40mm"),
            pageIndex=0,
            meta={"index": 0, "showDate": "0"},
        )
    )
    doc = normalize_document(raw)
    by_id = {layer["id"]: layer for layer in doc["layers"]}
    assert by_id["cb-false"]["meta"]["checked"] is False
    assert by_id["cb-true"]["meta"]["checked"] is True
    assert by_id["cb-bool"]["meta"]["checked"] is True
    assert by_id["slot"]["meta"]["showDate"] is False


def test_duplicate_document_drops_orphan_parent_id() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "child", "text", "Child", box_css("10mm", "10mm", "40mm", "10mm"), value="x", parentId="does-not-exist"
        )
    )
    doc = duplicate_document(raw)
    child = next(layer for layer in doc["layers"] if layer["type"] == "text" and layer["name"] == "Child")
    assert "parentId" not in child


def _text_layer(layer_id: str, **extra: Any) -> dict[str, Any]:
    layer: dict[str, Any] = canvas_layer(layer_id, "text", layer_id, box_css("10mm", "10mm", "40mm", "10mm"))
    layer.update(extra)
    return layer


def test_normalize_breaks_parent_id_cycle() -> None:
    raw = create_empty_document()
    raw["layers"].extend(
        [
            _text_layer("a", parentId="b"),
            _text_layer("b", parentId="a"),
            _text_layer("c", parentId="a"),
        ]
    )
    doc = normalize_document(raw)
    by_id = {layer["id"]: layer for layer in doc["layers"]}
    assert "parentId" not in by_id["a"]
    assert by_id["b"]["parentId"] == "a"
    assert by_id["c"]["parentId"] == "a"


def test_normalize_preserves_child_before_parent_id_cycle() -> None:
    raw = create_empty_document()
    raw["layers"] = [
        _text_layer("child", parentId="a"),
        _text_layer("a", parentId="b"),
        _text_layer("b", parentId="a"),
    ]

    doc = normalize_document(raw)
    by_id = {layer["id"]: layer for layer in doc["layers"]}

    assert by_id["child"]["parentId"] == "a"
    assert "parentId" not in by_id["a"]
    assert by_id["b"]["parentId"] == "a"


def test_normalize_drops_dangling_boolean_ops() -> None:
    raw = create_empty_document()
    raw["layers"].extend(
        [
            {
                **_text_layer("shape"),
                "type": "rect",
            },
            {
                **_text_layer("bool"),
                "type": "boolean",
                "meta": {
                    "ops": [
                        {"op": "union", "layerId": "shape"},
                        {"op": "subtract", "layerId": "missing-layer"},
                        {"op": "intersect", "layerId": "bool"},
                    ]
                },
            },
        ]
    )
    doc = normalize_document(raw)
    by_id = {layer["id"]: layer for layer in doc["layers"]}
    assert by_id["bool"]["meta"]["ops"] == [{"op": "union", "layerId": "shape"}]


def test_normalize_drops_boolean_ops_when_all_operands_are_dangling() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        {
            **_text_layer("bool"),
            "type": "boolean",
            "meta": {"ops": [{"op": "union", "layerId": "ghost"}]},
        }
    )
    doc = normalize_document(raw)
    bool_layer = next(layer for layer in doc["layers"] if layer["id"] == "bool")
    assert "ops" not in bool_layer["meta"]


def test_normalize_drops_legacy_meta_page_index() -> None:
    raw = create_empty_document()
    raw["layers"][0]["meta"] = {"pageIndex": 3}
    doc = normalize_document(raw)
    assert "pageIndex" not in doc["layers"][0].get("meta", {})


def test_normalize_rows_data_requires_cells_shape() -> None:
    raw = create_empty_document()
    valid_rows = json.dumps({"cells": [["a", "b"]], "fieldKeys": [[None, "k"]]})
    raw["layers"].extend(
        [
            {
                **_text_layer("tbl-bad-json"),
                "type": "table",
                "meta": {"rowsData": "{not json"},
            },
            {
                **_text_layer("tbl-no-cells"),
                "type": "table",
                "meta": {"rowsData": json.dumps({"notCells": []})},
            },
            {
                **_text_layer("tbl-ok"),
                "type": "table",
                "meta": {"rowsData": valid_rows},
            },
        ]
    )
    doc = normalize_document(raw)
    by_id = {layer["id"]: layer for layer in doc["layers"]}
    assert "rowsData" not in by_id["tbl-bad-json"].get("meta", {})
    assert "rowsData" not in by_id["tbl-no-cells"].get("meta", {})
    assert by_id["tbl-ok"]["meta"]["rowsData"] == valid_rows


def test_canvas_history_store_roundtrip(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Doc History")
    doc_id = created["id"]

    past_doc = create_empty_document(name="Past")
    past_doc["id"] = doc_id
    future_doc = create_empty_document(name="Future")
    future_doc["id"] = doc_id

    store.save_history(doc_id, [past_doc], [future_doc])

    loaded = store.get_history(doc_id)
    assert len(loaded["past"]) == 1
    assert loaded["past"][0]["name"] == "Past"
    assert len(loaded["future"]) == 1
    assert loaded["future"][0]["name"] == "Future"


def test_canvas_history_save_skips_unchanged_payload(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Doc Skip")
    doc_id = created["id"]
    past_doc = create_empty_document(name="Past")
    past_doc["id"] = doc_id
    store.save_history(doc_id, [past_doc], [])
    path = store._history_path_for(doc_id)
    first_mtime = path.stat().st_mtime_ns
    store.save_history(doc_id, [past_doc], [])
    assert path.stat().st_mtime_ns == first_mtime


def test_canvas_history_delta_reuses_persisted_prefix(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Doc Delta")
    doc_id = created["id"]
    first = {"type": "diff", "ops": [{"value": "first"}]}
    second = {"type": "diff", "ops": [{"value": "second"}]}
    store.save_history(doc_id, [first], [])
    base_digest = store.get_history_digest(doc_id)

    store.save_history_delta(
        doc_id,
        past_prefix=1,
        past_suffix=[second],
        future_prefix=0,
        future_suffix=[],
        base_digest=base_digest,
    )

    assert store.get_history(doc_id) == {"past": [first, second], "future": []}
    assert store.get_history_digest(doc_id) != base_digest

    store.save_history_delta(
        doc_id,
        past_prefix=2,
        past_suffix=[],
        future_prefix=0,
        future_suffix=[first],
        base_digest=store.get_history_digest(doc_id),
        max_history=1,
    )
    reopened = CanvasStore(tmp_path)
    assert reopened.get_history(doc_id) == {"past": [second], "future": [first]}
    assert reopened.get_history_digest(doc_id) == store.get_history_digest(doc_id)


def test_canvas_history_delta_rejects_a_stale_base(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Doc Stale Delta")
    doc_id = created["id"]
    store.save_history(doc_id, [{"type": "diff", "ops": []}], [])

    with pytest.raises(ValueError, match="base"):
        store.save_history_delta(
            doc_id,
            past_prefix=0,
            past_suffix=[],
            future_prefix=0,
            future_suffix=[],
            base_digest="stale-digest",
        )


def test_canvas_history_delta_rejects_replacement_before_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    doc_id = store.create(name="Doc Replaced Delta")["id"]
    past = {"type": "diff", "ops": [{"value": "A"}]}
    future = {"type": "diff", "ops": [{"value": "BBBB"}]}
    store.save_history(doc_id, [past], [future])
    base_digest = store.get_history_digest(doc_id)
    assert base_digest
    path = store._history_path_for(doc_id)
    size = path.stat().st_size
    replacement = {
        "past": [{"type": "diff", "ops": [{"value": "AAAA"}]}],
        "future": [{"type": "diff", "ops": [{"value": "B"}]}],
    }
    other_store = CanvasStore(tmp_path)
    read_bytes = Path.read_bytes

    def read_after_replacement(file_path: Path) -> bytes:
        assert file_path == path
        monkeypatch.setattr(Path, "read_bytes", read_bytes)
        other_store.save_history(doc_id, replacement["past"], replacement["future"])
        assert file_path.stat().st_size == size
        return read_bytes(file_path)

    monkeypatch.setattr(Path, "read_bytes", read_after_replacement)
    with pytest.raises(ValueError, match="La base del historial Canvas cambió"):
        store.save_history_delta(
            doc_id,
            past_prefix=1,
            past_suffix=[{"type": "diff", "ops": [{"value": "new"}]}],
            future_prefix=1,
            future_suffix=[],
            base_digest=base_digest,
        )

    assert CanvasStore(tmp_path).get_history(doc_id) == replacement


def test_canvas_history_max_history_capping(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Doc Cap")
    doc_id = created["id"]

    past_stack = [create_empty_document(name=f"Past-{i}") for i in range(40)]
    store.save_history(doc_id, past_stack, [], max_history=30)

    loaded = store.get_history(doc_id)
    assert len(loaded["past"]) == 30
    assert loaded["past"][0]["name"] == "Past-10"
    assert loaded["past"][-1]["name"] == "Past-39"


def test_canvas_history_corrupt_file_returns_empty(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Corrupt Hist")
    doc_id = created["id"]

    hist_file = store._history_path_for(doc_id)
    hist_file.write_text("invalid json content{{{", encoding="utf-8")

    loaded = store.get_history(doc_id)
    assert loaded == {"past": [], "future": []}


def test_canvas_history_deleted_on_doc_delete(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="To Delete")
    doc_id = created["id"]

    store.save_history(doc_id, [create_empty_document()], [])
    hist_file = store._history_path_for(doc_id)
    assert hist_file.exists()

    assert store.delete(doc_id) is True
    assert not hist_file.exists()


def test_canvas_history_ipc_handlers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)

    created = canvas_handlers.canvas_create({"name": "IPC Hist"})
    doc_id = created["document"]["id"]

    res_get = canvas_handlers.canvas_get_history({"id": doc_id})
    assert res_get == {"past": [], "future": []}

    past_doc = create_empty_document(name="Past IPC")
    canvas_handlers.canvas_save_history({"id": doc_id, "past": [past_doc], "future": []})

    res_get_updated = canvas_handlers.canvas_get_history({"id": doc_id})
    assert len(res_get_updated["past"]) == 1
    assert res_get_updated["past"][0]["name"] == "Past IPC"

    first_digest = canvas_handlers.canvas_save_history(
        {"id": doc_id, "past": [past_doc], "future": [], "include_digest": True}
    )["digest"]
    future_doc = create_empty_document(name="Future IPC")
    delta_result = canvas_handlers.canvas_save_history(
        {
            "id": doc_id,
            "past_prefix": 1,
            "past": [],
            "future_prefix": 0,
            "future": [future_doc],
            "base_digest": first_digest,
        }
    )

    assert delta_result["digest"] != first_digest
    assert canvas_handlers.canvas_get_history({"id": doc_id})["future"][0]["name"] == "Future IPC"


def test_store_index_avoids_full_rescan_on_steady_state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    store = CanvasStore(tmp_path)
    for i in range(5):
        store.create(name=f"Doc {i}")

    store.list_documents()

    read_calls = 0
    original_read_text = Path.read_text

    def counting_read_text(self, *args, **kwargs):
        nonlocal read_calls
        read_calls += 1
        return original_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", counting_read_text)

    first_doc = store.list_documents()[0]
    doc = store.get(first_doc["id"])
    assert doc is not None
    store.save(doc, touch=False)
    store.list_documents()

    assert read_calls == 1, f"Expected 1 read (the get), got {read_calls}"

    read_calls = 0
    store.create(name="New Doc")
    store.list_documents()
    assert read_calls == 0, f"Expected 0 reads (incremental index update), got {read_calls}"

    read_calls = 0
    all_docs = store.list_documents()
    store.delete(all_docs[0]["id"])
    store.list_documents()
    assert read_calls == 0, f"Expected 0 reads (incremental delete), got {read_calls}"


def test_store_index_reuses_unchanged_metadata(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for stem in ("a", "b", "c"):
        body = {**create_empty_document(name=stem), "id": f"inner-{stem}"}
        (tmp_path / f"{stem}.json").write_text(json.dumps(body), encoding="utf-8")
    store = CanvasStore(tmp_path)
    store.list_documents()
    reads: list[str] = []
    original = canvas_store_mod._extract_doc_meta

    def counted(path: Path, size: int) -> tuple[str, str, str] | None:
        reads.append(path.stem)
        return original(path, size)

    monkeypatch.setattr(canvas_store_mod, "_extract_doc_meta", counted)
    changed = {**create_empty_document(name="Changed"), "id": "new-b", "updatedAt": "new"}
    (tmp_path / "b.json").write_text(json.dumps(changed), encoding="utf-8")
    listed = store.list_documents()
    assert reads == ["b"]
    assert listed == [
        {"id": "a", "name": "a", "updatedAt": store.get("a")["updatedAt"]},
        {"id": "b", "name": "Changed", "updatedAt": "new"},
        {"id": "c", "name": "c", "updatedAt": store.get("c")["updatedAt"]},
    ]
    assert store.get("inner-b") is None
    assert store.get("new-b")["name"] == "Changed"

    local = store.get("b")
    store.save({**local, "name": "Local"}, touch=False)
    added = {**create_empty_document(name="Added"), "id": "inner-d"}
    (tmp_path / "d.json").write_text(json.dumps(added), encoding="utf-8")
    reads.clear()
    assert [item["name"] for item in store.list_documents()] == ["a", "Local", "c", "Added"]
    assert reads == ["d"]
    assert store.get("new-b") is None
    assert store.get("inner-d")["name"] == "Added"
    (tmp_path / "a.json").unlink()
    store.delete("d")
    reads.clear()
    assert [item["id"] for item in store.list_documents()] == ["b", "c"]
    assert reads == []
    assert store.get("inner-a") is None
    assert store.get("inner-d") is None


def test_store_sorts_paths_only_when_signatures_change(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for stem in ("z", "a"):
        (tmp_path / f"{stem}.json").write_text(json.dumps({"id": stem, "name": stem}), encoding="utf-8")
    store = CanvasStore(tmp_path)
    comparisons = []
    original_lt = Path.__lt__

    def counted(left: Path, right: Path) -> bool:
        comparisons.append((left, right))
        return original_lt(left, right)

    monkeypatch.setattr(Path, "__lt__", counted)
    assert [item["id"] for item in store.list_documents()] == ["a", "z"]
    assert comparisons
    comparisons.clear()
    assert [item["id"] for item in store.list_documents()] == ["a", "z"]
    assert comparisons == []

    (tmp_path / "z.json").write_text(json.dumps({"id": "z", "name": "Renamed elsewhere"}), encoding="utf-8")
    assert [item["name"] for item in store.list_documents()] == ["a", "Renamed elsewhere"]
    assert comparisons


def test_store_index_preserves_alias_precedence_and_retries_unreadable_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    for stem in ("a", "z"):
        (tmp_path / f"{stem}.json").write_text(
            json.dumps({**create_empty_document(name=stem), "id": "shared-alias"}), encoding="utf-8",
        )
    (tmp_path / "bad.json").write_text("invalid JSON", encoding="utf-8")
    store = CanvasStore(tmp_path)
    assert store.get("shared-alias")["name"] == "z"
    (tmp_path / "z.json").unlink()
    assert store.get("shared-alias")["name"] == "a"
    original = canvas_store_mod._extract_doc_meta

    def readable_now(path: Path, size: int) -> tuple[str, str, str] | None:
        return ("Recovered", "", "recovered-alias") if path.stem == "bad" else original(path, size)

    monkeypatch.setattr(canvas_store_mod, "_extract_doc_meta", readable_now)
    (tmp_path / "new.json").write_text(json.dumps(create_empty_document(name="New")), encoding="utf-8")
    assert [item["name"] for item in store.list_documents()] == ["a", "Recovered", "New"]
    assert store.get("shared-alias")["name"] == "a"


def test_store_index_retries_transient_read_failure_without_a_file_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    document = {**create_empty_document(name="Recoverable"), "id": "legacy-id"}
    path = tmp_path / "document.json"
    path.write_text(json.dumps(document), encoding="utf-8")
    (tmp_path / "invalid.json").write_text("invalid JSON", encoding="utf-8")
    store = CanvasStore(tmp_path)
    read_attempts: list[Path] = []
    original = Path.read_text
    locked = True

    def read_text(self: Path, *, encoding: str) -> str:
        read_attempts.append(self)
        if self == path and locked:
            raise PermissionError("temporary file lock")
        return original(self, encoding=encoding)

    monkeypatch.setattr(Path, "read_text", read_text)
    assert store.list_documents() == []
    assert read_attempts.count(path) == 1
    locked = False
    assert store.list_documents() == [{"id": "document", "name": "Recoverable", "updatedAt": document["updatedAt"]}]
    assert read_attempts.count(path) == 2
    read_attempts.clear()
    assert len(store.list_documents()) == 1
    assert read_attempts == []
    assert store.get("legacy-id")["id"] == "document"


def test_store_index_detects_external_file_changes(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    store.create(name="Original")
    store.list_documents()

    body = create_empty_document(name="External")
    body["id"] = "ext-id"
    (tmp_path / "ext.json").write_text(json.dumps(body), encoding="utf-8")

    listed = store.list_documents()
    names = {item["name"] for item in listed}
    assert "External" in names

    by_inner = store.get("ext-id")
    assert by_inner is not None
    assert by_inner["name"] == "External"


def test_store_index_detects_external_changes_to_existing_document(tmp_path: Path) -> None:
    first_store = CanvasStore(tmp_path)
    created = first_store.create(name="Original")
    first_store.list_documents()

    second_store = CanvasStore(tmp_path)
    second_store.save({**created, "name": "Renamed elsewhere"}, touch=False)

    assert first_store.list_documents()[0]["name"] == "Renamed elsewhere"


def test_history_digest_detects_external_changes(tmp_path: Path) -> None:
    first_store = CanvasStore(tmp_path)
    created = first_store.create(name="Shared history")
    doc_id = created["id"]
    first_store.save_history(doc_id, [{"type": "diff", "ops": [{"value": "first"}]}], [])
    stale_digest = first_store.get_history_digest(doc_id)

    second_store = CanvasStore(tmp_path)
    second_store.save_history(doc_id, [{"type": "diff", "ops": [{"value": "external"}]}], [])

    with pytest.raises(ValueError, match="base"):
        first_store.save_history_delta(
            doc_id,
            past_prefix=1,
            past_suffix=[{"type": "diff", "ops": [{"value": "local"}]}],
            future_prefix=0,
            future_suffix=[],
            base_digest=str(stale_digest),
        )


def test_save_history_drops_oversized_entries(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Hist")
    doc_id = created["id"]
    huge = {"type": "diff", "ops": [{"v": "x" * (9 * 1024 * 1024)}]}
    small = {"type": "diff", "ops": [{"v": "ok"}]}
    assert store.save_history(doc_id, [huge, small], []) is True
    hist = store.get_history(doc_id)
    assert hist["past"] == [small]
    assert hist["future"] == []


def test_get_history_skips_oversized_entries_on_disk(tmp_path: Path) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="Hist")
    doc_id = created["id"]
    path = store._history_path_for(doc_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "past": [
                    {"type": "diff", "ops": [{"v": "x" * (9 * 1024 * 1024)}]},
                    {"type": "diff", "ops": [{"v": "keep"}]},
                ],
                "future": [],
            }
        ),
        encoding="utf-8",
    )
    hist = store.get_history(doc_id)
    assert hist["past"] == [{"type": "diff", "ops": [{"v": "keep"}]}]


def test_normalize_allows_component_layer_type() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "comp-1", "component", "Botón",
            box_css("10mm", "10mm", "40mm", "12mm", {"--background-color": "#3366FF"}),
            meta={"componentId": "comp-1"},
        )
    )
    doc = normalize_document(raw)
    types = [layer["type"] for layer in doc["layers"]]
    assert "component" in types
    master = next(layer for layer in doc["layers"] if layer["id"] == "comp-1")
    assert master["meta"]["componentId"] == "comp-1"


def test_normalize_preserves_instance_meta_fields() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "inst-1", "component", "Botón instancia",
            box_css("50mm", "10mm", "40mm", "12mm", {"--background-color": "#FF0000"}),
            meta={
                "instanceOf": "comp-1",
                "variant": "primary",
                "overrideVars": {
                    "--translate-x": "50mm",
                    "--background-color": "#FF0000",
                },
            },
        )
    )
    doc = normalize_document(raw)
    inst = next(layer for layer in doc["layers"] if layer["id"] == "inst-1")
    assert inst["meta"]["instanceOf"] == "comp-1"
    assert inst["meta"]["variant"] == "primary"
    assert inst["meta"]["overrideVars"]["--translate-x"] == "50mm"
    assert inst["meta"]["overrideVars"]["--background-color"] == "#FF0000"


def test_normalize_omits_invalid_instance_meta() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "inst-bad", "component", "Bad",
            box_css("0mm", "0mm", "40mm", "12mm"),
            meta={
                "instanceOf": "   ",
                "variant": "",
                "overrideVars": {
                    "--width": 40,
                    123: "nope",
                    "--bad": {"nested": True},
                },
                "componentId": "",
            },
        )
    )
    doc = normalize_document(raw)
    inst = next(layer for layer in doc["layers"] if layer["id"] == "inst-bad")
    meta = inst.get("meta") or {}
    assert "instanceOf" not in meta
    assert "variant" not in meta
    assert "componentId" not in meta
    assert meta.get("overrideVars") == {"--width": "40"}


def test_normalize_preserves_component_variants() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "comp-1", "component", "Botón",
            box_css("10mm", "10mm", "40mm", "12mm"),
            meta={
                "componentId": "comp-1",
                "variants": {
                    "primary": {"--background-color": "#3366FF"},
                    "bad": "nope",
                    "": {"--background-color": "#000"},
                },
            },
        )
    )
    doc = normalize_document(raw)
    master = next(layer for layer in doc["layers"] if layer["id"] == "comp-1")
    assert master["meta"]["variants"] == {"primary": {"--background-color": "#3366FF"}}


def test_duplicate_document_remaps_instanceOf_and_componentId() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "comp-1", "component", "Master", box_css("10mm", "10mm", "40mm", "12mm"), meta={"componentId": "comp-1"}
        )
    )
    raw["layers"].append(
        canvas_layer(
            "inst-1", "component", "Inst",
            box_css("50mm", "10mm", "40mm", "12mm"),
            meta={"instanceOf": "comp-1", "overrideVars": {"--translate-x": "50mm"}},
        )
    )
    dup = duplicate_document(raw)
    by_name = {layer["name"]: layer for layer in dup["layers"]}
    master = by_name["Master"]
    inst = by_name["Inst"]
    assert master["id"] != "comp-1"
    assert master["meta"]["componentId"] == master["id"]
    assert inst["meta"]["instanceOf"] == master["id"]
    assert inst["meta"]["overrideVars"]["--translate-x"] == "50mm"


def test_normalize_allows_boolean_layer_type() -> None:
    raw = create_empty_document()
    raw["layers"].extend(
        [
            _text_layer("a"),
            _text_layer("b"),
            canvas_layer(
                "bool-1", "boolean", "Booleana",
                box_css("10mm", "10mm", "40mm", "40mm"),
                meta={
                    "ops": [
                        {"op": "union", "layerId": "a"},
                        {"op": "subtract", "layerId": "b"},
                    ]
                },
            ),
        ]
    )
    doc = normalize_document(raw)
    types = [layer["type"] for layer in doc["layers"]]
    assert "boolean" in types
    layer = next(layer for layer in doc["layers"] if layer["id"] == "bool-1")
    assert layer["meta"]["ops"] == [
        {"op": "union", "layerId": "a"},
        {"op": "subtract", "layerId": "b"},
    ]


def test_normalize_preserves_mask_and_boolean_ops() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "masked-1", "image", "Foto", box_css("0mm", "0mm", "40mm", "40mm"), meta={"maskLayerId": "mask-shape"}
        )
    )
    doc = normalize_document(raw)
    layer = next(layer for layer in doc["layers"] if layer["id"] == "masked-1")
    assert layer["meta"]["maskLayerId"] == "mask-shape"


def test_normalize_omits_invalid_mask_and_ops() -> None:
    raw = create_empty_document()
    raw["layers"].append(_text_layer("ok"))
    raw["layers"].append(
        canvas_layer(
            "bad-bool", "boolean", "Bad",
            box_css("0mm", "0mm", "40mm", "40mm"),
            meta={
                "maskLayerId": "   ",
                "ops": [
                    {"op": "merge", "layerId": "a"},
                    {"op": "union", "layerId": ""},
                    {"op": "intersect", "layerId": "ok"},
                    "not-a-dict",
                    {"op": "exclude"},
                ],
            },
        )
    )
    doc = normalize_document(raw)
    layer = next(layer for layer in doc["layers"] if layer["id"] == "bad-bool")
    meta = layer.get("meta") or {}
    assert "maskLayerId" not in meta
    assert meta.get("ops") == [{"op": "intersect", "layerId": "ok"}]


def test_normalize_prunes_dangling_and_self_referencing_parent_id() -> None:
    raw = create_empty_document()
    raw["layers"].extend(
        [
            canvas_layer(
                "valid-child", "text", "Child",
                box_css("0mm", "0mm", "20mm", "10mm"),
                value="Text",
                parentId="non-existent-parent",
            ),
            canvas_layer(
                "self-loop", "text", "Loop",
                box_css("0mm", "0mm", "20mm", "10mm"),
                value="Text",
                parentId="self-loop",
            ),
        ]
    )
    doc = normalize_document(raw)
    valid_child = next(layer for layer in doc["layers"] if layer["id"] == "valid-child")
    self_loop = next(layer for layer in doc["layers"] if layer["id"] == "self-loop")
    assert "parentId" not in valid_child
    assert "parentId" not in self_loop


def test_normalize_preserves_autolayout_padding_and_meta_variants() -> None:
    raw = create_empty_document()
    raw["layers"].append(
        canvas_layer(
            "frame-auto", "frame", "AutoLayout Frame",
            box_css("0mm", "0mm", "50mm", "30mm"),
            meta={
                "autoLayout": {
                    "direction": "row",
                    "gapMm": 4.0,
                    "padMm": 8.0,
                    "padTopMm": 10.0,
                    "padRightMm": 12.0,
                    "padBottomMm": 6.0,
                    "padLeftMm": 14.0,
                    "alignMain": "center",
                    "alignCross": "stretch",
                    "sizing": "hug",
                    "wrap": True,
                    "crossGapMm": 5.5,
                },
                "layoutSizingMain": "fill",
                "layoutSizingCross": "hug",
                "variantProps": {"theme": "dark", "size": "lg"},
                "variantBinding": {
                    "fieldKey": "estado",
                    "fallbackVariant": "normal",
                    "mapping": {"A": "alta", "B": "baja"},
                    "propBindings": {
                        "tipo": {"fieldKey": "cat", "fallback": "def"},
                    },
                },
            },
        )
    )
    doc = normalize_document(raw)
    layer = next(lyr for lyr in doc["layers"] if lyr["id"] == "frame-auto")
    meta = layer.get("meta") or {}
    al = meta.get("autoLayout") or {}
    assert al.get("padTopMm") == 10.0
    assert al.get("padRightMm") == 12.0
    assert al.get("padBottomMm") == 6.0
    assert al.get("padLeftMm") == 14.0
    assert al.get("wrap") is True
    assert al.get("crossGapMm") == 5.5
    assert meta.get("layoutSizingMain") == "fill"
    assert meta.get("layoutSizingCross") == "hug"
    assert meta.get("variantProps") == {"theme": "dark", "size": "lg"}
    assert meta.get("variantBinding") == {
        "fieldKey": "estado",
        "fallbackVariant": "normal",
        "mapping": {"A": "alta", "B": "baja"},
        "propBindings": {
            "tipo": {"fieldKey": "cat", "fallback": "def"},
        },
    }


def _count_document_serializations(monkeypatch: pytest.MonkeyPatch, doc_id: str) -> list[int]:
    real_dumps = canvas_store_mod.json.dumps
    calls: list[int] = []

    def counting_dumps(obj: object, *args: object, **kwargs: object) -> str:
        if isinstance(obj, dict) and obj.get("id") == doc_id:
            calls.append(1)
        return real_dumps(obj, *args, **kwargs)

    monkeypatch.setattr(canvas_store_mod.json, "dumps", counting_dumps)
    return calls


def _count_history_payload_serializations(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    real_dumps = canvas_store_mod.json.dumps
    calls: list[int] = []

    def counting_dumps(obj: object, *args: object, **kwargs: object) -> str:
        if isinstance(obj, dict) and set(obj) == {"past", "future"}:
            calls.append(1)
        return real_dumps(obj, *args, **kwargs)

    monkeypatch.setattr(canvas_store_mod.json, "dumps", counting_dumps)
    return calls


def test_store_save_serializes_the_document_once(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    document = create_empty_document(name="Serialización única")
    document["layers"].append({"id": "layer-big", "type": "text", "name": "Big", "value": "x" * 200_000})
    doc_id = str(document["id"])
    calls = _count_document_serializations(monkeypatch, doc_id)

    store.save(document)

    assert len(calls) == 1, f"the document must be serialized once, got {len(calls)}"
    assert (tmp_path / f"{doc_id}.json").exists()


def test_canvas_save_handler_serializes_the_document_once(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    monkeypatch.setattr(canvas_handlers, "is_memory_pressure", lambda: False)
    document = create_empty_document(name="Handler single encode")
    document["layers"].append({"id": "layer-big", "type": "text", "name": "Big", "value": "x" * 200_000})
    doc_id = str(document["id"])
    calls = _count_document_serializations(monkeypatch, doc_id)

    result = canvas_handlers.canvas_save({"document": document})

    assert result["document"]["id"] == doc_id
    assert len(calls) == 1, f"canvas_save must serialize the document once, got {len(calls)}"


def test_canvas_save_slim_returns_meta_only(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    monkeypatch.setattr(canvas_handlers, "is_memory_pressure", lambda: False)
    document = create_empty_document(name="Slim save")
    document["layers"].append({"id": "layer-big", "type": "text", "name": "Big", "value": "x" * 200_000})
    doc_id = str(document["id"])

    result = canvas_handlers.canvas_save({"document": document, "slim": True})

    assert result["slim"] is True
    meta = result["document"]
    assert meta["id"] == doc_id
    assert meta["name"] == "Slim save"
    assert meta["updatedAt"]
    assert "layers" not in meta
    assert set(meta) <= {"id", "name", "updatedAt", "version", "page", "pages"}
    persisted = store.get(doc_id)
    assert persisted is not None and persisted["layers"][-1]["value"] == "x" * 200_000


def test_store_save_history_assembles_payload_from_entry_encodings(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="History assembled payload")
    doc_id = str(created["id"])
    entry = {"type": "diff", "ops": [{"v": "y" * 50_000}]}
    expected = encode_canvas_json({"past": [entry], "future": [entry]})

    calls = _count_history_payload_serializations(monkeypatch)

    store.save_history(doc_id, [entry], [entry])

    assert calls == [], "the aggregated history payload must not be serialized again"
    assert store._history_path_for(doc_id).read_bytes() == expected


def test_canvas_save_handler_assembles_history_payload_from_entry_encodings(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    monkeypatch.setattr(canvas_handlers, "is_memory_pressure", lambda: False)
    created = store.create(name="History IPC assembled payload")
    doc_id = str(created["id"])
    entry = {"type": "diff", "ops": [{"v": "z" * 50_000}]}
    expected = encode_canvas_json({"past": [entry], "future": [entry]})

    calls = _count_history_payload_serializations(monkeypatch)

    canvas_handlers.canvas_save_history({"id": doc_id, "past": [entry], "future": [entry]})

    assert calls == [], "canvas_save_history must not serialize the aggregated payload again"
    assert store._history_path_for(doc_id).read_bytes() == expected


def test_canvas_save_reports_unencodable_documents_as_validation_errors(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    monkeypatch.setattr(canvas_handlers, "is_memory_pressure", lambda: False)
    document = create_empty_document(name="\ud800")

    with pytest.raises(ValidationError, match="no serializables") as exc_info:
        canvas_handlers.canvas_save({"document": document})

    assert list(tmp_path.glob("*.json")) == []
    assert "limit_bytes" not in exc_info.value.details


def test_canvas_save_reports_limit_bytes_only_on_size_violations(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    monkeypatch.setattr(canvas_handlers, "is_memory_pressure", lambda: False)
    monkeypatch.setattr(canvas_store_mod, "MAX_CANVAS_DOCUMENT_BYTES", 64, raising=False)
    monkeypatch.setattr(canvas_handlers, "MAX_CANVAS_DOCUMENT_BYTES", 64)

    document = create_empty_document(name="x" * 512)
    with pytest.raises(ValidationError, match="límite") as exc_info:
        canvas_handlers.canvas_save({"document": document})
    assert exc_info.value.details.get("limit_bytes") == 64


def test_canvas_save_history_reports_unencodable_payloads_as_validation_errors(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)
    monkeypatch.setattr(canvas_handlers, "is_memory_pressure", lambda: False)
    created = store.create(name="History unencodable")

    with pytest.raises(ValidationError, match="no serializables"):
        canvas_handlers.canvas_save_history(
            {"id": created["id"], "past": [{"type": "diff", "ops": [{"v": "\ud800"}]}], "future": []},
        )


def test_spill_paths_sanitize_ids_with_path_characters(tmp_path: Path, monkeypatch) -> None:
    store = CanvasStore(tmp_path)
    monkeypatch.setattr("backend.core.canvas.get_canvas_store", lambda: store)

    hostile = "doc:ads"
    for suffix in (".json", "_history.json"):
        path = canvas_handlers._spill_file_path(hostile, suffix)
        assert ":" not in path.name
        assert path.parent == store.spill_dir

    written = canvas_handlers._spill_payload(hostile, {"a": 1})
    assert written is not None
    assert Path(written).is_file()
    assert json.loads(Path(written).read_text(encoding="utf-8"))["a"] == 1

    canvas_handlers._cleanup_spill(hostile)
    assert not Path(written).exists()


def test_store_get_future_version_raises_and_preserves_file(tmp_path: Path) -> None:
    from backend.core.exceptions import UnsupportedFormatVersionError

    store = CanvasStore(tmp_path)
    created = store.create(name="Future")
    path = tmp_path / f"{created['id']}.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["version"] = 99
    original = json.dumps(payload, ensure_ascii=False)
    path.write_text(original, encoding="utf-8")

    with pytest.raises(UnsupportedFormatVersionError):
        store.get(created["id"])
    assert path.read_text(encoding="utf-8") == original


def test_store_save_future_version_rejects_without_writing(tmp_path: Path) -> None:
    from backend.core.exceptions import UnsupportedFormatVersionError

    store = CanvasStore(tmp_path)
    created = store.create(name="Base")
    path = tmp_path / f"{created['id']}.json"
    before = path.read_text(encoding="utf-8")

    future = {**created, "version": 99, "name": "Degraded"}
    with pytest.raises(UnsupportedFormatVersionError):
        store.save(future, touch=False)
    assert path.read_text(encoding="utf-8") == before


def test_canvas_bootstrap_skips_auto_open_for_future_version(tmp_path: Path, monkeypatch) -> None:
    store = CanvasStore(tmp_path)
    created = store.create(name="FutureLatest")
    path = tmp_path / f"{created['id']}.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload["version"] = 99
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    monkeypatch.setattr(canvas_handlers._canvas_core, "get_canvas_store", lambda: store)
    result = canvas_handlers.canvas_bootstrap({})
    assert result["document"] is None
    assert any(doc["id"] == created["id"] for doc in result["documents"])
