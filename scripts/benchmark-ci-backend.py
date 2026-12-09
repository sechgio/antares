#!/usr/bin/env python3
"""Compare pytest worker counts in one already-provisioned CI runner."""

import json
import os
import subprocess
import time
from collections import Counter
from pathlib import Path
from statistics import median
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
REPORTS = ROOT / "backend" / ".pytest_cache"
OUTCOMES = ("failure", "error", "skipped")
ORDER = (4, 6, 6, 4)


def outcomes(path: Path) -> Counter[tuple[str, str, str]]:
    return Counter(
        (
            case.attrib.get("classname", ""),
            case.attrib["name"],
            next((tag for tag in OUTCOMES if case.find(tag) is not None), "passed"),
        )
        for case in ElementTree.parse(path).iter("testcase")
    )


def main() -> int:
    REPORTS.mkdir(parents=True, exist_ok=True)
    runs = []
    baseline = None
    for index, workers in enumerate(ORDER, start=1):
        name = f"ci-workers-{index}-{workers}.xml"
        report = REPORTS / name
        report.unlink(missing_ok=True)
        opts = f"-m 'not slow or ci_stress' --dist=worksteal -n {workers} --junitxml=.pytest_cache/{name}"
        start = time.monotonic()
        result = subprocess.run(
            ["node", "scripts/with-budget.js", "300", "--", "node", "scripts/run-test-suites.js", "backend"],
            cwd=ROOT,
            env={**os.environ, "PYTEST_ADDOPTS": opts},
            check=False,
        )
        elapsed = round(time.monotonic() - start, 3)
        cases = outcomes(report) if report.is_file() else Counter()
        if index == 1:
            baseline = cases
        runs.append(
            {
                "workers": workers,
                "seconds": elapsed,
                "exit": result.returncode,
                "cases": cases.total(),
                "same_results": bool(cases) and cases == baseline,
            }
        )
    comparable = all(run["exit"] == 0 and run["same_results"] for run in runs)
    medians = {str(n): median(run["seconds"] for run in runs if run["workers"] == n) for n in (4, 6)}
    summary = {"runs": runs, "comparable": comparable, "median_seconds": medians if comparable else None}
    (REPORTS / "ci-workers-summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf8")
    print(json.dumps(summary))
    return 0 if comparable else 1


if __name__ == "__main__":
    raise SystemExit(main())
