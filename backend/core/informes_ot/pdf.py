from __future__ import annotations

import gc
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import pymupdf


@contextmanager
def excel() -> Iterator[Callable[[Path, Path], None]]:
    try:
        import comtypes
        import comtypes.client
    except ImportError as exc:
        raise RuntimeError("El PDF requiere Microsoft Excel para Windows") from exc
    comtypes.CoInitialize()
    try:
        try:
            app = comtypes.client.CreateObject("Excel.Application", dynamic=True)
        except OSError as exc:
            raise RuntimeError("No se pudo iniciar Excel. Instálalo o exporta solo XLSX.") from exc
        try:
            app.DisplayAlerts = False
            app.AutomationSecurity = 3
            app.EnableEvents = False

            def convert(path: Path, output: Path) -> None:
                book = app.Workbooks.Open(str(path.resolve()), 0, True)
                try:
                    book.ExportAsFixedFormat(0, str(output.resolve()))
                finally:
                    book.Close(False)
                    del book
                with pymupdf.open(output) as pdf:
                    if len(pdf) != 3:
                        raise ValueError(f"El informe produjo {len(pdf)} páginas en lugar de 3")

            yield convert
        finally:
            gc.collect()
            app.Quit()
            app = None
            gc.collect()
    finally:
        comtypes.CoUninitialize()
