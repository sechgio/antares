from __future__ import annotations

from pathlib import Path


def test_all_lazy_handler_modules_are_in_pyinstaller_spec() -> None:
    spec = (Path(__file__).resolve().parent.parent / "backend" / "backend.spec").read_text(encoding="utf-8")
    assert "collect_submodules('backend.handlers')" in spec
