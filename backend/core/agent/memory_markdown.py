from __future__ import annotations

import hashlib
import html
import re
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import _is_symlink_or_reparse, atomic_write_text

MAIN_BYTES = 12 * 1024
NOTE_BYTES = 32 * 1024
NOTES_PER_FOLDER = 200
_FOLDERS = {"preference": "preferencias", "user_profile": "perfil", "organization": "organizaciones",
            "entity": "entidades", "workstream": "proyectos", "fact": "hechos", "journal": "diario",
            "procedure": "procedimientos", "rule": "reglas"}
_STAMP = "<!-- Antares memory v1 "


def _document(body: str) -> str:
    return _STAMP + hashlib.sha256(body.encode()).hexdigest() + " -->\n" + body


def _plain(value: object) -> str:
    return re.sub(r"([\\`*_[\]#!|])", r"\\\1", html.escape(" ".join(str(value).split()), quote=False))


def _note(view: JsonObject) -> tuple[str, str]:
    source = view["source"]
    sessions = view.get("origin_sessions") or [source.get("session_id") or "Sin sesión registrada"]
    date = datetime.fromtimestamp(view["created_at"] / 1000, UTC).isoformat(timespec="seconds")
    title = _plain(view["title"])
    fields = [f"# {title}", f"{date} · v{view['version']} · {_plain(view.get('profile_id') or 'General')}",
              "Sesión de origen · " + _plain(", ".join(sessions))]
    if source.get("edited_in"):
        fields.append("Sesión de edición · " + _plain(source["edited_in"]))
    if source.get("message_id"):
        fields.append("Mensaje · " + _plain(source["message_id"]))
    for key in ("date", "content", "when", "workstream_status", "needs", "next_step"):
        if view.get(key):
            fields.append(_plain(view[key]))
    if view.get("aliases"):
        fields.append(_plain(", ".join(view["aliases"])))
    for i, step in enumerate(view.get("steps", []), 1):
        fields.append(f"{i}. {_plain(step['purpose'])} ({_plain(step['tool'])})")
    note = _document("\n\n".join(fields) + "\n")
    if len(note.encode()) > NOTE_BYTES:
        raise ValueError("La nota supera los 32 KiB. Divide el contenido en varios recuerdos.")
    return title, note


def documents(items: list[JsonObject]) -> dict[str, str]:
    files = {}
    counts: Counter[str] = Counter()
    links = []
    for item in sorted(items, key=lambda row: row["id"]):
        topic = _FOLDERS[item.get("memory_type") or item["kind"]]
        index = counts[topic] // NOTES_PER_FOLDER
        folder = topic if not index else f"{topic}-{index + 1}"
        counts[topic] += 1
        identifier = str(item["id"])
        if not re.fullmatch("[a-f0-9]{12}", identifier):
            identifier = hashlib.sha256(identifier.encode()).hexdigest()[:12]
        path = f"{folder}/{identifier}.md"
        title, files[path] = _note(item)
        summary = ""
        if topic in ("perfil", "preferencias") or item.get("essential"):
            summary = " · " + _plain(item.get("content", "")[:180])
        links.append((bool(summary), item["created_at"], f"- [{title}]({path}){summary}\n"))
    body = "# Memoria\n\nReferencia local. El pedido actual tiene prioridad. Edita los datos desde Memoria en Antares.\n\n"
    body += "".join(f"- [{folder}]({folder}/) · {count}\n" for folder, count in sorted(
        Counter(path.split("/")[0] for path in files).items())) + "\n"
    for _, _, link in sorted(links, reverse=True):
        if len(_document(body + link).encode()) <= MAIN_BYTES:
            body += link
    files["MEMORY.md"] = _document(body)
    return files


def _original(path: Path) -> str | None:
    if any(_is_symlink_or_reparse(p) for p in (path, path.parent, path.parent.parent)):
        raise ValueError("La carpeta de memoria no admite enlaces")
    try:
        original = path.read_text("utf8")
    except FileNotFoundError:
        return None
    if original != _document(original.partition("\n")[2]):
        raise ValueError(f"Se conserva {path.name} porque fue modificado fuera de Antares o usa otra versión")
    return original


class MarkdownMemory:
    def __init__(self, base: Path) -> None:
        self.root = base / "memory"
        self.previous: dict[str, str] | None = None

    def initialize(self, views: list[JsonObject], history: Path) -> None:
        if not history.exists() and self._existing():
            raise ValueError("Falta memory.json. Se conservaron las notas Markdown para recuperar el historial.")
        with self.publish(views):
            pass

    def _existing(self) -> set[str]:
        if _is_symlink_or_reparse(self.root):
            raise ValueError("La carpeta de memoria no admite enlaces")
        existing = set()
        if self.root.exists():
            for directory in self.root.iterdir():
                if directory.name.split("-")[0] not in _FOLDERS.values() or _is_symlink_or_reparse(directory):
                    continue
                for note in directory.glob("*.md"):
                    if re.fullmatch(r"[a-f0-9]{12}\.md", note.name) and _original(note):
                        existing.add(directory.name + "/" + note.name)
        return existing

    @contextmanager
    def publish(self, views: list[JsonObject]) -> Iterator[None]:
        files = documents(views)
        old = self._existing() if self.previous is None else set(self.previous)
        undo: dict[Path, str | None] = {}
        try:
            for name in sorted(old | files.keys()):
                content = files.get(name)
                if self.previous is not None and self.previous.get(name) == content:
                    continue
                path = self.root / name
                original = _original(path)
                if content == original:
                    continue
                undo[path] = original
                if content is None:
                    path.unlink()
                else:
                    atomic_write_text(path, content)
            yield
        except Exception:
            for path, original in undo.items():
                if original is None:
                    path.unlink(missing_ok=True)
                else:
                    atomic_write_text(path, original)
            raise
        self.previous = files
