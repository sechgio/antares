from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_RESOURCE = re.compile(r'resource_path\(\s*"([^"]+)"')
_DATA = re.compile(r"\(str\((?:backend_dir|project_dir)((?: / '[^']+')+)\), '[^']+'\)")
_DEV_ONLY = ("data/",)


def _bundled_prefixes(spec: str) -> list[str]:
    prefixes = []
    for match in _DATA.finditer(spec):
        parts = re.findall(r"'([^']+)'", match.group(1))
        base = "backend/" if match.group(0).startswith("(str(backend_dir") else ""
        prefixes.append(base + "/".join(parts))
    if "(project_dir / 'shared').glob('*.json')" in spec:
        prefixes.append("shared/")
    return prefixes


def _extra_resources() -> list[str]:
    builder = (ROOT / "electron-builder.yml").read_text(encoding="utf-8")
    section = builder.split("extraResources:", 1)[1]
    return re.findall(r"^  - from: (\S+)\n    to: \1$", section, flags=re.M)


def _missing(spec: str, paths: set[str], extra: list[str] | None = None) -> list[str]:
    prefixes = _bundled_prefixes(spec) + (extra or [])
    return sorted(
        path
        for path in paths
        if not path.startswith(_DEV_ONLY)
        and not any(path == prefix or path.startswith(prefix.rstrip("/") + "/") for prefix in prefixes)
    )


def _resource_paths() -> set[str]:
    found: set[str] = set()
    for source in (ROOT / "backend").rglob("*.py"):
        found.update(_RESOURCE.findall(source.read_text(encoding="utf-8")))
    return found


def test_every_backend_resource_is_bundled_in_the_frozen_backend() -> None:
    spec = (ROOT / "backend" / "backend.spec").read_text(encoding="utf-8")
    assert _missing(spec, _resource_paths(), _extra_resources()) == []


def test_resource_check_reports_an_unbundled_file() -> None:
    spec = "_datas = [\n    (str(backend_dir / 'templates'), 'backend/templates'),\n]\n"
    assert _missing(spec, {"backend/templates/x.html", "shared/design-schema.json"}) == ["shared/design-schema.json"]
