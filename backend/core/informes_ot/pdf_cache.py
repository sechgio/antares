from __future__ import annotations

import hashlib
import re
from collections import OrderedDict
from collections.abc import Callable
from pathlib import Path
from threading import Lock
from zipfile import ZipFile


def _key(path: Path) -> bytes | None:
    digest = hashlib.sha256(path.name.encode())
    with ZipFile(path) as archive:
        for part in archive.infolist():
            # @external(openpyxl) Guardar el libro actualiza la fecha de modificación aunque los datos no cambien.
            if part.filename == "docProps/core.xml":
                continue
            digest.update(hashlib.sha256(part.filename.encode()).digest())
            if part.filename.startswith("xl/worksheets/sheet"):
                data = archive.read(part)
                # @external(Excel) &D, &T y &Z dependen de la fecha, la hora y la ruta al imprimir.
                if re.search(rb"&amp;[DTZ]", data):
                    return None
                digest.update(hashlib.sha256(data).digest())
            else:
                with archive.open(part) as stream:
                    content = hashlib.sha256()
                    while chunk := stream.read(1024**2):
                        content.update(chunk)
                    digest.update(content.digest())
    return digest.digest()


class PdfCache:
    def __init__(self, limit: int = 64 * 1024**2):
        self._limit = limit
        self._size = 0
        self._entries: OrderedDict[bytes, bytes] = OrderedDict()
        self._lock = Lock()

    def render(self, path: Path, output: Path, convert: Callable[[Path, Path], None]) -> None:
        key = _key(path)
        with self._lock:
            if key is not None and key in self._entries:
                output.write_bytes(self._entries[key])
                self._entries.move_to_end(key)
                return
            convert(path, output)
            if key is None or output.stat().st_size > self._limit:
                return
            data = output.read_bytes()
            while self._size + len(data) > self._limit:
                _, removed = self._entries.popitem(last=False)
                self._size -= len(removed)
            self._entries[key] = data
            self._size += len(data)
