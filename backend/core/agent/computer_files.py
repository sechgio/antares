from __future__ import annotations

import difflib
import fnmatch
import hashlib
import itertools
import json
import logging
import ntpath
import os
import re
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path

from backend.core.agent import documents, drafts, resource_grants
from backend.core.integrations.types import JsonObject

_MAX_LIST = 150
_MAX_READ_CHARS = 4_500
_RESULT_BUDGET = 5_600
_MAX_WRITE_CHARS = 2_000_000
_MAX_SEARCH_FILES = 2_000
_MAX_SEARCH_HITS = 40
_MAX_SEARCH_BYTES = 5 * 1024 * 1024
_MAX_SEARCH_CONTEXT = 5
_SEARCH_SKIP_DIRS = frozenset({"node_modules", "__pycache__"})
_MAX_EDITS = 50
_SNIPPET_CONTEXT = 3
_MAX_SNIPPET_CHARS = 1_500
_MAX_DIFF_CHARS = 2_000
_TEXT_ENCODINGS = ("utf-8", "cp1252", "latin-1")
_MAX_SEEN = 2_000
_NUMBERED = re.compile(r"\s*\d+\t")
_DELEGATED = {".pdf", ".csv", ".xlsx", ".xlsm", ".xls", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"}
_BINARY_EDIT = _DELEGATED - {".csv"}

_PATH = {"type": "string", "description": "Ruta absoluta autorizada o nombre relativo dentro del espacio de trabajo"}
TOOL_SPECS: list[JsonObject] = [
    {
        "name": "fs_list",
        "gated": False,
        "module": "computer",
        "description": (
            "Equipo · fs_list (solo lectura): lista una carpeta del espacio de trabajo de la conversación o una "
            "carpeta autorizada. file_count cuenta todos los archivos directos. Pasa next_offset como offset para "
            "seguir leyendo nombres. Sin ruta muestra el espacio de trabajo y las rutas autorizadas."
        ),
        "inputSchema": {"type": "object", "properties": {"path": _PATH, "offset": {"type": "integer", "minimum": 0}}},
    },
    {
        "name": "fs_read",
        "gated": False,
        "module": "computer",
        "description": (
            "Lee texto y Word con líneas numeradas, PDF, Excel/CSV o imágenes autorizados. "
            "Al rellenar plantillas de texto conserva el salto final indicado por final_newline y omite la numeración."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": _PATH,
                "offset": {"type": "integer", "minimum": 1, "description": "Primera línea (1 por defecto)"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 4000, "description": "Líneas a leer"},
                "verify_content": {"type": "boolean"},
            },
            "required": ["path"],
        },
    },
    {
        "name": "fs_search",
        "gated": False,
        "module": "computer",
        "description": (
            "Equipo · fs_search (solo lectura): busca texto o una expresión regular en los archivos de una carpeta "
            "autorizada o del espacio de trabajo; omite node_modules, __pycache__ y carpetas ocultas"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": _PATH,
                "pattern": {"type": "string", "description": "Texto o expresión regular (sin distinguir mayúsculas)"},
                "glob": {"type": "string",
                         "description": "Filtro de nombres (*.txt) o de rutas relativas a la carpeta (src/**/*.py)"},
                "context": {"type": "integer", "minimum": 0, "maximum": _MAX_SEARCH_CONTEXT,
                            "description": "Líneas de contexto antes y después de cada coincidencia"},
                "files_only": {"type": "boolean",
                               "description": "Devuelve solo los archivos con coincidencias y cuántas tiene cada uno"},
            },
            "required": ["pattern"],
        },
    },
    {
        "name": "fs_write",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · fs_write (efecto: requiere aprobación del usuario): crea o reemplaza un archivo de texto o "
            "Word (.docx, un párrafo por línea) en el espacio de trabajo o en una carpeta autorizada"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": _PATH,
                "content": {"type": "string", "description": "Contenido completo del archivo"},
                "overwrite": {"type": "boolean", "description": "Reemplazar un archivo existente"},
            },
            "required": ["path", "content"],
        },
    },
    {
        "name": "fs_edit",
        "gated": True,
        "module": "computer",
        "description": (
            "Equipo · fs_edit (efecto: requiere aprobación del usuario): reemplaza un fragmento exacto de un "
            "archivo de texto o Word (.docx); léelo antes con fs_read. Con edits aplica varios reemplazos en orden "
            "y de forma atómica (solo texto), conserva la codificación y devuelve un diff acotado y un fragmento "
            "numerado del resultado para verificarlo"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": _PATH,
                "old": {"type": "string", "description": "Fragmento exacto a reemplazar"},
                "new": {"type": "string", "description": "Texto nuevo"},
                "replace_all": {"type": "boolean", "description": "Reemplazar todas las apariciones"},
                "edits": {
                    "type": "array", "minItems": 1, "maxItems": _MAX_EDITS,
                    "description": "Reemplazos en orden, en lugar de old/new; si uno falla no se escribe nada",
                    "items": {
                        "type": "object",
                        "properties": {"old": {"type": "string"}, "new": {"type": "string"},
                                       "replace_all": {"type": "boolean"}},
                        "required": ["old", "new"],
                    },
                },
            },
            "required": ["path"],
        },
    },
]
WRITE_TOOLS = frozenset({"fs_write", "fs_edit"})

_seen: dict[str, tuple[int, int]] = {}
_seen_lock = threading.Lock()


def _key(path: str) -> str:
    return os.path.normcase(path)


def _normalize(value: object, root: Path) -> Path:
    if not isinstance(value, str) or not value.strip() or "\x00" in value:
        raise ValueError("Indica una ruta")
    raw = value.strip()
    if raw.startswith(("\\\\", "//")):
        raise ValueError("Las rutas de red o de dispositivo no se admiten")
    if ".." in Path(raw).parts:
        raise ValueError("La ruta no puede contener '..'")
    if not ntpath.isabs(raw) and not os.path.isabs(raw):
        return Path(os.path.normpath(root / raw))
    return Path(os.path.normpath(os.path.abspath(raw)))


def _no_links(path: Path) -> None:
    existing = path if path.exists() else next((p for p in path.parents if p.exists()), None)
    if existing is None:
        raise ValueError("La ruta no existe")
    if existing.is_symlink() or any(p.is_symlink() for p in existing.parents) or \
            _key(os.path.realpath(existing)) != _key(str(existing)):
        raise ValueError("Los enlaces simbólicos y puntos de reparse no se admiten")


def _in_workspace(path: Path, root: Path) -> bool:
    real_root = _key(os.path.realpath(root))
    target = _key(str(path))
    return target == real_root or target.startswith(real_root.rstrip("\\/") + os.sep)


def _folder_grant(path: Path, grants: dict[str, JsonObject]) -> bool:
    target = _key(str(path))
    for grant in grants.values():
        if grant.get("mode") != "folder":
            continue
        base = _key(str(grant["path"]))
        if target == base or target.startswith(base.rstrip("\\/") + os.sep):
            try:
                stat = os.stat(str(grant["path"]))
            except OSError:
                logging.getLogger(__name__).warning("No se pudo comprobar una autorización de carpeta. Se omite ese permiso.")
                continue
            if (grant.get("dev"), grant.get("ino")) == (stat.st_dev, stat.st_ino):
                return True
    return False


def resolve(value: object, grants: dict[str, JsonObject], root: Path, *, write: bool = False) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    path = _normalize(value, root)
    _no_links(path)
    if _in_workspace(path, root) or _folder_grant(path, grants):
        return path
    if path.is_file() and not path.is_dir():
        if write:
            raise ValueError(
                "Un archivo adjuntado solo autoriza lectura; adjunta su carpeta para escribir"
            )
        resource_grants.check(str(path), grants)
        return path
    if write:
        raise ValueError(
            "Ese destino no está autorizado: escribe en el espacio de trabajo (nombre relativo) o adjunta la carpeta"
        )
    raise ValueError("La ruta no está autorizada; adjunta el archivo o la carpeta en el mensaje")


def stat_path(value: object, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    root.mkdir(parents=True, exist_ok=True)
    path = resolve(value, grants, root)
    if not path.exists():
        return {"path": str(path), "exists": False}
    stat = path.stat()
    return {"path": str(path), "exists": True, "type": "folder" if path.is_dir() else "file",
            "size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "dev": stat.st_dev, "ino": stat.st_ino}


def _seen_key(path: Path, root: Path) -> str:
    return f"{_key(str(root))}|{_key(str(path))}"


def _remember(path: Path, root: Path) -> None:
    stat = path.stat()
    key = _seen_key(path, root)
    with _seen_lock:
        _seen.pop(key, None)
        _seen[key] = (stat.st_mtime_ns, stat.st_size)
        while len(_seen) > _MAX_SEEN:
            del _seen[next(iter(_seen))]


def _require_seen(path: Path, root: Path) -> None:
    stat = path.stat()
    with _seen_lock:
        revision = _seen.get(_seen_key(path, root))
    if revision is None:
        raise ValueError(f"Lee {path.name} con fs_read antes de modificarlo")
    if revision != (stat.st_mtime_ns, stat.st_size):
        raise ValueError(f"{path.name} cambió desde que lo leíste; vuelve a leerlo con fs_read")


def _entry(path: Path) -> JsonObject:
    stat = path.stat()
    return {"name": path.name, "type": "folder" if path.is_dir() else "file", "size": stat.st_size,
            "modified_ns": stat.st_mtime_ns}


def _listing_page(result: JsonObject, children: list[Path], offset: int) -> JsonObject:
    if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
        raise ValueError("El desplazamiento debe ser un entero no negativo")
    result["file_count"] = sum(p.is_file() for p in children)
    result["entries"] = [_entry(p) for p in children[offset:offset + _MAX_LIST]]
    result["truncated"] = offset + len(result["entries"]) < len(children)
    result["next_offset"] = len(children)
    fit(result)
    end = offset + len(result["entries"])
    if offset < end < len(children):
        result["next_offset"] = end
    else:
        del result["next_offset"]
    return result


def list_path(params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    root.mkdir(parents=True, exist_ok=True)
    folder = resolve(params["path"], grants, root) if params.get("path") else root
    if not folder.is_dir():
        raise ValueError("La ruta no es una carpeta")
    children = [p for p in folder.iterdir() if not p.is_symlink()]
    result: JsonObject = {}
    if params.get("path"):
        children.sort(key=lambda p: (not p.is_dir(), p.name.casefold()))
        result["path"] = str(folder)
    else:
        children.sort()
        result["workspace"] = str(root)
        result["authorized"] = [{"path": str(g["path"]), "type": "folder" if g.get("mode") == "folder" else "file"}
                                for g in grants.values()]
    return _listing_page(result, children, params.get("offset", 0))


def _decode_with_encoding(data: bytes) -> tuple[str, str]:
    if data.startswith(b"\xef\xbb\xbf"):
        return data.decode("utf-8-sig"), "utf-8-sig"
    for encoding in _TEXT_ENCODINGS:
        try:
            return data.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace"), "utf-8"


def _decode(data: bytes) -> str:
    return _decode_with_encoding(data)[0]


def _docx_text(path: Path) -> str:
    import docx

    document = docx.Document(str(path))
    lines = [paragraph.text for paragraph in document.paragraphs]
    for table in document.tables:
        for row in table.rows:
            lines.append(" | ".join(cell.text for cell in row.cells))
    return "\n".join(lines)


def _text_of(path: Path) -> str:
    if path.suffix.lower() == ".docx":
        return _docx_text(path)
    data = path.read_bytes()
    if b"\x00" in data[:4096]:
        raise ValueError("El archivo es binario; usa una herramienta específica para su formato")
    return _decode(data)


def _unique_file(root: Path, suffix: str) -> str:
    match = None
    with os.scandir(root) as entries:
        for index, entry in enumerate(entries):
            if index >= _MAX_LIST:
                raise ValueError("Carpeta extensa; indica la ruta exacta")
            if entry.name.startswith(".") or not entry.name.lower().endswith(suffix):
                continue
            if match or not entry.is_file(follow_symlinks=False):
                raise ValueError("No hay un archivo inequívoco; usa fs_list e indica la ruta exacta")
            match = entry.name
    if not match:
        raise ValueError("No hay un archivo de ese tipo en la raíz del espacio de trabajo")
    return match


def read_path(params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    value = params.get("path")
    if isinstance(value, str) and re.fullmatch(r"\*\.(?:pdf|docx|csv|txt|md|log|json)", value, re.I):
        if params.get("verify_content") is True:
            raise ValueError("Para verificar el contenido indica la ruta exacta")
        value = _unique_file(resolve(".", grants, root), value[1:].lower())
    path = resolve(value, grants, root)
    if params.get("verify_content") is True:
        digest = _content_digest(path)
        _remember(path, root)
        return {"path": str(path), "criterion": "file_content", "sha256": digest}
    return _read_path(path, params, grants, root)


def _text_format(path: Path, text: str) -> JsonObject:
    if path.suffix.lower() == ".docx":
        return {}
    ending = next((s for s in ("\r\n", "\n", "\r") if text.endswith(s)), "")
    return {"final_newline": ending}


def _read_path(path: Path, params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    if path.is_dir():
        return list_path({"path": str(path)}, grants, root)
    if not path.is_file():
        raise ValueError("El archivo no existe")
    if path.suffix.lower() in _DELEGATED:
        return documents.read_file({**params, "path": str(path)}, grants, root)
    _remember(path, root)
    text = _text_of(path)
    lines = text.splitlines()
    offset = max(1, int(params.get("offset") or 1))
    limit = max(1, min(4000, int(params.get("limit") or 400)))
    chunk: list[str] = []
    size = 0
    for number, line in enumerate(lines[offset - 1: offset - 1 + limit], offset):
        entry = f"{number}\t{line}"[:_MAX_READ_CHARS]
        if chunk and size + len(entry) + 1 > _MAX_READ_CHARS:
            break
        chunk.append(entry)
        size += len(entry) + 1
    result: JsonObject = {"path": str(path), "total_lines": len(lines), "offset": offset, "content": "\n".join(chunk)}
    result.update(_text_format(path, text))
    if offset + len(chunk) <= len(lines):
        result["next_offset"] = offset + len(chunk)
    return result


def search(params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    folder = resolve(params.get("path") or str(root), grants, root)
    if not folder.is_dir():
        raise ValueError("La búsqueda necesita una carpeta")
    pattern = str(params.get("pattern") or "")
    if not pattern:
        raise ValueError("Indica qué buscar")
    try:
        regex = re.compile(pattern, re.IGNORECASE)
    except re.error:
        regex = re.compile(re.escape(pattern), re.IGNORECASE)
    wanted = str(params.get("glob") or "*").replace("\\", "/").casefold()
    context = max(0, min(_MAX_SEARCH_CONTEXT, int(params.get("context") or 0)))
    files_only = params.get("files_only") is True
    hits: list[JsonObject] = []
    scanned = 0
    for current, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in _SEARCH_SKIP_DIRS
                   and not Path(current, d).is_symlink()]
        for name in files:
            file = Path(current, name)
            if not _glob_match(file.relative_to(folder).as_posix().casefold(), name.casefold(), wanted):
                continue
            scanned += 1
            if scanned > _MAX_SEARCH_FILES or len(hits) >= _MAX_SEARCH_HITS:
                return {"path": str(folder), "hits": hits, "truncated": True}
            if file.is_symlink() or file.stat().st_size > _MAX_SEARCH_BYTES:
                continue
            try:
                text = _text_of(file)
            except (ValueError, KeyError):
                continue
            lines = text.splitlines()
            if files_only:
                matches = sum(1 for line in lines if regex.search(line))
                if matches:
                    hits.append({"file": str(file), "matches": matches})
                continue
            for number, line in enumerate(lines, 1):
                if regex.search(line):
                    hit: JsonObject = {"file": str(file), "line": number, "text": line.strip()[:120]}
                    if context:
                        hit["before"] = [s[:120] for s in lines[max(0, number - 1 - context): number - 1]]
                        hit["after"] = [s[:120] for s in lines[number: number + context]]
                    hits.append(hit)
                    if len(hits) >= _MAX_SEARCH_HITS:
                        break
    return {"path": str(folder), "hits": hits, "truncated": False}


def _glob_match(relative: str, name: str, wanted: str) -> bool:
    if "/" not in wanted:
        return fnmatch.fnmatch(name, wanted)
    return fnmatch.fnmatch(relative, wanted) or (wanted.startswith("**/") and fnmatch.fnmatch(relative, wanted[3:]))


def _atomic_write(path: Path, write: Callable[[Path], object]) -> None:
    descriptor, temp = tempfile.mkstemp(prefix=".antares-", suffix=path.suffix or ".tmp", dir=path.parent)
    os.close(descriptor)
    try:
        write(Path(temp))
        os.replace(temp, path)
    except BaseException:
        Path(temp).unlink(missing_ok=True)
        raise


def _write_docx(target: Path, content: str) -> None:
    import docx

    document = docx.Document()
    for line in content.splitlines() or [""]:
        if line.startswith("# "):
            document.add_heading(line[2:], level=1)
        elif line.startswith("## "):
            document.add_heading(line[3:], level=2)
        else:
            document.add_paragraph(line)
    document.save(str(target))


def _content_digest(path: Path) -> str:
    if path.suffix.lower() in _BINARY_EDIT | {".docx"}:
        raise ValueError("La comprobación de contenido se admite para archivos de texto")
    _no_links(path)
    with path.open("rb") as handle:
        data = handle.read(4 * _MAX_WRITE_CHARS + 1)
    if len(data) > 4 * _MAX_WRITE_CHARS or b"\x00" in data[:4096]:
        raise ValueError("El archivo es binario o excede el límite de comprobación")
    return hashlib.sha256(data).hexdigest()


def _write_evidence(path: Path, content: str | bytes, *, include_expected: bool = False) -> JsonObject:
    if path.suffix.lower() in _BINARY_EDIT | {".docx"}:
        return {}
    expected = hashlib.sha256(content.encode("utf-8") if isinstance(content, str) else content).hexdigest()
    candidate: JsonObject = {"expected_sha256": expected} if include_expected else {}
    try:
        digest = _content_digest(path)
    except (OSError, ValueError):
        return {**candidate, "uncertain": True}
    matches = digest == expected
    return {**candidate, "criterion": "file_content", "sha256": digest, "verified": matches,
            **({} if matches else {"uncertain": True})}


def write(params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    path = resolve(params.get("path"), grants, root, write=True)
    content = params.get("content")
    if not isinstance(content, str):
        raise ValueError("Indica el contenido del archivo")
    if len(content) > _MAX_WRITE_CHARS:
        raise ValueError("El contenido excede 2 millones de caracteres")
    drafts.safe_name(path.name)
    existed = path.exists()
    if existed and (params.get("overwrite") is not True or not path.is_file()):
        raise ValueError(f"{path.name} ya existe; pide reemplazarlo con overwrite")
    if existed:
        _require_seen(path, root)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.suffix.lower() == ".docx":
        _atomic_write(path, lambda temp: _write_docx(temp, content))
    else:
        _atomic_write(path, lambda temp: temp.write_text(content, encoding="utf-8", newline=""))
    _remember(path, root)
    return {"saved_path": str(path), "replaced": existed, "size": path.stat().st_size, **_write_evidence(path, content)}


def _edit_docx(path: Path, old: str, new: str, replace_all: bool) -> int:
    import docx

    document = docx.Document(str(path))
    paragraphs = list(document.paragraphs)
    for table in document.tables:
        for row in table.rows:
            for cell in row.cells:
                paragraphs.extend(cell.paragraphs)
    count = 0
    for paragraph in paragraphs:
        text = paragraph.text
        if old not in text or (count and not replace_all):
            continue
        hits = text.count(old) if replace_all else 1
        replaced = text.replace(old, new) if replace_all else text.replace(old, new, 1)
        runs = paragraph.runs
        if runs:
            runs[0].text = replaced
            for run in runs[1:]:
                run.text = ""
        else:
            paragraph.add_run(replaced)
        count += hits
    if count:
        _atomic_write(path, lambda temp: document.save(str(temp)))
    return count


def _edit_list(params: JsonObject) -> list[tuple[str, str, bool]]:
    raw = params.get("edits")
    if raw is None:
        raw = [{"old": params.get("old"), "new": params.get("new"), "replace_all": params.get("replace_all")}]
    elif not isinstance(raw, list) or not raw or len(raw) > _MAX_EDITS:
        raise ValueError(f"edits debe tener entre 1 y {_MAX_EDITS} reemplazos")
    result: list[tuple[str, str, bool]] = []
    for item in raw:
        old, new = (item.get("old"), item.get("new")) if isinstance(item, dict) else (None, None)
        if not isinstance(old, str) or not old or not isinstance(new, str):
            raise ValueError("Indica el fragmento exacto y su reemplazo")
        result.append((old, new, isinstance(item, dict) and item.get("replace_all") is True))
    return result


def _replace(text: str, old: str, new: str, replace_all: bool) -> tuple[str, int, int]:
    if old not in text and "\r\n" in text and "\n" in old:
        old, new = (s.replace("\r\n", "\n").replace("\n", "\r\n") for s in (old, new))
    occurrences = text.count(old)
    if occurrences > 1 and not replace_all:
        raise ValueError(f"El fragmento aparece {occurrences} veces; amplíalo o usa replace_all")
    if not occurrences:
        span = None if replace_all else _loose_span(text, old)
        if span is None:
            hint = "; quita el número de línea y el tabulador que añade fs_read" if _NUMBERED.match(old) else ""
            raise ValueError(f"No se encontró el fragmento; vuelve a leer el archivo con fs_read{hint}")
        if "\r\n" in text:
            new = new.replace("\r\n", "\n").replace("\n", "\r\n")
        return text[:span[0]] + new + text[span[1]:], 1, span[0]
    start = text.index(old)
    updated = text.replace(old, new) if replace_all else text.replace(old, new, 1)
    return updated, occurrences if replace_all else 1, start


def _loose_span(text: str, old: str) -> tuple[int, int] | None:
    wanted = old.replace("\r\n", "\n").split("\n")
    whole_lines = len(wanted) > 1 and wanted[-1] == ""
    if whole_lines:
        wanted.pop()
    wanted = [line.rstrip() for line in wanted]
    if not any(wanted):
        return None
    lines = text.splitlines(keepends=True)
    starts = list(itertools.accumulate((len(line) for line in lines), initial=0))
    found = [i for i in range(len(lines) - len(wanted) + 1)
             if all(lines[i + j].rstrip() == line for j, line in enumerate(wanted))]
    if len(found) != 1:
        return None
    first, last = found[0], found[0] + len(wanted) - 1
    end = starts[last + 1] if whole_lines else starts[last] + len(lines[last].rstrip("\r\n"))
    return starts[first], end


def _snippet(text: str, start: int, new: str) -> str:
    first = text.count("\n", 0, start)
    last = first + new.count("\n")
    lines = text.splitlines()
    low, high = max(0, first - _SNIPPET_CONTEXT), min(len(lines), last + _SNIPPET_CONTEXT + 1)
    return "\n".join(f"{number}\t{line}" for number, line in enumerate(lines[low:high], low + 1))[:_MAX_SNIPPET_CHARS]


def _diff(before: str, after: str, name: str) -> str:
    changes = difflib.unified_diff(before.splitlines(), after.splitlines(),
                                   fromfile=f"a/{name}", tofile=f"b/{name}", lineterm="")
    return clip_text("\n".join(changes), _MAX_DIFF_CHARS)


def edit(params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    path = resolve(params.get("path"), grants, root, write=True)
    edits = _edit_list(params)
    if not path.is_file():
        raise ValueError("El archivo no existe")
    if path.suffix.lower() in _BINARY_EDIT:
        raise ValueError("fs_edit solo edita texto o Word (.docx); usa la herramienta específica para este formato")
    _require_seen(path, root)
    if path.suffix.lower() == ".docx":
        if len(edits) > 1:
            raise ValueError("Las ediciones múltiples solo se admiten en archivos de texto")
        count = _edit_docx(path, *edits[0])
        if not count:
            raise ValueError("No se encontró el fragmento; vuelve a leer el archivo con fs_read")
        _remember(path, root)
        return {"path": str(path), "replacements": count, "size": path.stat().st_size}
    raw = path.read_bytes()
    if b"\x00" in raw[:4096]:
        raise ValueError("El archivo es binario; usa una herramienta específica para su formato")
    text, encoding = _decode_with_encoding(raw)
    before = text
    count = start = 0
    for index, (old, new, replace_all) in enumerate(edits, 1):
        try:
            text, hits, start = _replace(text, old, new, replace_all)
        except ValueError as error:
            raise ValueError(f"Edición {index}: {error}" if len(edits) > 1 else str(error)) from None
        count += hits
    if text == before:
        _remember(path, root)
        return {"path": str(path), "replacements": count, "size": path.stat().st_size,
                "encoding": encoding, "diff": "", "snippet": _snippet(text, start, edits[-1][1]),
                **_write_evidence(path, raw, include_expected=True)}
    try:
        encoded = text.encode(encoding)
    except UnicodeEncodeError:
        raise ValueError(
            f"El archivo usa {encoding}; el texto nuevo no se puede representar en esa codificación. "
            "Reescríbelo con fs_write para convertirlo a UTF-8."
        ) from None
    _atomic_write(path, lambda temp: temp.write_bytes(encoded))
    _remember(path, root)
    return {"path": str(path), "replacements": count, "size": path.stat().st_size,
            "encoding": encoding, "diff": _diff(before, text, path.name),
            "snippet": _snippet(text, start, edits[-1][1]),
            **_write_evidence(path, encoded, include_expected=True)}


def resources(params: JsonObject, grants: dict[str, JsonObject], root: Path) -> list[JsonObject]:
    path = resolve(params.get("path"), grants, root, write=True)
    if path.is_file():
        return [resource_grants.revision(str(path))]
    return [{"path": str(path), "exists": False}]


_DIFF_MAX_CHARS = 256 * 1024
_DIFF_MAX_LINES = 80


def write_diff_preview(params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject | None:
    """Diff unificado acotado de lo que fs_write reemplazaría, para decidir la aprobación.

    Devuelve None cuando no hay diff útil: archivo nuevo, binario, demasiado
    grande o contenido idéntico. Nunca rompe la aprobación por no poder medir.
    """
    try:
        target = resolve(params.get("path"), grants, root, write=True)
        content = params.get("content")
        if not isinstance(content, str) or not target.is_file() or target.suffix.lower() == ".docx":
            return None
        if target.stat().st_size > _DIFF_MAX_CHARS or len(content) > _DIFF_MAX_CHARS:
            return None
        try:
            current = target.read_bytes().decode("utf-8-sig")
        except UnicodeDecodeError:
            return None
        if current == content:
            return {"added_lines": 0, "removed_lines": 0, "unchanged": True, "preview": "", "truncated": False}
        diff = list(difflib.unified_diff(current.splitlines(), content.splitlines(), lineterm="", n=2))
        body = diff[2:]
        added = sum(1 for line in body if line.startswith("+"))
        removed = sum(1 for line in body if line.startswith("-"))
        shown = diff[:_DIFF_MAX_LINES]
        return {
            "added_lines": added,
            "removed_lines": removed,
            "unchanged": False,
            "preview": "\n".join(shown),
            "truncated": len(diff) > _DIFF_MAX_LINES,
        }
    except (OSError, ValueError):
        logging.getLogger(__name__).warning("No se pudo preparar la vista previa de la escritura.")
        return None


def utf16_slice(text: str, start: int, end: int) -> str:
    return text.encode("utf-16-le", errors="surrogatepass")[start * 2:end * 2].decode("utf-16-le", errors="surrogatepass")


def serialized_size(value: object, *, utf16: bool = False) -> int:
    text = json.dumps(value, ensure_ascii=False, default=str, separators=(",", ":") if utf16 else None)
    if utf16:
        text = text.encode("utf-8", errors="backslashreplace").decode("utf-8")
        return len(text.encode("utf-16-le")) // 2
    return len(text)


def clip_text(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    half = limit // 2
    return f"{text[:half]}\n… [{len(text) - limit} caracteres omitidos] …\n{text[-half:]}"


def fit(result: JsonObject, limit: int = _RESULT_BUDGET, *, utf16: bool = False) -> JsonObject:
    def size(value: object) -> int:
        return serialized_size(value, utf16=utf16)

    while size(result) > limit:
        candidates = [k for k, v in result.items() if isinstance(v, (str, list)) and v]
        if not candidates:
            break
        key = max(candidates, key=lambda k: size(result[k]))
        value = result[key]
        result[key] = (utf16_slice(value, 0, len(value.encode("utf-16-le", errors="surrogatepass")) // 4)
                       if utf16 and isinstance(value, str) else value[: len(value) // 2])
        result["truncated"] = True
    return result


def run(name: str, params: JsonObject, grants: dict[str, JsonObject], root: Path) -> JsonObject:
    if name == "fs_list":
        return list_path(params, grants, root)
    if name == "fs_read":
        return read_path(params, grants, root)
    if name == "fs_search":
        return search(params, grants, root)
    if name == "fs_write":
        return write(params, grants, root)
    if name == "fs_edit":
        return edit(params, grants, root)
    raise ValueError(f"Herramienta no disponible para el agente: {name}")
