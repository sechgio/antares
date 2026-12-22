import sys
from importlib.abc import MetaPathFinder

# @external(CVE-2026-137940) ImageMath delega la aritmética vulnerable en la extensión nativa _imagingmath.
_BLOCKED = {"PIL.ImageMath", "PIL._imagingmath"}


class _BlockImageMath(MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname in _BLOCKED:
            raise ModuleNotFoundError(f"{fullname} deshabilitado por CVE-2026-137940", name=fullname)
        return None


if _BLOCKED.intersection(sys.modules):
    raise RuntimeError("El backend no puede iniciarse con ImageMath cargado")
sys.meta_path.insert(0, _BlockImageMath())
