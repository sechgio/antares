from __future__ import annotations

from pathlib import Path
from typing import Any

from backend.core.jinja_environment import SHARED_TEMPLATE_DIR, compose_bundled_template
from backend.handlers.common import validate_params, with_locale
from backend.utils.paths import resource_path, user_data_path


def _bundled_template_dirs() -> list[Path]:
    candidates = [
        resource_path("backend/templates"),
        resource_path("templates"),
        Path(__file__).resolve().parent.parent / "templates",
    ]
    bundled: list[Path] = []
    for directory in candidates:
        try:
            if directory.is_dir():
                bundled.append(directory.resolve())
        except (OSError, RuntimeError):
            continue
    return bundled


def _preview_template_dirs() -> list[Path]:
    candidates: list[Path] = []
    user_dir = user_data_path("templates")
    try:
        if user_dir.is_dir() and any(user_dir.glob("*.html")):
            candidates.append(user_dir)
    except OSError:
        pass
    candidates.extend(_bundled_template_dirs())

    existing: list[Path] = []
    seen: set[Path] = set()
    for cand in candidates:
        try:
            resolved = cand.resolve()
            if resolved.exists() and resolved.is_dir() and resolved not in seen:
                seen.add(resolved)
                existing.append(resolved)
        except OSError:
            continue
    return existing


def _is_nested_template_file(path: Path, root: Path) -> bool:
    return not path.is_symlink() and root in path.resolve().parents and not any(p.is_symlink() for p in path.parents)


@with_locale
def templates_list(params: dict[str, Any]) -> dict[str, list[dict[str, str]]]:
    dirs = _preview_template_dirs()
    recursive = params.get("recursive") is True
    seen_names: set[str] = set()
    templates: list[dict[str, str]] = []
    bundled = set(_bundled_template_dirs())
    for templates_dir in dirs:
        for f in sorted(templates_dir.rglob("*.html") if recursive else templates_dir.glob("*.html")):
            name = f.relative_to(templates_dir).as_posix() if recursive else f.name
            if templates_dir in bundled and name.startswith(f"{SHARED_TEMPLATE_DIR}/"):
                continue
            if name not in seen_names and f.is_file() and (
                not recursive or _is_nested_template_file(f, templates_dir)
            ):
                seen_names.add(name)
                templates.append(
                    {
                        "id": f.stem,
                        "name": name,
                        "filename": name,
                        "source": "html",
                    }
                )
    templates.sort(key=lambda t: t["name"].lower())
    return {"templates": templates}


def _resolve_template_file(root: Path, name: str, *, bundled: bool) -> Path | None:
    try:
        target = (root / name).resolve(strict=True)
        relative = target.relative_to(root)
        if not target.is_file():
            return None
    except (ValueError, OSError, RuntimeError):
        return None
    if bundled and relative.parts[0] == SHARED_TEMPLATE_DIR:
        return None
    return target


@with_locale
@validate_params("name")
def template_get(params: dict[str, Any]) -> dict[str, Any]:
    name = params.get("name", "")
    dirs = _preview_template_dirs()
    bundled = set(_bundled_template_dirs())
    for templates_dir in dirs:
        is_bundled = templates_dir in bundled
        target = _resolve_template_file(templates_dir, name, bundled=is_bundled)
        if target is None:
            continue
        content = target.read_text(encoding="utf-8")
        if is_bundled:
            content = compose_bundled_template(templates_dir, content)
        return {"name": name, "source": "html", "content": content}

    msg = f"Template not found: {name}"
    raise ValueError(msg)


HANDLERS = {
    "templates_list": templates_list,
    "template_get": template_get,
}

