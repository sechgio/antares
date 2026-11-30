import json
import subprocess
import sys
from pathlib import Path

import pytest

CONFIG = Path(__file__).resolve().parents[1] / "pyproject.toml"


@pytest.mark.parametrize(
    ("source", "expected_codes"),
    [
        ("from datetime import timezone\n\nUTC_ZONE = timezone.utc\n", ["UP017"]),
        ("from datetime import UTC\n\nUTC_ZONE = UTC\n", []),
    ],
)
def test_ruff_uses_python_311(source: str, expected_codes: list[str]) -> None:
    result = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--config", str(CONFIG), "--output-format", "json", "-"],
        input=source,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == int(bool(expected_codes)), (result.stdout, result.stderr)
    assert [diagnostic["code"] for diagnostic in json.loads(result.stdout)] == expected_codes


def test_mypy_requires_typed_defs_only_for_agent_and_integrations(tmp_path: Path) -> None:
    agent = tmp_path / "backend/core/agent"
    integrations = tmp_path / "backend/core/integrations"
    for package in (agent, integrations):
        package.mkdir(parents=True)
    for package in (agent, integrations, agent.parent, agent.parent.parent):
        (package / "__init__.py").touch()

    untyped = "def untyped(value):\n    return value\n"
    (agent / "probe.py").write_text(untyped, encoding="utf-8")
    (integrations / "probe.py").write_text("def incomplete(value) -> None:\n    pass\n", encoding="utf-8")
    (integrations / "typed.py").write_text("def typed(value: int) -> int:\n    return value\n", encoding="utf-8")
    (agent.parent / "other.py").write_text(untyped, encoding="utf-8")

    result = subprocess.run(
        [
            sys.executable, "-m", "mypy", "--config-file", str(CONFIG), "--output", "json",
            "--no-warn-unused-configs", "backend",
        ],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 1, (result.stdout, result.stderr)
    diagnostics = [json.loads(line) for line in result.stdout.splitlines()]
    assert sorted((Path(item["file"]).as_posix(), item["code"]) for item in diagnostics) == [
        ("backend/core/agent/probe.py", "no-untyped-def"),
        ("backend/core/integrations/probe.py", "no-untyped-def"),
    ]
