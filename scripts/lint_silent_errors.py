import ast
import json
import os
import re
import subprocess
import sys
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = re.compile(r"\.(?:[cm]?[jt]sx?|py)$")
TEST = re.compile(r"(^|/)(?:tests?|__tests__|fixtures|benchmarks)/|\.(?:test|spec)\.|/test-setup\.|/conversionViewFixture\.")


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, encoding="utf-8")


def handler_kind(node: ast.ExceptHandler) -> str | None:
    if len(node.body) != 1:
        return None
    action = node.body[0]
    if isinstance(action, ast.Pass):
        return "empty"
    if isinstance(action, ast.Continue):
        return "continue"
    if isinstance(action, ast.Return):
        value = action.value
        if value is None or isinstance(value, ast.Constant):
            return "fallback"
        if isinstance(value, (ast.List, ast.Tuple)) and not value.elts:
            return "fallback"
        if isinstance(value, ast.Dict):
            if not value.keys:
                return "fallback"
            for key, item in zip(value.keys, value.values, strict=True):
                if (isinstance(key, ast.Constant) and key.value in {"success", "ok", "saved", "deleted"}
                        and isinstance(item, ast.Constant) and item.value is True):
                    return "false-success"
    return None


def python_issues(file: str, source: str) -> list[tuple[int, str]]:
    issues = []
    for node in ast.walk(ast.parse(source, filename=file)):
        if isinstance(node, ast.ExceptHandler) and (kind := handler_kind(node)):
            specific = node.type and not (isinstance(node.type, ast.Name) and node.type.id in {"Exception", "BaseException"})
            issues.append((node.lineno, "except-" + ("specific-" if specific else "") + kind))
        if isinstance(node, ast.Return) and isinstance(node.value, ast.Name) and re.match(r"(mock|fake|dummy)(_|$)", node.value.id):
            issues.append((node.lineno, "mock"))
        if not isinstance(node, ast.Call) or not isinstance(node.func, (ast.Name, ast.Attribute)):
            continue
        name = node.func.attr if isinstance(node.func, ast.Attribute) else node.func.id
        if name == "suppress" and ast.unparse(node.func) in {"suppress", "contextlib.suppress"}:
            broad = any(isinstance(arg, ast.Name) and arg.id in {"Exception", "BaseException"} for arg in node.args)
            issues.append((node.lineno, "suppress" if broad else "suppress-specific"))
        if name == "rmtree" and any(
            arg.arg == "ignore_errors" and isinstance(arg.value, ast.Constant) and arg.value.value is True
            for arg in node.keywords
        ):
            issues.append((node.lineno, "ignore-errors"))
    return issues


def scan(sources: dict[str, str]) -> dict[str, list[tuple[int, str]]]:
    web = [(file, text) for file, text in sources.items() if not file.endswith(".py")]
    output = subprocess.check_output(
        ["node", "scripts/silent-errors.js"], cwd=ROOT, input=json.dumps(web), encoding="utf-8"
    )
    issues = {file: rows for (file, _), rows in zip(web, json.loads(output), strict=True)}
    for file, text in sources.items():
        if file.endswith(".py"):
            issues[file] = python_issues(file, text)
    return issues


def unchanged_issues(before: str, after: str, issues: list[tuple[int, str]]) -> set[tuple[int, str]]:
    if not issues:
        return set()
    matcher = SequenceMatcher(None, before.splitlines(), after.splitlines(), autojunk=False)
    unchanged = {}
    for old, new, size in matcher.get_matching_blocks():
        for offset in range(1, size + 1):
            unchanged[old + offset] = new + offset
    return {(unchanged[line], kind) for line, kind in issues if line in unchanged}


def main() -> int:
    inventory = "--all" in sys.argv
    paths = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0")
    files = {f for f in paths if SOURCE.search(f) and (ROOT / f).is_file()}
    original = {}
    if not inventory:
        target = os.getenv("GITHUB_BASE_REF")
        base = git("merge-base", "HEAD", f"origin/{target}").strip() if target else "HEAD"
        if not target and os.getenv("GITHUB_EVENT_NAME") == "push":
            base = "HEAD^"
        changed = set(git("diff", "--no-renames", "--name-only", "-z", base).split("\0"))
        tracked = set(git("ls-files", "-z").split("\0"))
        existing = set(git("ls-tree", "-r", "-z", "--name-only", base).split("\0"))
        files = {f for f in files if not TEST.search(f) and (f in changed or f not in tracked)}
        original = {f: git("show", f"{base}:{f}").removeprefix("\ufeff") for f in files & existing}
    previous = scan(original) if original else {}
    sources = {f: (ROOT / f).read_text(encoding="utf-8-sig") for f in files}
    current = scan(sources)
    count = 0
    for file, issues in sorted(current.items()):
        known = unchanged_issues(original.get(file, ""), sources[file], previous.get(file, []))
        for line, kind in sorted(issues):
            if (line, kind) in known:
                continue
            if not inventory and kind in {"except-specific-continue", "except-specific-fallback", "suppress-specific"}:
                continue
            scope = "test" if TEST.search(file) else "source"
            print(f"{file}:{line} [{kind}] {scope}")
            count += 1
    if inventory:
        print(f"{len(files)} archivos, {count} candidatos", file=sys.stderr)
        return 0
    if count:
        print("Propaga el error o informa del fallo antes de recuperarte. No simules un resultado.")
    return int(bool(count))


if __name__ == "__main__":
    sys.exit(main())
