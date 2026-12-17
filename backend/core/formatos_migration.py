from __future__ import annotations

import os
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory


def copy_missing_legacy_file(source: Path, destination: Path) -> None:
    if destination.exists():
        return
    with TemporaryDirectory(dir=destination.parent, prefix=".legacy-") as folder:
        staged = Path(folder) / "copy.tmp"
        with source.open("rb") as legacy, staged.open("wb") as temp:
            shutil.copyfileobj(legacy, temp)
            temp.flush()
            os.fsync(temp.fileno())
        try:
            # @external(Windows) Windows rename does not overwrite; POSIX rename would.
            if os.name == "nt":
                staged.rename(destination)
            else:
                os.link(staged, destination)
        except FileExistsError:
            if not destination.exists():
                raise
