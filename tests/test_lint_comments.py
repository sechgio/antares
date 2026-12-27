from pathlib import Path

import pytest

from scripts.lint_comments import ROOT, allowed, comments


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("view.tsx", " TODO: document this"),
        ("view.js", "* Returns the user's name. "),
        ("view.js", "@external() An internal workaround"),
        ("view.js", "@external(React)"),
        ("view.js", "noqa"),
        ("view.py", "type this better"),
        ("view.py", "allowlisted for now"),
        ("view.css", ""),
        ("view.css", "global styles"),
        ("view.js", "global state is bad"),
        ("view.py", "Copyright 2026"),
    ],
)
def test_rejects_prose_and_incomplete_exceptions(name: str, text: str) -> None:
    assert not allowed(Path(name), 8, text)


@pytest.mark.parametrize(
    ("name", "text"),
    [
        ("view.tsx", " @external(React 19) Refs detach before removal."),
        ("view.py", " @external(openpyxl) Formatted cells count towards max_row."),
        ("view.js", "* @license MIT"),
        ("view.css", "! Copyright 2026"),
        ("view.py", " SPDX-License-Identifier: MIT"),
        ("view.ts", "/ <reference types=\"vite/client\" />"),
        ("view.ts", "@ts-expect-error invalid test input"),
        ("view.tsx", "@refresh reset"),
        ("view.test.ts", "@vitest-environment node"),
        ("view.js", "oxlint-disable-next-line no-console"),
        ("view.js", "eslint-disable no-alert"),
        ("view.css", "stylelint-disable-next-line color-no-hex"),
        ("view.py", "noqa: F401"),
        ("view.py", "allowlist: dict[str, Any]"),
        ("view.py", "type: ignore[arg-type]"),
        ("view.py", "!/usr/bin/env python"),
    ],
)
def test_allows_external_facts_headers_and_directives(name: str, text: str) -> None:
    assert allowed(Path(name), 1, text)


@pytest.mark.parametrize("text", ["@refresh reset todo", "@vitest-environment node workaround", "@refresh note"])
def test_file_directives_do_not_allow_trailing_comments(text: str) -> None:
    assert not allowed(Path("view.test.ts"), 1, text)


def test_tokenizes_python_instead_of_matching_hashes_in_data() -> None:
    source = 'text = """# value\n# data"""\ncolor = "#fff"  # note\n'
    assert list(comments(Path("view.py"), source)) == [(3, " note")]


def test_sql_literals_and_template_comments() -> None:
    sql = "select '-- not a comment', 'it''s /* data */'; -- note\n/* block */"
    assert list(comments(Path("seed.sql"), sql)) == [(1, " note"), (2, " block ")]
    html = "<!-- note -->\n{# hidden #}"
    assert list(comments(Path("view.html"), html)) == [(1, " note "), (2, " hidden ")]


def test_historical_sql_exceptions_do_not_cover_new_comments() -> None:
    file = Path("supabase/migrations/20260828000000_canvas_lww_atomic.sql")
    facts = list(comments(file, (ROOT / file).read_text(encoding="utf-8")))
    assert facts and all(allowed(file, line, text) for line, text in facts)
    assert not allowed(file, facts[0][0], "replacement note")
    assert not allowed(file, 24, "extra note")


def test_yaml_comments_do_not_match_quoted_values_or_pinned_action_versions() -> None:
    source = f"uses: owner/action@{'a' * 40} # v1.2.3\ncolor: '#fff' # note\n# extra\n"
    assert list(comments(Path("ci.yml"), source)) == [(2, " note"), (3, " extra")]


def test_workflow_shell_comments_are_distinct_from_multiline_data() -> None:
    source = "description: |\n  # Title\nrun: |\n  # note\n  echo '# data'\n"
    assert list(comments(Path("ci.yml"), source)) == [(4, " note")]
