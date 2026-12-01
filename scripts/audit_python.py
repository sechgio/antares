import argparse
import subprocess
import sys
import tempfile
from collections.abc import Sequence
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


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
        return subprocess.run(
            [
                sys.executable, "-m", "pip_audit", "--require-hashes", "--disable-pip",
                "--cache-dir", str(Path(directory) / "pip-audit-cache"), "-r", requirements,
            ],
            cwd=ROOT,
            check=False,
        ).returncode


if __name__ == "__main__":
    sys.exit(main())
