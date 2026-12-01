from __future__ import annotations

import threading
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader, select_autoescape
from jinja2.sandbox import SandboxedEnvironment

EnvironmentGetter = Callable[[], Environment]


SHARED_TEMPLATE_DIR = "_shared"
_BUNDLED_INHERITANCE = '{% extends "_shared/'


def compose_bundled_template(root: Path, source: str) -> str:
    if not source.startswith(_BUNDLED_INHERITANCE):
        return source

    # Resolve layout blocks before the consumer supplies report data. Keep its
    # {{ expressions }} and raw-wrapped control flow for the final render.
    layout = SandboxedEnvironment(
        loader=FileSystemLoader(root),
        variable_start_string="[[",
        variable_end_string="]]",
        keep_trailing_newline=True,
        autoescape=False,
    )
    return layout.from_string(source).render()


class _BundledTemplateLoader(FileSystemLoader):
    def get_source(self, environment: Environment, template: str) -> tuple[str, str, Callable[[], bool]]:
        source, filename, current = super().get_source(environment, template)
        if not source.startswith(_BUNDLED_INHERITANCE):
            return source, filename, current

        directory = Path(filename).parent
        root = directory if (directory / SHARED_TEMPLATE_DIR).is_dir() else directory.parent
        assets = sorted((root / SHARED_TEMPLATE_DIR).iterdir())
        mtimes = [asset.stat().st_mtime_ns for asset in assets]

        def up_to_date() -> bool:
            try:
                return current() and mtimes == [asset.stat().st_mtime_ns for asset in assets]
            except OSError:
                return False

        return compose_bundled_template(root, source), filename, up_to_date


def resolve_core_templates_dir(module_file: str | Path) -> Path:
    module_dir = Path(module_file).resolve().parent
    bundled = module_dir.parent.parent / "templates"
    if bundled.exists():
        return bundled
    return module_dir.parent / "templates"


def make_cached_jinja_environment(
    templates_dir: Callable[[], Path],
    template_name: str,
    *,
    global_values: Mapping[str, Any] | None = None,
    filters: Mapping[str, Callable[..., Any]] | None = None,
) -> EnvironmentGetter:
    state: tuple[tuple[Path, int], Environment] | None = None
    lock = threading.Lock()

    def cache_key() -> tuple[Path, int]:
        directory = templates_dir()
        template = directory / template_name
        mtime = template.stat().st_mtime_ns if template.exists() else 0
        return directory, mtime

    def get_environment() -> Environment:
        nonlocal state
        key = cache_key()
        if state is not None and state[0] == key:
            return state[1]
        with lock:
            key = cache_key()
            if state is not None and state[0] == key:
                return state[1]
            environment = Environment(
                loader=_BundledTemplateLoader(str(key[0])),
                autoescape=select_autoescape(("html", "xml")),
                auto_reload=True,
            )
            if global_values is not None:
                environment.globals.update(global_values)
            if filters is not None:
                environment.filters.update(filters)
            state = key, environment
            return environment

    return get_environment
