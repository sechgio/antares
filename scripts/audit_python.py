import argparse
import json
import subprocess
import sys
import tempfile
import urllib.request
from collections.abc import Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _isolated_pillow_only(report: Path) -> bool:
    dependencies = json.loads(report.read_text(encoding="utf-8"))["dependencies"]
    findings = []
    for dep in dependencies:
        if "skip_reason" in dep:
            print(dep["name"], dep["skip_reason"], file=sys.stderr)
            return False
        for vuln in dep["vulns"]:
            finding = (dep["name"], dep["version"], vuln["id"], vuln["fix_versions"])
            print(*finding, file=sys.stderr)
            findings.append(finding)
    if findings != [("pillow", "13.0.0", "CVE-2026-137940", [])]:
        return False
    with urllib.request.urlopen("https://pypi.org/pypi/pillow/json", timeout=10) as response:
        latest = json.load(response)["info"]["version"]
    if latest != "13.0.0":
        print(f"Pillow {latest} disponible. Actualiza la dependencia y retira la excepción.", file=sys.stderr)
        return False
    isolation = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-o", "addopts=", "tests/test_pillow_isolation.py"],
        cwd=ROOT,
        check=False,
    )
    if isolation.returncode:
        return False
    print("AVISO: CVE-2026-137940 sigue abierta. Excepción temporal por exclusión verificada de ImageMath.")
    return True


def _audit_status(code: int, report: Path) -> int:
    if code == 1 and report.is_file() and _isolated_pillow_only(report):
        return 0
    return code


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Audit Python dependencies from uv.lock.")
    parser.add_argument("--include-dev", action="store_true", help="Include the dev extra alongside runtime dependencies.")
    args = parser.parse_args(argv)
    extras = ["--extra", "dev"] if args.include_dev else []

    with tempfile.TemporaryDirectory(prefix="antares-audit-") as directory:
        requirements = str(Path(directory) / "requirements.txt")
        uv_cache = str(Path(directory) / "uv-cache")
        exported = subprocess.run(
            [
                "uv", "export", "--locked", "--no-dev", *extras, "--no-emit-project", "--cache-dir", uv_cache,
                "--format", "requirements-txt", "--output-file", requirements,
            ],
            cwd=ROOT,
            stdout=subprocess.DEVNULL,
            check=False,
        )
        if exported.returncode:
            return exported.returncode
        report = Path(directory) / "audit.json"
        result = subprocess.run(
            [
                sys.executable, "-m", "pip_audit", "--require-hashes", "--disable-pip",
                "--cache-dir", str(Path(directory) / "pip-audit-cache"), "-r", requirements,
                "--format", "json", "--output", str(report),
            ],
            cwd=ROOT,
            check=False,
        )
        return _audit_status(result.returncode, report)


if __name__ == "__main__":
    sys.exit(main())
