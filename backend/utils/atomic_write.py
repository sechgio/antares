from __future__ import annotations

import contextlib
import json
import os
import stat
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from typing import Any, NamedTuple, TypedDict

from backend.utils.secondary_errors import report_secondary_failure
from backend.utils.validators import sanitizar_nombre

_PDF_PUBLISH_LOCK = Lock()


class AtomicOutputTarget(NamedTuple):
    tmp_path: Path
    destination: Path


class PdfOutputAuthorization(TypedDict):
    destination: str
    ancestor: str
    directory: list[str]
    existing: list[str] | None


def _ipc_file_identity(info: os.stat_result) -> list[str]:
    dev, ino = info.st_dev, info.st_ino
    if os.name == "nt":
        # @external(libuv) En Windows, Node usa 32 bits para el número de serie del volumen y 64 para el identificador de archivo.
        dev &= (1 << 32) - 1
        ino &= (1 << 64) - 1
    return [str(dev), str(ino)]


def _assert_pdf_authorization(destination: Path, authorization: PdfOutputAuthorization) -> None:
    absolute = Path(os.path.abspath(destination))
    ancestor = Path(authorization["ancestor"])
    if str(absolute) != authorization["destination"] or ancestor not in absolute.parents:
        raise ValueError("El destino del PDF no coincide con la autorización")
    for directory in absolute.parents:
        _assert_not_symlink_or_reparse(directory)
    if _ipc_file_identity(ancestor.lstat()) != authorization["directory"]:
        raise ValueError("El directorio del PDF cambió después de autorizarlo")
    try:
        info = absolute.lstat()
    except FileNotFoundError:
        existing = None
    else:
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("La salida del PDF debe ser un archivo regular")
        existing = [*_ipc_file_identity(info), str(info.st_size), str(info.st_mtime_ns)]
    if existing != authorization["existing"]:
        raise ValueError("El archivo PDF cambió después de autorizarlo")


def _is_symlink_or_reparse(path: Path) -> bool:
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return False
    if stat.S_ISLNK(info.st_mode):
        return True
    reparse_attr = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    return bool(reparse_attr and getattr(info, "st_file_attributes", 0) & reparse_attr)


def _assert_not_symlink_or_reparse(path: Path) -> None:
    if _is_symlink_or_reparse(path):
        raise ValueError("symlink/reparse no permitido en ruta de salida")


def _assert_output_location_safe(destination: Path) -> None:
    _assert_not_symlink_or_reparse(destination)
    _assert_not_symlink_or_reparse(destination.parent)


def _open_exclusive_tmp(path: Path) -> int:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    return os.open(path, flags, 0o600)


@contextmanager
def atomic_output_file(
    resolved_path: str | Path,
    *,
    extension: str | None,
    overwrite: bool = False,
    write_token: object = None,
    exists_message: str = "El archivo ya existe: {path}",
    authorization: PdfOutputAuthorization | None = None,
    contents: bytes | None = None,
) -> Iterator[AtomicOutputTarget]:
    resolved = Path(resolved_path)
    if write_token:
        destination = resolved
        if extension and not destination.name.lower().endswith(extension.lower()):
            destination = destination.with_name(destination.name + extension)
    else:
        safe = sanitizar_nombre(resolved.name) or resolved.name
        if extension and not safe.lower().endswith(extension.lower()):
            safe += extension
        destination = resolved.parent / safe
    _assert_output_location_safe(destination)
    if authorization is not None:
        _assert_pdf_authorization(destination, authorization)
        overwrite = overwrite and authorization["existing"] is not None
    destination.parent.mkdir(parents=True, exist_ok=True)
    _assert_output_location_safe(destination)
    if authorization is not None:
        _assert_pdf_authorization(destination, authorization)
    if destination.exists() and not overwrite:
        raise FileExistsError(exists_message.format(path=destination))
    tmp = destination.with_name(f"{destination.name}.{uuid.uuid4().hex}.tmp")
    _assert_output_location_safe(destination)
    parent_info = destination.parent.lstat() if authorization is not None else None
    tmp_fd = _open_exclusive_tmp(tmp)
    tmp_info = None
    try:
        if authorization is not None:
            tmp_info = os.fstat(tmp_fd)
        if contents is not None:
            with os.fdopen(tmp_fd, "wb", closefd=False) as handle:
                handle.write(contents)
        yield AtomicOutputTarget(tmp_path=tmp, destination=destination)
        _assert_output_location_safe(destination)
        _assert_not_symlink_or_reparse(tmp)
        os.fsync(tmp_fd)
        os.close(tmp_fd)
        tmp_fd = -1
        with _PDF_PUBLISH_LOCK if authorization is not None else contextlib.nullcontext():
            _assert_output_location_safe(destination)
            _assert_not_symlink_or_reparse(tmp)
            if authorization is not None:
                _assert_pdf_authorization(destination, authorization)
                if parent_info is None or not os.path.samestat(parent_info, destination.parent.lstat()):
                    raise ValueError("El directorio del PDF cambió después de autorizarlo")
                if tmp_info is None or not os.path.samestat(tmp_info, tmp.lstat()):
                    raise ValueError("El archivo temporal del PDF cambió")
            if overwrite:
                os.replace(tmp, destination)
            elif destination.exists():
                raise FileExistsError(exists_message.format(path=destination))
            else:
                try:
                    os.link(tmp, destination)
                except (OSError, NotImplementedError):
                    if destination.exists():
                        raise FileExistsError(exists_message.format(path=destination)) from None
                    if authorization is not None and os.name != "nt":
                        raise
                    os.rename(tmp, destination)
                else:
                    with report_secondary_failure("No se pudo retirar el archivo temporal tras guardar."):
                        os.unlink(tmp)
    except BaseException:
        if tmp_fd >= 0:
            with report_secondary_failure("No se pudo cerrar el archivo de la escritura interrumpida."):
                os.close(tmp_fd)
        with report_secondary_failure("No se pudo limpiar la escritura interrumpida."):
            if tmp_info is None or os.path.samestat(tmp_info, tmp.lstat()):
                tmp.unlink(missing_ok=True)
        raise


def _temporary_text_path(destination: Path) -> Path:
    suffix = f"{uuid.uuid4().hex}.tmp"
    named = destination.with_name(f"{destination.name}.{suffix}")
    # @external(Win32) MAX_PATH incluye el terminador y cuenta unidades UTF-16.
    if os.name == "nt" and len(str(named.absolute()).encode("utf-16-le", "surrogatepass")) >= 260 * 2:
        return destination.with_name(suffix)
    return named


def atomic_write_text(path: str | Path, content: str) -> None:
    destination = Path(path)
    _assert_output_location_safe(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    _assert_output_location_safe(destination)
    tmp_path = _temporary_text_path(destination)
    fd = _open_exclusive_tmp(tmp_path)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            fd = -1
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        _assert_output_location_safe(destination)
        _assert_not_symlink_or_reparse(tmp_path)
        os.replace(tmp_path, destination)
    finally:
        if fd >= 0:
            with report_secondary_failure("No se pudo cerrar el descriptor de escritura."):
                os.close(fd)
        tmp_path.unlink(missing_ok=True)


def atomic_write_json(path: str | Path, payload: Any, *, indent: int | None = 2) -> None:
    atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=indent))
