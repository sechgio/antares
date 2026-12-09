from __future__ import annotations

import json
from pathlib import Path

from backend.core.ipc_catalog import handler_module_for
from backend.handlers import _HANDLER_MODULES


def test_all_lazy_handler_modules_are_in_pyinstaller_spec() -> None:
    spec = (Path(__file__).resolve().parent.parent / "backend" / "backend.spec").read_text(encoding="utf-8")
    catalog_path = Path(__file__).resolve().parent.parent / "shared" / "ipc-method-catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    modules = {
        *_HANDLER_MODULES,
        *(
            mod
            for method in catalog["methods"]
            if (mod := handler_module_for(method)) is not None
        ),
    }
    uses_collect = "collect_submodules('backend.handlers')" in spec
    missing = [] if uses_collect else sorted(m for m in modules if f"'{m}'" not in spec)
    assert missing == [], f"Add these to backend.spec hiddenimports: {missing}"
    assert uses_collect
    assert "ipc-method-catalog.json" in spec


def test_pyinstaller_manifest_supplies_design_schema(tmp_path, monkeypatch):
    import runpy
    import shutil
    import sys
    from types import ModuleType

    import pytest

    from backend.core.design import models

    class ManifestCaptured(Exception):
        pass

    hooks = ModuleType("PyInstaller.utils.hooks")
    monkeypatch.setattr(hooks, "collect_submodules", lambda _name: [], raising=False)
    monkeypatch.setattr(hooks, "collect_data_files", lambda _name: [], raising=False)
    monkeypatch.setitem(sys.modules, "PyInstaller.utils.hooks", hooks)
    manifest = []

    def capture_analysis(_scripts, *, datas, **_kwargs):
        manifest.extend(datas)
        raise ManifestCaptured

    spec = Path(__file__).resolve().parent.parent / "backend" / "backend.spec"
    with pytest.raises(ManifestCaptured):
        runpy.run_path(str(spec), init_globals={"Analysis": capture_analysis})

    (source,) = [Path(file) for file, dest in manifest if dest == "shared" and Path(file).name == "design-schema.json"]
    (tmp_path / "shared").mkdir()
    shutil.copy2(source, tmp_path / "shared" / source.name)
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    schema = models._load_design_schema()
    assert "bullets" in schema["layouts"]
    assert "16x9" in schema["pagePresets"]
