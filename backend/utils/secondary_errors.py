import logging
from collections.abc import Iterator
from contextlib import contextmanager


@contextmanager
def report_secondary_failure(message: str, expected: type[Exception] = OSError) -> Iterator[None]:
    """Informa de un fallo auxiliar sin sustituir el resultado o la excepción de la operación principal."""
    try:
        yield
    except expected as exc:
        logging.getLogger(__name__).warning("%s (%s)", message, type(exc).__name__)
