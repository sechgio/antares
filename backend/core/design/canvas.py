from __future__ import annotations

import base64
import binascii
import hashlib
import json
import logging
import re
import shutil
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from backend.core.design.canvas_document import (
    BOARD_GAP_X as BOARD_GAP_X,
)
from backend.core.design.canvas_document import (
    BOARD_NAME as BOARD_NAME,
)
from backend.core.design.canvas_document import (
    CANVAS_VERSION as CANVAS_VERSION,
)
from backend.core.design.canvas_document import (
    HOST_SELECTOR as HOST_SELECTOR,
)
from backend.core.design.canvas_document import (
    LAYER_ID as LAYER_ID,
)
from backend.core.design.canvas_document import (
    MAX_BOARD_HTML as MAX_BOARD_HTML,
)
from backend.core.design.canvas_document import (
    MAX_BOARDS as MAX_BOARDS,
)
from backend.core.design.canvas_document import (
    MAX_CANVAS_BYTES as MAX_CANVAS_BYTES,
)
from backend.core.design.canvas_document import (
    MAX_NOTE_CHARS as MAX_NOTE_CHARS,
)
from backend.core.design.canvas_document import (
    MAX_NOTES as MAX_NOTES,
)
from backend.core.design.canvas_document import (
    MAX_TITLE_CHARS as MAX_TITLE_CHARS,
)
from backend.core.design.canvas_document import (
    NOTE_FILLS as NOTE_FILLS,
)
from backend.core.design.canvas_document import (
    NOTE_ID as NOTE_ID,
)
from backend.core.design.canvas_document import (
    SESSION_ID as SESSION_ID,
)
from backend.core.design.canvas_document import (
    _int,
)
from backend.core.design.canvas_document import (
    frame_document as frame_document,
)
from backend.core.design.canvas_document import (
    normalize_canvas as normalize_canvas,
)
from backend.core.design.canvas_document import (
    strip_scripts as strip_scripts,
)
from backend.core.design.models import utc_now_iso
from backend.core.design.types import JsonObject
from backend.utils.atomic_write import atomic_output_file, atomic_write_json
from backend.utils.paths import user_data_path
from backend.utils.validators import sanitizar_nombre

logger = logging.getLogger(__name__)

MAX_HISTORY = 30
TRASH_DAYS = 30
MANUAL_SNAPSHOT_SECONDS = 300
MANUAL_REASON = "Edición a mano"
MAX_VIEW_PATH = 400
MAX_VIEW_LABEL = 200
MAX_COVER_HTML = 200_000
MIN_ASSET_BYTES = 1024
MAX_ASSETS_PER_CALL = 50
MAX_ASSET_BYTES = 16 * 1024 * 1024
_EXT_FOR_MIME = {"png": "png", "jpeg": "jpg", "gif": "gif", "webp": "webp", "avif": "avif", "svg+xml": "svg"}
_MIME_FOR_EXT = {ext: mime for mime, ext in _EXT_FOR_MIME.items()}
_DATA_IMAGE = re.compile(r"data:image/(png|jpeg|gif|webp|avif|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})")
_ASSET_REF = re.compile(r"\bimg/([0-9a-f]{64})\.(png|jpg|gif|webp|avif|svg)\b")
_ASSET_NAME = re.compile(r"[0-9a-f]{64}\.(?:png|jpg|gif|webp|avif|svg)")
def _cover(raw: JsonObject, inline: Callable[[str], str]) -> JsonObject | None:
    boards = raw.get("boards")
    order = raw.get("order")
    if not isinstance(boards, dict) or not isinstance(order, list) or not order:
        return None
    first = boards.get(order[0])
    if not isinstance(first, dict) or not isinstance(first.get("html"), str) or len(first["html"]) > MAX_COVER_HTML:
        return None
    html = inline(first["html"])
    if len(html) > MAX_COVER_HTML:
        return None
    return {
        "html": strip_scripts(html),
        "w": _int(first.get("w"), 640, 40, 8_000),
        "h": _int(first.get("h"), 400, 40, 8_000),
    }


def _session_of(raw: JsonObject) -> str | None:
    session_id = raw.get("agentSessionId")
    return session_id if isinstance(session_id, str) and SESSION_ID.match(session_id) else None


class DesignCanvasStore:
    def __init__(self, root: Path | None = None) -> None:
        self._root = root or user_data_path("design/canvases")
        self._lock = threading.RLock()
        self._update_revisions: dict[str, int] = {}
        self._manual_snapshot_at: dict[str, float] = {}
        self._views: dict[str, JsonObject] = {}
        self._prune_due = False
        self._sessions: dict[str, str] | None = None

    # Images live once per content under assets/, and board html refers to them as
    # img/<sha256>.<ext>. The editor gets them back as data: URIs (inline); the agent,
    # the history and the file on disk keep the short reference.

    def _assets(self) -> Path:
        return self._root / "assets"

    def _store_asset(self, match: re.Match[str]) -> str:
        mime, data = match.group(1), match.group(2)
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            return match.group(0)
        if not MIN_ASSET_BYTES <= len(raw) <= MAX_ASSET_BYTES or base64.b64encode(raw).decode("ascii") != data:
            return match.group(0)
        ext = _EXT_FOR_MIME[mime]
        name = f"{hashlib.sha256(raw).hexdigest()}.{ext}"
        path = self._assets() / name
        if not path.is_file():
            with atomic_output_file(path, extension=None, overwrite=True, write_token=True, contents=raw):
                pass
        return f"img/{name}"

    def _extract(self, raw: Any) -> Any:
        if not isinstance(raw, dict) or not isinstance(raw.get("boards"), dict):
            return raw
        boards = {
            name: {**board, "html": _DATA_IMAGE.sub(self._store_asset, board["html"])}
            if isinstance(board, dict) and isinstance(board.get("html"), str)
            else board
            for name, board in raw["boards"].items()
        }
        return {**raw, "boards": boards}

    def _for_disk(self, raw: Any) -> Any:
        prepared = self._extract(raw)
        for name, board in (prepared.get("boards") or {}).items() if isinstance(prepared, dict) else ():
            if isinstance(board, dict) and isinstance(board.get("html"), str) and len(board["html"]) > MAX_BOARD_HTML:
                raise ValueError(
                    f"El artboard {name} supera {MAX_BOARD_HTML // 1_000_000} MB de HTML; divídelo en varios artboards"
                )
        return prepared

    def _inline_html(self, html: str) -> str:
        def load(match: re.Match[str]) -> str:
            try:
                data = (self._assets() / f"{match.group(1)}.{match.group(2)}").read_bytes()
            except OSError:
                return match.group(0)
            return f"data:image/{_MIME_FOR_EXT[match.group(2)]};base64,{base64.b64encode(data).decode('ascii')}"

        return _ASSET_REF.sub(load, html)

    def asset(self, name: str) -> bytes | None:
        if not _ASSET_NAME.fullmatch(name):
            return None
        try:
            return (self._assets() / name).read_bytes()
        except OSError:
            return None

    def inline(self, canvas: JsonObject) -> JsonObject:
        boards = {name: {**board, "html": self._inline_html(board["html"])} for name, board in canvas["boards"].items()}
        return {**canvas, "boards": boards}

    def _prune_assets(self) -> None:
        folder = self._assets()
        if not folder.is_dir():
            return
        used: set[str] = set()
        for path in [
            *self._root.glob("*.json"),
            *self._root.glob(".trash/*.json"),
            *self._root.glob(".history/*/*.json"),
        ]:
            try:
                used.update(f"{m.group(1)}.{m.group(2)}" for m in _ASSET_REF.finditer(path.read_text(encoding="utf-8")))
            except (OSError, UnicodeDecodeError):
                logger.warning("[designCanvas] skipped asset cleanup, unreadable: %s", path.name)
                return
        for asset in folder.iterdir():
            if asset.is_file() and asset.name not in used:
                asset.unlink(missing_ok=True)

    def _path_for(self, canvas_id: str) -> Path:
        safe = sanitizar_nombre(str(canvas_id).strip()) or "unknown"
        return self._root / f"{Path(safe).name or 'unknown'}.json"

    def _read(self, path: Path) -> JsonObject | None:
        try:
            if path.stat().st_size > MAX_CANVAS_BYTES:
                logger.warning("[designCanvas] canvas too large: %s", path.name)
                return None
            parsed = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            return None
        return parsed if isinstance(parsed, dict) else None

    def list_canvases(self) -> list[JsonObject]:
        with self._lock:
            self._root.mkdir(parents=True, exist_ok=True)
            out: list[JsonObject] = []
            for path in self._root.glob("*.json"):
                raw = self._read(path)
                if raw is None:
                    continue
                boards = raw.get("boards")
                item: JsonObject = {
                    "id": str(raw.get("id") or path.stem),
                    "name": str(raw.get("title") or "Lienzo sin título"),
                    "updatedAt": str(raw.get("updatedAt") or ""),
                    "boardCount": len(boards) if isinstance(boards, dict) else 0,
                }
                session_id = _session_of(raw)
                if session_id is not None:
                    item["agentSessionId"] = session_id
                cover = _cover(raw, self._inline_html)
                if cover is not None:
                    item["cover"] = cover
                out.append(item)
            out.sort(key=lambda item: str(item.get("updatedAt") or ""), reverse=True)
            return out

    def get(self, canvas_id: str) -> JsonObject | None:
        with self._lock:
            raw = self._read(self._path_for(canvas_id))
            return normalize_canvas(raw) if raw is not None else None

    def _write(self, payload: JsonObject) -> None:
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(encoded) > MAX_CANVAS_BYTES:
            raise ValueError("El lienzo supera el tamaño máximo permitido")
        self._root.mkdir(parents=True, exist_ok=True)
        atomic_write_json(self._path_for(str(payload["id"])), payload)
        self._reindex(str(payload["id"]), payload)

    # find_by_session runs on every agent turn: the session -> canvas map is built from disk
    # once and then kept in step with every write, delete and restore of this store.
    def _reindex(self, canvas_id: str, raw: JsonObject | None) -> None:
        if self._sessions is None:
            return
        self._sessions = {session: owner for session, owner in self._sessions.items() if owner != canvas_id}
        session_id = _session_of(raw) if raw is not None else None
        if session_id is not None:
            self._sessions[session_id] = canvas_id

    def _session_index(self) -> dict[str, str]:
        if self._sessions is None:
            self._root.mkdir(parents=True, exist_ok=True)
            index: dict[str, str] = {}
            for path in self._root.glob("*.json"):
                raw = self._read(path)
                session_id = _session_of(raw) if raw is not None else None
                if raw is not None and session_id is not None:
                    index.setdefault(session_id, str(raw.get("id") or path.stem))
            self._sessions = index
        return self._sessions

    def _history_dir(self, canvas_id: str) -> Path:
        return self._root / ".history" / self._path_for(canvas_id).stem

    def _snapshot(self, current: JsonObject, reason: str) -> None:
        folder = self._history_dir(str(current["id"]))
        folder.mkdir(parents=True, exist_ok=True)
        stamp = f"{int(time.time() * 1000):015d}-{int(current.get('revision') or 0):06d}"
        atomic_write_json(folder / f"{stamp}.json", {**current, "historyReason": reason[:80]})
        for old in sorted(folder.glob("*.json"))[:-MAX_HISTORY]:
            old.unlink(missing_ok=True)
            self._prune_due = True

    def _write_and_prune(self, payload: JsonObject) -> None:
        self._write(payload)
        if self._prune_due:
            self._prune_due = False
            self._prune_assets()

    def save(self, canvas: JsonObject, *, base_revision: int | None = None) -> JsonObject:
        with self._lock:
            payload = normalize_canvas(self._for_disk(canvas))
            raw = self._read(self._path_for(str(payload["id"])))
            current = normalize_canvas(raw) if raw is not None else None
            if current is not None and base_revision is not None and current["revision"] != base_revision:
                return {"conflict": True, "canvas": current}
            if current is not None:
                self._snapshot_manual(current)
            payload["revision"] = (current["revision"] if current else 0) + 1
            payload["updatedAt"] = utc_now_iso()
            payload.pop("agentSessionId", None)
            if current is not None and "agentSessionId" in current:
                payload["agentSessionId"] = current["agentSessionId"]
            self._write_and_prune(payload)
        return {"canvas": payload}

    def update(self, canvas_id: str, change: Callable[[JsonObject], None], reason: str) -> JsonObject:
        with self._lock:
            current = self.get(canvas_id)
            if current is None:
                raise KeyError(canvas_id)
            draft = json.loads(json.dumps(current))
            change(draft)
            payload = normalize_canvas(self._for_disk(draft))
            self._snapshot(current, reason)
            payload["revision"] = current["revision"] + 1
            payload["updatedAt"] = utc_now_iso()
            payload.pop("agentSessionId", None)
            if "agentSessionId" in current:
                payload["agentSessionId"] = current["agentSessionId"]
            self._write_and_prune(payload)
            self._update_revisions[str(payload["id"])] = payload["revision"]
            return payload

    def _snapshot_manual(self, current: JsonObject) -> None:
        # Autosave runs every few hundred ms, so hand edits are kept at most one per
        # interval; a revision the agent wrote is always kept before a hand edit replaces it.
        if not current["boards"] and not current["notes"]:
            return
        canvas_id = str(current["id"])
        now = time.monotonic()
        last = self._manual_snapshot_at.get(canvas_id)
        if (
            current["revision"] == self._update_revisions.get(canvas_id)
            or last is None
            or now - last >= MANUAL_SNAPSHOT_SECONDS
        ):
            self._snapshot(current, MANUAL_REASON)
            self._manual_snapshot_at[canvas_id] = now

    def set_view(self, canvas_id: str, board: str, path: str = "", label: str = "") -> None:
        key = str(canvas_id).strip()
        with self._lock:
            if not board:
                self._views.pop(key, None)
                return
            if not BOARD_NAME.match(board):
                raise ValueError("Artboard no válido")
            self._views[key] = {"board": board, "path": path[:MAX_VIEW_PATH], "label": label[:MAX_VIEW_LABEL]}

    def view(self, canvas_id: str) -> JsonObject | None:
        with self._lock:
            found = self._views.get(str(canvas_id).strip())
            return dict(found) if found else None

    def bind_session(self, canvas_id: str, session_id: str) -> JsonObject:
        if not SESSION_ID.match(session_id):
            raise ValueError("Conversación no válida")
        with self._lock:
            current = self.get(canvas_id)
            if current is None:
                raise KeyError(canvas_id)
            current["agentSessionId"] = session_id
            current["revision"] += 1
            self._write(current)
            return current

    def find_by_session(self, session_id: str) -> JsonObject | None:
        if not SESSION_ID.match(session_id):
            return None
        with self._lock:
            canvas_id = self._session_index().get(session_id)
            raw = self._read(self._path_for(canvas_id)) if canvas_id is not None else None
            if raw is not None and raw.get("agentSessionId") == session_id:
                return normalize_canvas(raw)
        return None

    def history(self, canvas_id: str) -> list[JsonObject]:
        with self._lock:
            folder = self._history_dir(canvas_id)
            out: list[JsonObject] = []
            for path in sorted(folder.glob("*.json"), reverse=True) if folder.is_dir() else []:
                raw = self._read(path)
                if raw is None:
                    continue
                boards = raw.get("boards")
                out.append(
                    {
                        "versionId": path.stem,
                        "updatedAt": str(raw.get("updatedAt") or ""),
                        "revision": raw.get("revision") if isinstance(raw.get("revision"), int) else 0,
                        "boardCount": len(boards) if isinstance(boards, dict) else 0,
                        "reason": str(raw.get("historyReason") or ""),
                    }
                )
            return out

    def restore(self, canvas_id: str, version_id: str) -> JsonObject:
        if not re.fullmatch(r"[0-9]{15}-[0-9]{6}", version_id):
            raise ValueError("Versión no válida")
        with self._lock:
            raw = self._read(self._history_dir(canvas_id) / f"{version_id}.json")
            if raw is None:
                raise KeyError(version_id)
            older = normalize_canvas(raw)
            return self.update(
                canvas_id,
                lambda draft: draft.update({key: older[key] for key in ("title", "boards", "order", "notes")}),
                "Restaurar versión",
            )

    def create_empty(self, title: str | None = None) -> JsonObject:
        return dict(self.save({"title": title or "Lienzo sin título"})["canvas"])

    def _trash_path(self, canvas_id: str) -> Path:
        return self._root / ".trash" / self._path_for(canvas_id).name

    def delete(self, canvas_id: str) -> bool:
        with self._lock:
            path = self._path_for(canvas_id)
            raw = self._read(path) if path.is_file() else None
            if raw is None:
                return False
            atomic_write_json(self._trash_path(canvas_id), {**raw, "deletedAt": utc_now_iso()})
            path.unlink(missing_ok=True)
            self._reindex(str(raw.get("id") or path.stem), None)
            self._purge_expired()
            return True

    def trash(self) -> list[JsonObject]:
        with self._lock:
            self._purge_expired()
            out: list[JsonObject] = []
            for path in (self._root / ".trash").glob("*.json"):
                raw = self._read(path)
                if raw is None:
                    continue
                boards = raw.get("boards")
                out.append(
                    {
                        "id": str(raw.get("id") or path.stem),
                        "name": str(raw.get("title") or "Lienzo sin título"),
                        "deletedAt": str(raw.get("deletedAt") or ""),
                        "boardCount": len(boards) if isinstance(boards, dict) else 0,
                    }
                )
            out.sort(key=lambda item: str(item["deletedAt"]), reverse=True)
            return out

    def restore_deleted(self, canvas_id: str) -> JsonObject:
        with self._lock:
            source = self._trash_path(canvas_id)
            raw = self._read(source) if source.is_file() else None
            if raw is None:
                raise KeyError(canvas_id)
            if self._path_for(canvas_id).exists():
                raise ValueError("Ya existe un lienzo con ese identificador")
            raw.pop("deletedAt", None)
            atomic_write_json(self._path_for(canvas_id), raw)
            source.unlink(missing_ok=True)
            self._reindex(str(raw.get("id") or self._path_for(canvas_id).stem), raw)
            return normalize_canvas(raw)

    def purge_deleted(self, canvas_id: str) -> bool:
        with self._lock:
            source = self._trash_path(canvas_id)
            if not source.is_file():
                return False
            self._purge(source)
            self._prune_assets()
            return True

    def _purge(self, trashed: Path) -> None:
        trashed.unlink(missing_ok=True)
        shutil.rmtree(self._root / ".history" / trashed.stem, ignore_errors=True)

    def _purge_expired(self) -> None:
        cutoff = datetime.now(UTC) - timedelta(days=TRASH_DAYS)
        purged = False
        for path in (self._root / ".trash").glob("*.json"):
            raw = self._read(path)
            try:
                deleted = datetime.fromisoformat(str((raw or {}).get("deletedAt")))
            except ValueError:
                continue
            if deleted.tzinfo is not None and deleted < cutoff:
                self._purge(path)
                purged = True
        if purged:
            self._prune_assets()


_store_lock = threading.Lock()
_store: DesignCanvasStore | None = None


def get_canvas_store() -> DesignCanvasStore:
    global _store
    with _store_lock:
        if _store is None:
            _store = DesignCanvasStore()
        return _store
