import io
import json
import subprocess
from pathlib import Path

import pytest

from scripts import audit_python


@pytest.mark.parametrize("include_dev", [False, True])
@pytest.mark.parametrize("export_code,audit_code,expected", [(0, 0, 0), (0, 1, 1), (0, 2, 2), (7, 0, 7)])
def test_audit_failures_and_cleanup(monkeypatch, include_dev, export_code, audit_code, expected):
    calls = []
    requirements = None

    def fake_run(command, **kwargs):
        nonlocal requirements
        calls.append(command)
        assert kwargs["cwd"] == audit_python.ROOT
        assert kwargs["check"] is False
        if command[0] == "uv":
            assert "--locked" in command
            assert "--no-dev" in command
            if include_dev:
                extra = command.index("--extra")
                assert command[extra + 1] == "dev"
            else:
                assert "--extra" not in command
            assert "--no-emit-project" in command
            assert "--no-hashes" not in command
            requirements = Path(command[command.index("--output-file") + 1])
            requirements.write_text("pillow==12.3.0\n", encoding="utf-8")
            return subprocess.CompletedProcess(command, export_code)
        assert command[:3] == [audit_python.sys.executable, "-m", "pip_audit"]
        assert "--require-hashes" in command and "--disable-pip" in command
        assert Path(command[command.index("-r") + 1]) == requirements
        assert requirements.is_file()
        return subprocess.CompletedProcess(command, audit_code)

    monkeypatch.setattr(audit_python.subprocess, "run", fake_run)
    assert audit_python.main(["--include-dev"] if include_dev else []) == expected
    assert len(calls) == (1 if export_code else 2)
    assert requirements is not None and not requirements.parent.exists()


@pytest.mark.parametrize(
    "latest,fixes,extra,isolation,expected",
    [
        ("13.0.0", [], [], 0, True),
        ("13.0.1", [], [], 0, False),
        ("13.0.0", ["13.1.0"], [], 0, False),
        ("13.0.0", [], [{"id": "another", "fix_versions": []}], 0, False),
        ("13.0.0", [], [], 1, False),
    ],
)
def test_pillow_exception_expires_and_requires_isolation(tmp_path, monkeypatch, latest, fixes, extra, isolation, expected):
    report = tmp_path / "audit.json"
    vulns = [{"id": "CVE-2026-137940", "fix_versions": fixes}, *extra]
    dep = {"name": "pillow", "version": "13.0.0", "vulns": vulns}
    report.write_text(json.dumps({"dependencies": [dep]}), encoding="utf-8")

    def pypi(url, timeout):
        assert url == "https://pypi.org/pypi/pillow/json"
        return io.StringIO(json.dumps({"info": {"version": latest}}))

    def verify(command, **kwargs):
        assert command[-1] == "tests/test_pillow_isolation.py"
        return subprocess.CompletedProcess(command, isolation)

    monkeypatch.setattr(audit_python.urllib.request, "urlopen", pypi)
    monkeypatch.setattr(audit_python.subprocess, "run", verify)
    assert audit_python._isolated_pillow_only(report) is expected
