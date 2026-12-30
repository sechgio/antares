from __future__ import annotations

import contextlib
import difflib
import hashlib
import itertools
import json
import logging
import ntpath
import os
import re
from collections.abc import Collection
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

from backend.core.agent import computer_files, modules, skill_versions, starter_skills
from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import atomic_output_file, atomic_write_json

_MAX_BYTES = 64 * 1024
_MAX_READ_BYTES = 256 * 1024
_MAX_DESCRIPTION = 1024
_PAGE_CHARS = 4000
_MAX_CANDIDATES = 256
_NAME_RE = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?")
_NOTICE = "Las skills son instrucciones locales, no permisos. No ejecutan scripts ni habilitan herramientas; conserva las aprobaciones actuales."
logger = logging.getLogger(__name__)

TOOL_SPECS: list[JsonObject] = [
    {
        "name": "skills_list", "gated": False, "module": "agent",
        "description": "Busca skills locales por nombre o descripción. Devuelve solo metadatos; carga sus instrucciones con skills_read antes de usarlas.",
        "inputSchema": {"type": "object", "properties": {
            "query": {"type": "string", "maxLength": 200},
            "limit": {"type": "integer", "minimum": 1, "maximum": 20},
        }},
    },
    {
        "name": "skills_read", "gated": False, "module": "agent",
        "description": "Lee SKILL.md o un archivo de apoyo de una skill disponible. Sigue next_offset hasta leer las instrucciones completas. No ejecuta scripts.",
        "inputSchema": {"type": "object", "properties": {
            "skill_id": {"type": "string"},
            "file_path": {"type": "string", "description": "Ruta relativa dentro de la skill; por defecto SKILL.md"},
            "offset": {"type": "integer", "minimum": 0},
        }, "required": ["skill_id"]},
    },
    {
        "name": "skill_create", "gated": True, "module": "agent",
        "description": (
            "Skills · skill_create (efecto: requiere aprobación): guarda una skill nueva en la biblioteca local para "
            "reutilizarla en conversaciones futuras. Úsala cuando el usuario lo pida o cuando un encargo repetible "
            "termine con comprobante; sugiérelo y espera su confirmación. Para editar una skill de biblioteca "
            "lee primero SKILL.md y pasa su revision_id como expected_revision_id."
        ),
        "inputSchema": {"type": "object", "properties": {
            "name": {"type": "string", "maxLength": 64,
                     "description": "Nombre en minúsculas, números o guiones; será el nombre de la carpeta"},
            "expected_revision_id": {"type": "string", "pattern": "^[a-f0-9]{64}$"},
            "description": {"type": "string", "maxLength": _MAX_DESCRIPTION,
                            "description": "Empieza con «Usa cuando…» y delimita «No uses cuando…»."},
            "content": {"type": "string",
                        "description": "Markdown (máximo 64 KiB). Numera los pasos, explica cómo actuar si faltan datos "
                                       "o falla un paso. Termina con ## Resultado y el formato exacto de entrega, "
                                       "por ejemplo «Secciones: Resumen | Fuentes», «Tabla: Nombre | Total», «Lista» o «JSON»."},
        }, "required": ["name", "description", "content"]},
    },
]


@dataclass(frozen=True)
class _Skill:
    id: str
    name: str
    description: str
    path: Path
    content: str | None = None
    version: str | None = None
    requires_tools: tuple[str, ...] = ()
    requires_modules: tuple[str, ...] = ()
    author: str | None = None


_VERSION_RE = re.compile(r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?")
_MAX_REQUIREMENTS = 20


def _str_list(value: object, label: str) -> tuple[str, ...]:
    if value is None:
        return ()
    if not isinstance(value, list) or len(value) > _MAX_REQUIREMENTS \
            or not all(isinstance(item, str) and 1 <= len(item) <= 64 for item in value):
        raise ValueError(f"{label} debe ser una lista de hasta {_MAX_REQUIREMENTS} nombres")
    return tuple(dict.fromkeys(str(item) for item in value))


def _manifest_fields(metadata: dict) -> dict:
    version = metadata.get("version")
    if version is not None and (not isinstance(version, str) or not _VERSION_RE.fullmatch(version) or len(version) > 24):
        raise ValueError("La versión debe ser semver: 1.2.3")
    author = metadata.get("author")
    if author is not None and (not isinstance(author, str) or len(author) > 100):
        raise ValueError("El autor admite hasta 100 caracteres")
    requires_modules = _str_list(metadata.get("requires_modules"), "requires_modules")
    if requires_modules:
        known = modules.catalog()
        unknown = [name for name in requires_modules if name not in known]
        if unknown:
            raise ValueError(f"Módulos requeridos no reconocidos: {', '.join(unknown)}")
    return {
        "version": version,
        "requires_tools": _str_list(metadata.get("requires_tools"), "requires_tools"),
        "requires_modules": requires_modules,
        "author": author.strip() if isinstance(author, str) and author.strip() else None,
    }


def _provenance(path: Path, grants: dict[str, JsonObject], workspace: Path, library: Path,
                levels: tuple[Path, ...], profile_root: Path | None) -> str:
    """Origen del cuerpo de una skill: la biblioteca y el perfil son confiables; un
    adjunto, el workspace o un home externo son contenido de archivos que el modelo
    debe tratar como dato ajeno."""
    try:
        root = path.parent.parent if path.name == "SKILL.md" else path.parent
        if any(path.parent == level for level in levels):
            root = path.parent
        for grant in grants.values():
            target = Path(str(grant.get("path") or ""))
            if str(target) and (root == target or root.is_relative_to(target)):
                return "attachment"
        if root == library:
            return "library"
        for level in levels:
            if root == level:
                if profile_root is not None and level == profile_root:
                    return "profile"
                return "shared" if level.name == "_shared" else "external"
        for home in _external_homes():
            if root == home or root.is_relative_to(home):
                return "external"
        if str(workspace) and (root == workspace or root.is_relative_to(workspace)):
            return "workspace"
        return "external"
    except (OSError, ValueError):
        return "external"


def _authorized(path: Path, grants: dict[str, JsonObject], workspace: Path, library: Path,
                levels: tuple[Path, ...] = ()) -> Path:
    for root in levels:
        if path.is_relative_to(root):
            if not root.is_dir():
                raise ValueError("La carpeta de skills ya no está disponible")
            return computer_files.resolve(str(path), {}, root)
    if path.is_relative_to(library):
        return computer_files.resolve(str(path), {}, library)
    return computer_files.resolve(str(path), grants, workspace)


def _read(path: Path, grants: dict[str, JsonObject], workspace: Path, library: Path,
          levels: tuple[Path, ...] = ()) -> str:
    target = _authorized(path, grants, workspace, library, levels)
    return _read_text(target)


def _read_text(target: Path, max_bytes: int = _MAX_READ_BYTES) -> str:
    with target.open("rb") as handle:
        content = handle.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise ValueError(f"El archivo de la skill excede {max_bytes // 1024} KiB")
    try:
        return content.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ValueError("El archivo de la skill debe ser texto UTF-8") from None


def _skill_id(path: Path) -> str:
    return hashlib.sha256(os.path.normcase(str(path)).encode("utf-8")).hexdigest()[:24]


_REVIEW_DIFF_LINES = 80


def _snapshot_tree(root: Path, main_text: str | None = None) -> JsonObject:
    entries: list[JsonObject] = []
    texts: dict[str, str] = {}
    for current, dirnames, filenames in os.walk(root):
        base = Path(current)
        dirnames[:] = sorted((name for name in dirnames if not (base / name).is_symlink()), key=str.casefold)
        for filename in sorted(filenames, key=str.casefold):
            target = base / filename
            rel = target.relative_to(root).as_posix()
            digest = hashlib.sha256()
            size = -1
            kind = "other"
            text_data = bytearray()
            try:
                if target.is_symlink():
                    kind = "link"
                    digest.update(os.readlink(target).encode("utf-8", errors="surrogateescape"))
                elif target.is_file():
                    kind = "file"
                    size = 0
                    if rel == "SKILL.md" and main_text is not None:
                        chunk = main_text.encode("utf-8")
                        digest.update(chunk)
                        size = len(chunk)
                        text_data.extend(chunk)
                    else:
                        with target.open("rb") as handle:
                            while chunk := handle.read(64 * 1024):
                                digest.update(chunk)
                                size += len(chunk)
                                missing = _MAX_READ_BYTES + 1 - len(text_data)
                                if missing > 0:
                                    text_data.extend(chunk[:missing])
                    if size <= _MAX_READ_BYTES:
                        with contextlib.suppress(UnicodeDecodeError):
                            texts[rel] = bytes(text_data).decode("utf-8-sig")
            except OSError:
                kind = "unreadable"
            entries.append({"path": rel, "size": size, "kind": kind, "sha256": digest.hexdigest()})
    canonical = json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
    return {"hash": hashlib.sha256(canonical.encode("utf-8")).hexdigest(), "entries": entries, "files": texts}


def _review_file(library: Path, review_id: str) -> Path:
    return library.parent / "skill-reviews" / f"{review_id}.json"


def _read_review(library: Path, review_id: str) -> JsonObject | None:
    try:
        raw = json.loads(_review_file(library, review_id).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    return _validate_review(raw)


def _validate_review(raw: object) -> JsonObject:
    if not isinstance(raw, dict) or raw.get("version", 1) != 1 or not isinstance(raw.get("hash"), str) \
            or not isinstance(raw.get("files"), dict) or not isinstance(raw.get("entries"), list):
        raise ValueError("Registro de revisión de habilidad inválido")
    return raw


def _write_review(library: Path, review_id: str, record: JsonObject) -> None:
    target = _review_file(library, review_id)
    _read_review(library, review_id)
    atomic_write_json(target, record)


def _skill_snapshot(skill: _Skill) -> JsonObject:
    main_text = skill.content if skill.id.startswith("profile:") else None
    return _snapshot_tree(skill.path.parent, main_text)


def _review_state(skill: _Skill, library: Path) -> JsonObject:
    review_id = _skill_id(skill.path)
    snapshot = _skill_snapshot(skill)
    record = _read_review(library, review_id)
    approved = isinstance(record, dict) and record.get("hash") == snapshot["hash"]
    return {"id": review_id, "snapshot": snapshot, "record": record, "approved": approved}


def _management_levels() -> tuple[Path, ...]:
    home = Path(os.path.abspath(os.environ.get("SKILLS_HOME") or "skills"))
    shared = Path(os.path.abspath(os.environ.get("ORBS_SHARED_HOME") or home / "_shared"))
    roots: list[Path] = [shared, *_external_homes()]
    with contextlib.suppress(FileNotFoundError):
        roots.extend(child for child in sorted(home.iterdir(), key=lambda item: item.name.casefold())
                     if child.is_dir() and child != shared and child.name != "_shared")
    agents_home = Path(os.path.abspath(os.environ.get("AGENTS_HOME") or "agents"))
    roots.append(agents_home / "_shared" / "skills")
    with contextlib.suppress(FileNotFoundError):
        roots.extend(child / "skills" for child in sorted(agents_home.iterdir(), key=lambda item: item.name.casefold())
                     if child.is_dir() and child.name != "_shared")
    return tuple(dict.fromkeys(roots))


def _management_skills(library: Path, grants: dict[str, JsonObject]) -> tuple[list[_Skill], list[str], bool]:
    levels = tuple(dict.fromkeys((library, *_management_levels())))
    merged: dict[str, _Skill] = {}
    warnings: list[str] = []
    truncated = False
    scans: list[tuple[dict[str, JsonObject], tuple[Path, ...]]] = [({}, (level,)) for level in levels]
    scans.append((grants, levels))
    for permissions, roots in scans:
        catalog, scan_warnings, scan_truncated = _catalog(permissions, library, library, roots, known=merged)
        truncated |= scan_truncated
        warnings.extend(scan_warnings)
        for skill in catalog:
            merged[str(skill.path)] = skill
    return sorted(merged.values(), key=lambda skill: (skill.name, str(skill.path))), list(dict.fromkeys(warnings)), truncated


def _management_entries(catalog: list[_Skill], library: Path, grants: dict[str, JsonObject]) -> list[JsonObject]:
    shared, *external = _levels(None)
    home = Path(os.path.abspath(os.environ.get("SKILLS_HOME") or "skills"))
    agents = Path(os.path.abspath(os.environ.get("AGENTS_HOME") or "agents"))
    shared_roots = {shared, agents / "_shared" / "skills"}
    entries = []
    for skill in catalog:
        root = skill.path.parent.parent
        if root == library:
            origin = "library"
        elif root in shared_roots:
            origin = "shared"
        elif root in external:
            origin = "external"
        elif root.parent == home or (root.name == "skills" and root.parent.parent == agents):
            origin = "profile"
        else:
            origin = _provenance(skill.path, grants, library, library, (), None)
        entries.append({**_public_entry(skill, _listed_review(skill, library)), "location": str(skill.path),
                        "provenance": origin})
    return entries


def management_catalog(library: Path, grants: dict[str, JsonObject]) -> JsonObject:
    catalog, warnings, truncated = _management_skills(library, grants)
    entries = _management_entries(catalog, library, grants)
    return {"skills": entries, "library": str(library), "warnings": warnings, "truncated": truncated}


@lru_cache(maxsize=_MAX_CANDIDATES)
def _load_frontmatter(header: str) -> object:
    return yaml.safe_load(header)


def _skill(path: Path, grants: dict[str, JsonObject], workspace: Path, library: Path,
           levels: tuple[Path, ...] = ()) -> _Skill:
    text = _read(path, grants, workspace, library, levels)
    header = re.match(r"\A---\r?\n(.*?)\r?\n---(?:\r?\n|$)", text, re.S)
    if header is None or len(header[1]) > 8192:
        raise ValueError("La skill necesita frontmatter YAML con name y description de hasta 8192 caracteres")
    try:
        metadata = _load_frontmatter(header[1])
    except (yaml.YAMLError, RecursionError):
        raise ValueError("El encabezado YAML de la skill no es válido") from None
    if not isinstance(metadata, dict):
        raise ValueError("El encabezado debe contener name y description")
    name, description = metadata.get("name"), metadata.get("description")
    if not isinstance(name, str) or not _NAME_RE.fullmatch(name) \
            or "--" in name or name != path.parent.name:
        raise ValueError("El nombre debe coincidir con la carpeta y usar hasta 64 letras minúsculas, números o guiones")
    if not isinstance(description, str) or not description.strip() or len(description) > _MAX_DESCRIPTION:
        raise ValueError(f"La descripción debe contener entre 1 y {_MAX_DESCRIPTION} caracteres")
    return _Skill(_skill_id(path), name, description.strip(), path, **_manifest_fields(metadata))


def _skill_name(value: object) -> str:
    if not isinstance(value, str) or not _NAME_RE.fullmatch(value) or "--" in value:
        raise ValueError("El nombre debe usar hasta 64 letras minúsculas, números o guiones, sin guiones dobles")
    return value


def _library_full(library: Path) -> bool:
    try:
        return sum(1 for _ in itertools.islice(library.iterdir(), _MAX_CANDIDATES)) >= _MAX_CANDIDATES
    except FileNotFoundError:
        return False


def create_target(name: object, library: Path) -> Path:
    """Ruta del `SKILL.md` que se crearía, sin escribir nada.

    Rechaza solo los componentes finales enlazados: un perfil de Windows con
    junctions o `/var` en macOS en un ancestro son rutas válidas.
    """
    safe = _skill_name(name)
    root = Path(library)
    if root.is_symlink():
        raise ValueError("La biblioteca de skills no puede ser un enlace simbólico")
    root = root.resolve()
    folder = root / safe
    if folder.is_symlink():
        raise ValueError("La ruta de la skill no puede ser un enlace simbólico")
    if folder.exists():
        try:
            empty = folder.is_dir() and not any(folder.iterdir())
        except OSError:
            empty = False
        if not empty:
            raise ValueError(f"La skill ya existe: {safe}")
    if _library_full(root):
        raise ValueError(f"La biblioteca de skills alcanzó el límite de {_MAX_CANDIDATES} entradas")
    return folder / "SKILL.md"


def _publish(target: Path, data: bytes) -> None:
    with atomic_output_file(target, extension=".md", write_token=True) as output:
        output.tmp_path.write_bytes(data)


def _remove_skill_folder(folder: Path) -> None:
    try:
        folder.rmdir()
    except OSError:
        logger.warning("No se pudo retirar la carpeta tras el fallo al guardar la habilidad.")


def encode_skill(safe: str, description: object, content: object, *, header: str = "") -> bytes:
    if not isinstance(description, str) or not description.strip() or len(description) > _MAX_DESCRIPTION:
        raise ValueError(f"La descripción debe contener entre 1 y {_MAX_DESCRIPTION} caracteres")
    description = description.strip()
    if not isinstance(content, str):
        raise ValueError("Las instrucciones de la skill deben ser texto")
    if "\x00" in description or "\x00" in content:
        raise ValueError("La skill no admite caracteres nulos")
    try:
        metadata = header or yaml.safe_dump({"name": safe, "description": description},
                                  allow_unicode=True, sort_keys=False).strip()
        body = content.rstrip()
        data = f"---\n{metadata}\n---\n" + (f"{body}\n" if body else "")
        encoded = data.encode("utf-8")
    except (yaml.YAMLError, UnicodeEncodeError):
        raise ValueError("No se pudo preparar el contenido de la skill") from None
    if len(encoded) > _MAX_BYTES:
        raise ValueError(f"La skill excede {_MAX_BYTES // 1024} KiB")
    return encoded


def create(library: Path, name: object, description: object, content: object = "") -> JsonObject:
    """Crea una skill local y devuelve su entrada de catálogo.

    Único contrato para el alta desde la herramienta `skill_create` y desde
    Complementos → Habilidades: mismas validaciones, ninguna sobrescritura y
    escritura atómica.
    """
    safe = _skill_name(name)
    encoded = encode_skill(safe, description, content)
    target = create_target(safe, library)
    folder = target.parent
    try:
        folder.mkdir(parents=True, exist_ok=True)
        _publish(target, encoded)
        approve_path(target, library)
    except FileExistsError:
        _remove_skill_folder(folder)
        raise ValueError(f"La skill ya existe: {safe}") from None
    except OSError as err:
        _remove_skill_folder(folder)
        raise ValueError(f"No se pudo guardar la skill: {err}") from None
    return {"id": _skill_id(target), "name": safe, "description": str(description).strip()}


def _external_homes() -> tuple[Path, ...]:
    """Carpetas de skills de otras herramientas (Claude Code, Codex).

    Se leen solo si existen y son accesibles; una entrada ausente se ignora en
    silencio para no ensuciar el catálogo con avisos inútiles.
    """
    home = Path(os.path.expanduser("~"))
    explicit = os.environ.get("SKILLS_EXTERNAL_HOMES")
    roots = ([Path(os.path.abspath(item)) for item in explicit.split(os.pathsep) if item]
             if explicit else [home / ".agents" / "skills",
                               home / ".claude" / "skills",
                               home / ".codex" / "skills"])
    return tuple(root for root in dict.fromkeys(roots) if root.is_dir())


def _levels(agent_id: str | None) -> tuple[Path, ...]:
    home = Path(os.path.abspath(os.environ.get("SKILLS_HOME") or "skills"))
    shared = Path(os.path.abspath(os.environ.get("ORBS_SHARED_HOME") or home / "_shared"))
    external = _external_homes()
    if agent_id is None:
        return tuple(dict.fromkeys((shared, *external)))
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}", agent_id):
        raise ValueError("El identificador del agente debe ser un nombre de carpeta simple")
    return tuple(dict.fromkeys((home / agent_id, shared, *external)))


def _scan(folder: Path, grants: dict[str, JsonObject], workspace: Path, library: Path,
          levels: tuple[Path, ...]) -> tuple[list[Path], bool]:
    try:
        folder = _authorized(folder, grants, workspace, library, levels)
        if not folder.is_dir():
            return [], False
        own_file = folder / "SKILL.md"
        candidates = [own_file] if own_file.is_file() and own_file.parent != library else []
        children = list(itertools.islice(folder.iterdir(), _MAX_CANDIDATES + 1))
        candidates.extend(_child_skills(folder, children[:_MAX_CANDIDATES]))
        return candidates, len(children) > _MAX_CANDIDATES
    except (OSError, ValueError):
        return [], False


def _child_skills(folder: Path, children: list[Path]) -> list[Path]:
    mirrored = {os.path.normcase(os.path.realpath(home)) for home in _external_homes() if home != folder}
    return [child / "SKILL.md" for child in sorted(children, key=lambda item: item.name.casefold())
            if child.is_dir() and (child / "SKILL.md").is_file() and not _mirrors_external(child, mirrored)]


def _mirrors_external(child: Path, homes: set[str]) -> bool:
    # @external(Skill managers) Una misma skill puede aparecer en varios catálogos mediante enlaces simbólicos.
    real = os.path.realpath(child)
    return (os.path.normcase(real) != os.path.normcase(str(child))
            and os.path.normcase(os.path.dirname(real)) in homes)


def _candidates(grants: dict[str, JsonObject], workspace: Path, library: Path,
                levels: tuple[Path, ...] = ()) -> tuple[list[Path], list[str], bool]:
    index: dict[str, Path] = {}
    warnings: list[str] = []
    truncated = False
    external = set(_external_homes())
    for folder in levels:
        entries, cut = _scan(folder, grants, workspace, library, levels)
        truncated |= cut
        for candidate in entries:
            name = candidate.parent.name
            if name in index:
                if index[name] == candidate:
                    continue
                if folder in external and index[name].parent.parent in external:
                    continue
                warning = f"{name}: la skill del agente ({index[name]}) sustituye a la compartida ({candidate})"
                warnings.append(warning)
                logger.warning(warning)
            else:
                index[name] = candidate
    roots: list[Path] = []
    candidates = []
    for grant in grants.values():
        target = Path(str(grant.get("path") or ""))
        if grant.get("mode") == "folder":
            roots.extend([target / ".agents/skills", target / "skills", target])
        elif target.name == "SKILL.md":
            candidates.append(target)
    roots.extend([*levels, workspace / ".agents/skills", workspace / "skills", library])
    for folder in dict.fromkeys(roots):
        if folder in levels:
            candidates.extend(path for path in index.values() if path.parent.parent == folder)
        else:
            entries, cut = _scan(folder, grants, workspace, library, levels)
            candidates.extend(entries)
            truncated |= cut
    selected = (index.get(path.parent.name) if path.parent.parent in levels else path for path in candidates)
    candidates = list(dict.fromkeys(path for path in selected if path is not None))
    return candidates[:_MAX_CANDIDATES], warnings, truncated or len(candidates) > _MAX_CANDIDATES


def _catalog(grants: dict[str, JsonObject], workspace: Path, library: Path,
             levels: tuple[Path, ...] = (), *, known: Collection[str] = ()) -> tuple[list[_Skill], list[str], bool]:
    candidates, warnings, truncated = _candidates(grants, workspace, library, levels)
    found = []
    for candidate in itertools.filterfalse(lambda path: str(path) in known, candidates):
        try:
            found.append(_skill(candidate, grants, workspace, library, levels))
        except (OSError, ValueError) as error:
            logger.warning("%s: %s", candidate, error)
            if len(warnings) < 5:
                warnings.append(f"{candidate.parent.name}: {error}")
    return sorted(found, key=lambda skill: (skill.name, str(skill.path))), warnings, truncated


def _listed_review(skill: _Skill, library: Path) -> JsonObject:
    review_id = _skill_id(skill.path)
    record = _read_review(library, review_id)
    approved = record is not None and record["hash"] == _skill_snapshot(skill)["hash"]
    return {"id": review_id, "approved": approved}


def _public_entry(skill: _Skill, state: JsonObject) -> JsonObject:
    entry: JsonObject = {"id": skill.id, "name": skill.name, "description": skill.description}
    if skill.version:
        entry["version"] = skill.version
    if skill.requires_tools:
        entry["requires_tools"] = list(skill.requires_tools)
    if skill.requires_modules:
        entry["requires_modules"] = list(skill.requires_modules)
    if skill.author:
        entry["author"] = skill.author
    entry["review_id"] = state["id"]
    if state["approved"]:
        from backend.core.agent.memory import LAYERS

        entry["layer"] = LAYERS["skill"]
    entry["review_status"] = "approved" if state["approved"] else "pending"
    return entry


def library_catalog(library: Path) -> JsonObject:
    levels = tuple(dict.fromkeys((library, *_levels(None))))
    catalog, warnings, truncated = _catalog({}, library, library, levels)
    return {"skills": [_public_entry(skill, _listed_review(skill, library)) for skill in catalog],
            "library": str(library), "warnings": warnings, "truncated": truncated}


def _diff_preview(before: str, after: str) -> JsonObject:
    diff = list(difflib.unified_diff(before.splitlines(), after.splitlines(), lineterm="", n=2))
    body = diff[2:]
    shown = diff[:_REVIEW_DIFF_LINES]
    return {"preview": "\n".join(shown), "truncated": len(diff) > _REVIEW_DIFF_LINES,
            "added_lines": sum(1 for line in body if line.startswith("+")),
            "removed_lines": sum(1 for line in body if line.startswith("-"))}


def _review_diffs(record: JsonObject | None, snapshot: JsonObject) -> list[JsonObject]:
    source = record or {}
    raw_old_files = source.get("files")
    raw_old_entries = source.get("entries")
    old_files = raw_old_files if isinstance(raw_old_files, dict) else {}
    old_items = raw_old_entries if isinstance(raw_old_entries, list) else []
    old_entries = {str(item.get("path")): item for item in old_items if isinstance(item, dict)}
    raw_items = snapshot.get("entries")
    raw_files = snapshot.get("files")
    current_items = raw_items if isinstance(raw_items, list) else []
    current_files = raw_files if isinstance(raw_files, dict) else {}
    current_entries = {str(item.get("path")): item for item in current_items if isinstance(item, dict)}
    rows = []
    for rel in sorted(set(old_entries) | set(current_entries), key=str.casefold):
        if old_entries.get(rel) == current_entries.get(rel):
            continue
        before = old_files.get(rel) if isinstance(old_files.get(rel), str) else None
        after = current_files.get(rel) if isinstance(current_files.get(rel), str) else None
        status = "modified" if rel in old_entries and rel in current_entries else "added" if rel in current_entries else "removed"
        row: JsonObject = {"path": rel, "status": status}
        if before is not None or after is not None:
            row.update(_diff_preview(before or "", after or ""))
        else:
            row.update({"preview": "", "truncated": False, "added_lines": 0, "removed_lines": 0, "unreadable": True})
        rows.append(row)
    return rows


def _valid_library_id(skill_id: object) -> bool:
    return isinstance(skill_id, str) and re.fullmatch(r"[a-f0-9]{24}", skill_id) is not None


def _review_candidate(skill_id: object, grants: dict[str, JsonObject], library: Path) -> _Skill:
    if not _valid_library_id(skill_id):
        raise ValueError("Indica la skill devuelta por el catálogo")
    catalog, _, _ = _management_skills(library, grants)
    for skill in catalog:
        if skill.id == skill_id or _skill_id(skill.path) == skill_id:
            return skill
    raise ValueError("Skill desconocida; actualiza el catálogo")


def _portable_body(state: JsonObject, portable: bool) -> JsonObject:
    from backend.core.agent import memory, skill_suggestions

    snapshot = state["snapshot"]
    if not portable or not state["approved"] or len(snapshot["entries"]) != 1:
        return {}
    text = snapshot["files"].get("SKILL.md", "")
    body = re.sub(r"\A---\r?\n.*?\r?\n---(?:\r?\n|$)", "", text, count=1, flags=re.S).strip()
    if not body or len(body) > 16000 or memory._SECRET_RE.search(body) or skill_suggestions._PRIVATE.search(body):
        return {}
    return {"portable_body": body}


def _import_warnings(text: str) -> list[str]:
    warnings = []
    other = re.search(r"\b(Cursor|Claude Code|Codex|Windsurf|Copilot|VS Code|Gemini CLI|ChatGPT|Cline)\b", text, re.I)
    if other:
        warnings.append(f"Hay referencias a {other[1]}. Revisa si las instrucciones sirven en Antares.")
    if re.search(r"\b(?:permisos?|permissions?|sudo|administrador|administrator|allowed-tools|"
                 r"full access|grant access|acceso (?:total|completo)|autoriza\w*)\b", text, re.I):
        warnings.append("Puede solicitar permisos. Aprobar la habilidad no concede accesos.")
    return warnings


def review_detail(skill_id: object, grants: dict[str, JsonObject], library: Path, *, portable: bool = False) -> JsonObject:
    return _review_source(starter_skills.detail(library, skill_id, manage=True), skill_id, grants, library, portable)


def _review_source(starter: JsonObject | None, skill_id: object, grants: dict[str, JsonObject], library: Path, portable: bool) -> JsonObject:
    from backend.core.agent import memory

    if starter:
        if portable:
            del starter["body"]
        return starter
    skill = _review_candidate(skill_id, grants, library)
    state = _review_state(skill, library)
    files = state["snapshot"]["files"]
    text = files.get("SKILL.md", "")
    body = re.sub(r"\A---\r?\n.*?\r?\n---(?:\r?\n|$)", "", text, count=1, flags=re.S)
    result: JsonObject = {"skill": _public_entry(skill, state), "hash": state["snapshot"]["hash"],
                          "pending": not state["approved"], "files": _review_diffs(state["record"], state["snapshot"])}
    if portable:
        return {**result, **_portable_body(state, portable)}
    if state["approved"]:
        from backend.core.agent.skill_suggestions import approval_source

        result["skill"].update(approval_source(library, skill.id, result["hash"]))
        result["versions"] = skill_versions.history(library, state["id"], state["record"],
                                                   skill.path.parent.parent == library)
    if memory._SECRET_RE.search(text) or any(memory._SECRET_RE.search(row["preview"]) for row in result["files"]):
        raise ValueError("El archivo contiene posibles secretos. Retíralos antes de revisarlo.")
    return {**result, "body": body, "warnings": _import_warnings("\n".join(files.values())),
            "editable": skill.path.parent.parent == library and state["approved"]}


def approve_path(target: Path, library: Path) -> None:
    snapshot = _snapshot_tree(target.parent)
    skill_id = _skill_id(target)
    record = skill_versions.approved_record(library, skill_id, _read_review(library, skill_id), snapshot)
    _write_review(library, skill_id, record)


def approve(skill_id: object, expected_hash: object, grants: dict[str, JsonObject], library: Path,
            *, source: JsonObject | None = None) -> JsonObject:
    from backend.core.agent import skill_suggestions

    with skill_suggestions._lock:
        return _approve(skill_id, expected_hash, grants, library, source)


def _approve(skill_id: object, expected_hash: object, grants: dict[str, JsonObject], library: Path,
             source: JsonObject | None) -> JsonObject:
    if not isinstance(expected_hash, str) or not re.fullmatch(r"[a-f0-9]{64}", expected_hash):
        raise ValueError("El hash de revisión no es válido")
    skill = _review_candidate(skill_id, grants, library)
    state = _review_state(skill, library)
    snapshot = state["snapshot"]
    if snapshot["hash"] != expected_hash:
        raise ValueError("La skill cambió durante la revisión; vuelve a abrir el diff")
    record = skill_versions.approved_record(library, state["id"], state["record"], snapshot, source)
    _write_review(library, state["id"], record)
    return {"skill": _public_entry(skill, _review_state(skill, library)), "approved": True}


def resolve(skill_id: object, grants: dict[str, JsonObject], workspace: Path, library: Path,
            *, agent_id: str | None = None) -> JsonObject:
    if not _valid_library_id(skill_id):
        raise ValueError("Skill desconocida; elige una del catálogo")
    starter = starter_skills.detail(library, skill_id)
    if starter:
        return {"id": skill_id, "name": starter["skill"]["name"], "notice": _NOTICE, "warning": None}
    levels = _levels(agent_id)
    candidates, _, _ = _candidates(grants, workspace, library, levels)
    candidate = next((item for item in candidates if _skill_id(item) == skill_id), None)
    if candidate is None:
        listed, _, _ = _candidates({}, library, library, _levels(None))
        chosen = next((item for item in listed if _skill_id(item) == skill_id), None)
        if chosen is not None and chosen.parent.parent in levels:
            candidate = next((item for item in candidates
                              if item.parent.parent in levels and item.parent.name == chosen.parent.name), None)
    if candidate is None:
        raise ValueError("Skill desconocida; elige una del catálogo")
    try:
        skill = _skill(candidate, grants, workspace, library, levels)
    except (OSError, ValueError):
        raise ValueError("La skill ya no está disponible; vuelve a elegirla del catálogo") from None
    if not _review_state(skill, library)["approved"]:
        raise ValueError("La skill está pendiente de revisión en Complementos → Habilidades")
    warning = None
    if agent_id is not None and len(levels) > 1 and skill.path.parent.parent == levels[1]:
        warning = f"La skill {skill.name} no existe en el perfil del agente; se usa la versión compartida (_shared)."
    return {"id": skill.id, "name": skill.name, "warning": warning, "notice": _NOTICE}


def _skill_content(params: JsonObject) -> str:
    content = params.get("content")
    if not isinstance(content, str) or not content.strip():
        raise ValueError("Indica las instrucciones de la skill")
    return content


def create_from_tool(params: JsonObject, library: Path) -> JsonObject:
    content = _skill_content(params)
    if "expected_revision_id" in params:
        from backend.core.agent import skill_edits
        return {"updated": True, **skill_edits.save(library, params)}
    target = create_target(params.get("name"), library)
    skill = create(library, params.get("name"), params.get("description"), content)
    return {"created": True, "name": skill["name"], "id": skill["id"], "path": str(target),
            "library": str(target.parent.parent)}


def _validate_read_path(relative: object, offset: object) -> None:
    if not isinstance(relative, str) or not relative or len(relative) > 240 or "\x00" in relative \
            or ":" in relative or relative[0] in "\\/" or ntpath.isabs(relative) \
            or ".." in relative.replace("\\", "/").split("/"):
        raise ValueError("El archivo debe ser una ruta relativa dentro de la skill")
    if type(offset) is not int or offset < 0:
        raise ValueError("El offset debe ser un entero no negativo")


def _selected_skill_id(params: JsonObject, skill_ids: list[str] | None) -> object:
    skill_id = params.get("skill_id")
    if skill_ids is not None and skill_id not in skill_ids:
        raise ValueError("Esta skill no está habilitada para el agente")
    return skill_id


def _matching_skills(query: str, candidates: list[_Skill], skill_ids: list[str] | None) -> list[_Skill]:
    words = query.split()
    matches = []
    for candidate_skill in candidates:
        if skill_ids is not None and candidate_skill.id not in skill_ids:
            continue
        fold = str.lower if candidate_skill.id.startswith("profile:") else str.casefold
        positive = re.split(r"\b(?:no (?:la )?uses?|no usar|evita cuando|do not use)\b", candidate_skill.description,
                            maxsplit=1, flags=re.I)[0]
        if all(fold(word) in fold(f"{candidate_skill.name} {positive}") for word in words):
            matches.append(candidate_skill)
    return matches


def run(name: str, params: JsonObject, grants: dict[str, JsonObject], workspace: Path, library: Path,
        *, agent_id: str | None = None, profile_skills: list[JsonObject] | None = None,
        skill_ids: list[str] | None = None) -> JsonObject:
    if name == "skill_create":
        return create_from_tool(params, library)
    levels = _levels(agent_id)
    portable = [_Skill(item["id"], item["name"], item["description"], Path(item["location"]), item.get("content"))
                for item in profile_skills or []]
    if name == "skills_list":
        query, limit = params.get("query", ""), params.get("limit", 8)
        if not isinstance(query, str) or len(query) > 200:
            raise ValueError("La búsqueda de skills admite hasta 200 caracteres")
        if type(limit) is not int or not 1 <= limit <= 20:
            raise ValueError("El límite debe estar entre 1 y 20")
        catalog, warnings, truncated = _catalog(grants, workspace, library, levels)
        profile_root = levels[0] if agent_id is not None else None
        matches = _matching_skills(query, [*portable, *catalog], skill_ids)
        starters = starter_skills.matches(library, query, skill_ids)
        total = len(matches) + len(starters)
        return computer_files.fit({
            "skills": [{**_public_entry(skill, _review_state(skill, library)),
                        "description": (computer_files.utf16_slice(skill.description, 0, 240)
                                        if skill.id.startswith("profile:") else skill.description[:240]), "location": str(skill.path),
                        "provenance": "profile" if skill.id.startswith("profile:")
                        else _provenance(skill.path, grants, workspace, library, levels, profile_root)}
                       for skill in matches[:limit]] + starters[:max(0, limit - len(matches))],
            "total": total, "truncated": truncated or total > limit,
            "library": str(library), "warnings": warnings, "notice": _NOTICE,
        }, utf16=profile_skills is not None)
    if name == "skills_read":
        skill_id = _selected_skill_id(params, skill_ids)
        relative = params.get("file_path", "SKILL.md")
        offset = params.get("offset", 0)
        if not isinstance(skill_id, str) or not (re.fullmatch(r"[a-f0-9]{24}", skill_id) or skill_id.startswith("profile:")):
            raise ValueError("Indica el id devuelto por skills_list")
        _validate_read_path(relative, offset)
        starter = starter_skills.detail(library, skill_id)
        if starter:
            if relative != "SKILL.md":
                raise ValueError("La habilidad inicial solo contiene SKILL.md")
            text = starter["body"]
            return {"id": skill_id, "name": starter["skill"]["name"], "file_path": relative,
                    "content": text[offset:], "offset": offset, "total_chars": len(text),
                    "next_offset": None, "provenance": "starter", "notice": _NOTICE}
        if skill_id.startswith("profile:"):
            skill = next((item for item in portable if item.id == skill_id), None)
            if skill is None:
                raise ValueError("Skill no encontrada en el perfil; consulta skills_list")
            if relative == "SKILL.md" and skill.content is not None:
                text = skill.content
            else:
                root = skill.path.parent.resolve(strict=True)
                target = (skill.path.parent / relative.replace("\\", "/")).resolve(strict=True)
                if not target.is_relative_to(root):
                    raise ValueError("La ruta sale de la carpeta de la skill")
                text = _read_text(target, _MAX_BYTES)
        else:
            candidates, _, _ = _candidates(grants, workspace, library, levels)
            try:
                candidate = next((item for item in candidates if _skill_id(item) == skill_id), None)
                if candidate is None:
                    raise ValueError("Skill no encontrada")
                skill = _skill(candidate, grants, workspace, library, levels)
            except (OSError, ValueError):
                raise ValueError("La skill ya no está disponible; consulta skills_list y comprueba sus permisos") from None
            text = _read(skill.path.parent / relative.replace("\\", "/"), grants, workspace, library, levels)
        state = _review_state(skill, library)
        if not state["approved"]:
            raise ValueError("La skill está pendiente de revisión en Complementos → Habilidades")
        portable_page = skill_id.startswith("profile:")
        total = len(text.encode("utf-16-le", errors="surrogatepass")) // 2 if portable_page else len(text)

        def chunk(end: int) -> str:
            return computer_files.utf16_slice(text, offset, end) if portable_page else text[offset:end]

        end = min(total, offset + _PAGE_CHARS)
        result = {"id": skill.id, "name": skill.name, "file_path": relative, "content": chunk(end),
                  "offset": offset, "total_chars": total, "next_offset": end if end < total else None,
                  "provenance": "profile" if portable_page
                  else _provenance(skill.path, grants, workspace, library, levels, levels[0] if agent_id is not None else None),
                  **({} if portable_page else {"notice": _NOTICE})}
        if skill.path.parent.parent == library and not portable_page and relative == "SKILL.md":
            if state["snapshot"]["files"].get("SKILL.md") != text:
                raise ValueError("La habilidad cambió durante la lectura")
            result["revision_id"] = state["snapshot"]["hash"]
            result["approval_number"] = len(skill_versions.approvals(library, state["id"], state["record"]))
        while computer_files.serialized_size(result, utf16=portable_page) > 5600:
            end = offset + (end - offset) * 3 // 4
            result.update(content=chunk(end), next_offset=end if end < total else None)
        return result
    raise ValueError(f"Herramienta de skills desconocida: {name}")
