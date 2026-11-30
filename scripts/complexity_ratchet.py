#!/usr/bin/env python3
"""Trinquete de complejidad ciclomática (lizard).

Las funciones ya registradas no pueden subir de CCN. Una función nueva no puede
pasar de 50. El techo baja con --update; subirlo exige --force.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import lizard

ROOT = Path(__file__).resolve().parents[1]
BASELINE_PATH = ROOT / ".complexity-baseline.json"
NEW_FUNCTION_MAX = 50
SOURCE_EXT = {".py", ".js", ".ts", ".tsx"}
SKIP_DIRS = {
    "node_modules",
    ".git",
    ".venv",
    "venv",
    "venv312",
    "dist",
    "dist-electron",
    "data",
    "coverage",
    "release",
    "build",
    "scratch",
    "agent-tools",
    ".mypy_cache",
    ".ruff_cache",
    ".pytest_cache",
    "__pycache__",
    ".workbuddy-ai",
    ".worktrees",
    "worktrees",
    ".superpowers",
    ".agents",
    ".github",
    "assets",
    "formatos",
}


@dataclass(frozen=True)
class Violation:
    kind: str
    key: str
    ccn: int
    ceiling: int | None

    def format(self) -> str:
        if self.kind == "regression":
            return f"{self.key}: CCN {self.ccn} supera el techo {self.ceiling}"
        if self.kind == "new":
            return f"{self.key}: función nueva con CCN {self.ccn} (máximo {self.ceiling})"
        if self.kind == "missing-baseline":
            return f"falta el baseline {self.key}"
        return f"{self.key}: CCN {self.ccn}"


def is_test_path(rel: str) -> bool:
    parts = rel.split("/")
    if "tests" in parts or "__tests__" in parts:
        return True
    name = parts[-1]
    return name.endswith((".test.ts", ".test.tsx", ".spec.ts", ".spec.tsx"))


def source_files(root: Path) -> list[Path]:
    found: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [name for name in dirnames if name not in SKIP_DIRS]
        for name in filenames:
            path = Path(dirpath) / name
            if path.suffix not in SOURCE_EXT:
                continue
            rel = path.relative_to(root).as_posix()
            if is_test_path(rel):
                continue
            found.append(path)
    return found


def measure(root: Path) -> dict[str, list[int]]:
    grouped: dict[str, list[int]] = {}
    for path in source_files(root):
        rel = path.relative_to(root).as_posix()
        info = lizard.analyze_file(str(path))
        for func in info.function_list:
            grouped.setdefault(f"{rel}::{func.name}", []).append(func.cyclomatic_complexity)
    return {key: sorted(values, reverse=True) for key, values in sorted(grouped.items())}


def evaluate(current: dict[str, list[int]], baseline: dict[str, list[int]] | None) -> list[Violation]:
    if baseline is None:
        return [Violation("missing-baseline", ".complexity-baseline.json", 0, None)]
    violations: list[Violation] = []
    # Homónimos ordenados de mayor a menor CCN y emparejados por índice: mover
    # una función de línea no cuenta como subida.
    for key, values in current.items():
        ceilings = baseline.get(key)
        if ceilings is None:
            violations.extend(Violation("new", key, ccn, NEW_FUNCTION_MAX) for ccn in values if ccn > NEW_FUNCTION_MAX)
            continue
        for index, ccn in enumerate(values):
            if index >= len(ceilings):
                if ccn > NEW_FUNCTION_MAX:
                    violations.append(Violation("new", key, ccn, NEW_FUNCTION_MAX))
                continue
            if ccn > ceilings[index]:
                violations.append(Violation("regression", key, ccn, ceilings[index]))
    return violations


def raised_ceilings(local: dict[str, list[int]], main: dict[str, list[int]] | None) -> list[Violation]:
    if main is None:
        return []
    violations: list[Violation] = []
    for key, values in local.items():
        previous = main.get(key)
        if previous is None:
            violations.extend(Violation("new", key, ccn, NEW_FUNCTION_MAX) for ccn in values if ccn > NEW_FUNCTION_MAX)
            continue
        for index, ccn in enumerate(values):
            if index >= len(previous):
                if ccn > NEW_FUNCTION_MAX:
                    violations.append(Violation("new", key, ccn, NEW_FUNCTION_MAX))
            elif ccn > previous[index]:
                violations.append(Violation("regression", key, ccn, previous[index]))
    return violations


def load_baseline(path: Path) -> dict[str, list[int]] | None:
    if not path.is_file():
        return None
    payload = json.loads(path.read_text(encoding="utf-8"))
    functions = payload.get("functions")
    if not isinstance(functions, dict):
        return None
    return {str(key): [int(value) for value in values] for key, values in functions.items()}


def dump_baseline(path: Path, functions: dict[str, list[int]]) -> None:
    payload = {
        "updatedAt": date.today().isoformat(),
        "newFunctionMax": NEW_FUNCTION_MAX,
        "functions": functions,
    }
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main_baseline() -> dict[str, list[int]] | None:
    try:
        raw = subprocess.run(
            ["git", "show", "origin/main:.complexity-baseline.json"],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
        ).stdout
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None
    payload = json.loads(raw)
    functions = payload.get("functions")
    if not isinstance(functions, dict):
        return None
    return {str(key): [int(value) for value in values] for key, values in functions.items()}


def render(violations: list[Violation]) -> str:
    if not violations:
        return "Complejidad ciclomática dentro del techo."
    lines = [f"{len(violations)} función(es) fuera del techo:"]
    lines.extend(f"  {item.format()}" for item in violations[:40])
    if len(violations) > 40:
        lines.append(f"  … y {len(violations) - 40} más")
    return "\n".join(lines)


def next_baseline(
    current: dict[str, list[int]],
    recorded: dict[str, list[int]] | None,
    *,
    force: bool,
) -> tuple[dict[str, list[int]], list[Violation]]:
    if recorded is None or force:
        return current, []
    blocked = evaluate(current, recorded)
    if blocked:
        return recorded, blocked
    merged = dict(recorded)
    merged.update(current)
    for key in list(merged):
        if key not in current:
            del merged[key]
    return dict(sorted(merged.items())), []


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Trinquete de CCN con lizard")
    parser.add_argument("--update", action="store_true", help="Reescribe el baseline con los CCN de hoy")
    parser.add_argument("--force", action="store_true", help="Permite subir un techo existente")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--baseline", type=Path, default=BASELINE_PATH)
    parser.add_argument("--skip-main", action="store_true", help="No compara el baseline con origin/main")
    return parser.parse_args(argv)


def run(argv: list[str]) -> int:
    args = parse_args(argv)
    root = args.root.resolve()
    baseline_path = args.baseline
    current = measure(root)
    recorded = load_baseline(baseline_path)
    if args.update:
        updated, blocked = next_baseline(current, recorded, force=args.force)
        if blocked and not args.force:
            print(render(blocked), file=sys.stderr)
            print("El baseline no se actualizó. --force sube el techo a propósito.", file=sys.stderr)
            return 1
        if not args.skip_main and baseline_path == BASELINE_PATH:
            blocked = raised_ceilings(updated, main_baseline())
            if blocked and not args.force:
                print(render(blocked), file=sys.stderr)
                return 1
        dump_baseline(baseline_path, updated)
        print(f"Baseline actualizado en {baseline_path} ({len(updated)} funciones).")
        return 0
    violations = evaluate(current, recorded)
    if recorded is not None and not args.skip_main and baseline_path == BASELINE_PATH:
        violations.extend(raised_ceilings(recorded, main_baseline()))
    print(render(violations))
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
