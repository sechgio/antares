from __future__ import annotations

import json
from pathlib import Path

import pytest

from backend.core.design.store import DesignStore
from backend.core.exceptions import UnsupportedFormatVersionError


def test_design_store_rejects_future_version_without_writing(tmp_path: Path) -> None:
    store = DesignStore(tmp_path)
    created = store.create_empty("Futuro")
    path = tmp_path / f"{created['id']}.json"
    before = path.read_text(encoding="utf-8")

    with pytest.raises(UnsupportedFormatVersionError):
        store.save_document({**created, "version": 99})
    assert path.read_text(encoding="utf-8") == before

    payload = json.loads(before)
    payload["version"] = 99
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(UnsupportedFormatVersionError):
        store.get_document(created["id"])
