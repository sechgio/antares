from __future__ import annotations

import base64
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf

from backend import ipc_protocol
from backend.core.exceptions import AntaresBaseException
from backend.core.informes_ot.excel import worker as _worker
from backend.core.informes_ot.pdf_cache import PdfCache
from backend.core.informes_ot.photos import restore_originals


def pdf_base64(pdf: Path, pages: list[str]) -> str:
    encoded_size = 4 * ((pdf.stat().st_size + 2) // 3)
    if encoded_size + sum(map(len, pages)) + 1024 > ipc_protocol._MAX_PAYLOAD_SIZE:
        raise ValueError("El informe supera el tamaño de la vista previa. Puedes exportarlo con las fotos originales.")
    return base64.b64encode(pdf.read_bytes()).decode("ascii")


def page_images(pdf: Path, *, full: bool = True, live: bool = False) -> list[str]:
    images = []
    with pymupdf.open(pdf) as doc:
        for index in range(0 if full else 2, 3):
            pixmap = doc[index].get_pixmap(dpi=120)
            data = pixmap.tobytes("jpeg", jpg_quality=90) if live else pixmap.tobytes("png")
            mime = "jpeg" if live else "png"
            images.append(f"data:image/{mime};base64," + base64.b64encode(data).decode("ascii"))
    return images


_cache = PdfCache()


def close_excel() -> None:
    _worker.shutdown()


def _convert(path: Path, output: Path) -> None:
    with TemporaryDirectory(dir=output.parent) as temp:
        rendered = Path(temp) / "informe.pdf"
        _worker.submit((path, rendered))
        with pymupdf.open(rendered) as pdf:
            if len(pdf) != 3:
                raise ValueError(f"El informe produjo {len(pdf)} páginas en lugar de 3")
            if restore_originals(path, pdf[2]):
                rendered = Path(temp) / "originals.pdf"
                # @external(PyMuPDF) replace_image deja copias sin usar en los recursos de la página.
                pdf.save(rendered, clean=True, garbage=4, deflate=True)
        rendered.replace(output)


@contextmanager
def excel() -> Iterator[Callable[[Path, Path], None]]:
    started = False
    startup_error: str | None = None

    def convert(path: Path, output: Path) -> None:
        nonlocal started, startup_error
        if startup_error is not None:
            raise AntaresBaseException(startup_error, category="RENDERING_ERROR")
        if not started:
            try:
                _worker.submit()
            except AntaresBaseException as exc:
                startup_error = str(exc)
                raise
            started = True
        _convert(path, output)

    def render(path: Path, output: Path) -> None:
        _cache.render(path, output, convert)

    yield render
