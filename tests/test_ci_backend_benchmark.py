"""Guard the acceptance rules for the opt-in CI worker comparison."""

import runpy
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "benchmark-ci-backend.py"


@pytest.mark.parametrize(
    ("other_case", "equal"),
    [
        ('<testcase classname="suite" name="case[a]" time="1.3"/>', True),
        ('<testcase classname="suite" name="case[b]"/>', False),
        ('<testcase classname="suite" name="case[a]"><skipped/></testcase>', False),
        ('<testcase classname="suite" name="case[a]"><failure/></testcase>', False),
    ],
)
def test_compares_test_identity_and_status_not_timing(tmp_path, other_case, equal):
    namespace = runpy.run_path(str(SCRIPT))
    baseline = tmp_path / "baseline.xml"
    other = tmp_path / "other.xml"
    baseline.write_text('<testsuite><testcase classname="suite" name="case[a]" time="5"/></testsuite>')
    other.write_text(f"<testsuite>{other_case}</testsuite>")
    outcomes = namespace["outcomes"]
    assert (outcomes(baseline) == outcomes(other)) is equal
    assert namespace["ORDER"] == (4, 6, 6, 4)
