import io
import json
import re
import subprocess
import sys
import tokenize
from collections.abc import Iterator
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WEB = {".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".css"}
PYTHON = {".py", ".spec"}
YAML = {".yml", ".yaml"}
OTHER = PYTHON | YAML | {".html", ".sql", ".ps1", ".sh"}
PUBLISHED_SQL_FACTS = {
    "20260722174432_drop_vistas_revoke_graphql.sql": {
        "GraphQL schema exposure and leaked-password protection require Management API",
        "(PATCH postgrest / config/auth); SQL cannot revoke supabase_admin schema grants",
        "nor toggle password_hibp_enabled.",
    },
    "20260828000000_canvas_lww_atomic.sql": {
        "Lock by document id even when the row does not exist yet. FOR UPDATE",
        "alone cannot lock a missing row, so two first-time inserts could race.",
    },
    "20260923162501_fix_user_profile_delete_realtime.sql": {
        "Supabase Realtime requires FULL replica identity to apply filters to DELETE events.",
    },
}
EXTERNAL = re.compile(r"@external\([\w@][\w .@/+-]*\)\s+\S+\s+\S")
LICENSE = re.compile(r"(?:@license\b|SPDX-License-Identifier:|Copyright\b|©)", re.IGNORECASE)
WEB_DIRECTIVE = re.compile(
    r"(?:@ts-(?:check|nocheck|ignore|expect-error)\b|/\s*<reference\s|"
    r"(?:eslint|oxlint)-(?:disable|enable)\b|(?:prettier|oxfmt)-ignore\b|"
    r"eslint\s+\S+:|globals?\s+[\w$]+(?:[,:]|$)|[@#]__PURE__\b|@jsx(?:ImportSource|Runtime|Frag)?\b)"
)
WEB_FILE_DIRECTIVE = re.compile(r"@refresh reset|@vitest-environment node")
CSS_DIRECTIVE = re.compile(r"(?:stylelint-(?:disable|enable)|(?:prettier|oxfmt)-ignore)\b")
PY_DIRECTIVE = re.compile(r"(?:allowlist(?:$|:)|noqa\b|(?:type|pyright|mypy|ruff|fmt|isort):\s*\S|pragma: no cover\b)")
SQL_TOKEN = re.compile(r"""'(?:''|[^'])*'|"(?:""|[^"])*"|--([^\n]*)|/\*(.*?)\*/""", re.DOTALL)
MARKUP_COMMENT = re.compile(r"<!--(.*?)-->|\{#(.*?)#\}", re.DOTALL)


def yaml_comments(source: str) -> Iterator[tuple[int, str]]:
    literals = []
    for token in yaml.scan(source):
        if not isinstance(token, yaml.ScalarToken) or not token.style:
            continue
        start = token.start_mark.index
        literals.append((start, token.end_mark.index))
        key = source[source.rfind("\n", 0, start) + 1:start].strip()
        if key == "run:" and token.style in {"|", ">"}:
            for offset, line in enumerate(source[start:token.end_mark.index].splitlines()):
                if line.lstrip().startswith("#"):
                    yield token.start_mark.line + offset + 1, line.lstrip()[1:]
    for match in re.finditer(r"(?m)(?<!\S)#(.*)", source):
        if any(start <= match.start() < end for start, end in literals):
            continue
        prefix = source[source.rfind("\n", 0, match.start()) + 1:match.start()]
        if re.fullmatch(r"\s*uses:\s+\S+@[\da-f]{40}\s+", prefix) and re.fullmatch(r" v\d+\.\d+\.\d+", match[1]):
            continue
        yield source.count("\n", 0, match.start()) + 1, match[1]


def comments(file: Path, source: str) -> Iterator[tuple[int, str]]:
    if file.suffix in PYTHON:
        for token in tokenize.generate_tokens(io.StringIO(source).readline):
            if token.type == tokenize.COMMENT:
                yield token.start[0], token.string[1:]
    elif file.suffix in YAML:
        yield from yaml_comments(source)
    elif file.suffix in {".html", ".sql"}:
        pattern = SQL_TOKEN if file.suffix == ".sql" else MARKUP_COMMENT
        for match in pattern.finditer(source):
            if match.lastindex:
                yield source.count("\n", 0, match.start()) + 1, match[match.lastindex]
    else:
        for number, line in enumerate(source.splitlines(), 1):
            if line.lstrip().startswith("#"):
                yield number, line.lstrip()[1:]


def allowed(file: Path, line: int, raw: str) -> bool:
    text = raw.strip().lstrip("*!").strip()
    if EXTERNAL.match(text) or (line <= 2 and LICENSE.match(text)):
        return True
    if line == 1 and raw.startswith("!/") and (file.suffix in PYTHON | {".sh"} or file.parent == Path(".githooks")):
        return True
    if file.suffix == ".css":
        return bool(CSS_DIRECTIVE.match(text))
    if file.suffix in WEB:
        return bool(WEB_DIRECTIVE.match(text) or (line == 1 and WEB_FILE_DIRECTIVE.fullmatch(text)))
    if file.suffix in PYTHON:
        return bool(PY_DIRECTIVE.match(text) or (line <= 2 and re.match(r".*?coding[:=]\s*[-\w.]+", text)))
    if file.parent == Path("supabase/migrations"):
        return raw.strip() in PUBLISHED_SQL_FACTS.get(file.name, set())
    return line == 1 and file.suffix in YAML and bool(re.fullmatch(r"factory-automation: [\da-f-]{36}", text))


def scan(files: list[Path]) -> Iterator[tuple[Path, int]]:
    web = [file.as_posix() for file in files if file.suffix in WEB]
    tokens = subprocess.check_output(
        ["node", "scripts/comment-tokens.js"], cwd=ROOT, input=json.dumps(web), encoding="utf-8"
    )
    for name, entries in json.loads(tokens).items():
        for line, raw in entries:
            if not allowed(Path(name), line, raw):
                yield Path(name), line
    for file in files:
        if file.suffix not in OTHER and file.parent != Path(".githooks"):
            continue
        source = (ROOT / file).read_text(encoding="utf-8-sig")
        for line, raw in comments(file, source):
            if not allowed(file, line, raw):
                yield file, line


def main() -> int:
    paths = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=ROOT, encoding="utf-8"
    )
    files = [Path(name) for name in paths.split("\0") if name and (ROOT / name).is_file()]
    errors = list(scan(files))
    for file, line in errors:
        print(f"{file.as_posix()}:{line} [no-useless-comments] Elimina el comentario o expresa la regla en código.")
    if errors:
        print("Para restricciones externas usa @external(origen) seguido del hecho que impone el origen.")
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
