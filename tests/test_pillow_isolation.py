import runpy
import subprocess
import sys
from importlib import import_module
from pathlib import Path
from types import ModuleType

import pytest

BLOCKED = {"PIL.ImageMath", "PIL._imagingmath"}


def test_backend_disables_image_math_only():
    import_module("backend")
    assert import_module("PIL.Image").new("RGB", (1, 1)).size == (1, 1)
    for name in BLOCKED:
        with pytest.raises(ModuleNotFoundError, match=name):
            import_module(name)


def test_preloaded_image_math_stops_backend():
    result = subprocess.run(
        [sys.executable, "-c", "from PIL import ImageMath; import backend"],
        capture_output=True, text=True, check=False,
    )
    assert result.returncode != 0 and "con ImageMath cargado" in result.stderr


def test_frozen_backend_excludes_image_math(monkeypatch):
    hooks = ModuleType("PyInstaller.utils.hooks")
    modules = [*BLOCKED, "PIL.Image"]
    monkeypatch.setattr(hooks, "collect_submodules", lambda name: modules if name == "PIL" else [], raising=False)
    monkeypatch.setattr(hooks, "collect_data_files", lambda name: [], raising=False)
    monkeypatch.setitem(sys.modules, "PyInstaller.utils.hooks", hooks)

    class ManifestChecked(Exception):
        pass

    def verify(*args, hiddenimports, excludes, **kwargs):
        assert BLOCKED.issubset(excludes)
        assert BLOCKED.isdisjoint(hiddenimports)
        assert "PIL.Image" in hiddenimports and "PIL.Image" not in excludes
        raise ManifestChecked

    spec = Path(__file__).resolve().parents[1] / "backend" / "backend.spec"
    with pytest.raises(ManifestChecked):
        runpy.run_path(str(spec), init_globals={"Analysis": verify})
