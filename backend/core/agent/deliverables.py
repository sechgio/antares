from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Iterator
from pathlib import Path
from typing import TYPE_CHECKING

from backend.core.agent import computer_files, drafts, memory
from backend.core.integrations.types import JsonObject

if TYPE_CHECKING:
    from backend.core.agent.agent import AgentStore


def _receipts(store: AgentStore, session_id: str) -> Iterator[tuple[JsonObject, JsonObject]]:
    for entry in store.dispatches_for(session_id):
        if entry.get("status") != "succeeded" or (entry.get("undo") or {}).get("undone_at"):
            continue
        record = store.get_dispatch(session_id, str(entry["call_id"]))
        if not record:
            continue
        try:
            data = json.loads(record.get("result") or "{}")
        except json.JSONDecodeError:
            continue
        if not isinstance(data, dict) or data.get("error") or data.get("success") is False:
            continue
        yield entry, data


def _mail(entry: JsonObject, mail: JsonObject) -> JsonObject | None:
    draft_id = mail.get("draft_id")
    if not isinstance(draft_id, str) or not draft_id or not mail.get("sha256"):
        return None
    key = hashlib.sha256(("mail:" + draft_id).encode()).hexdigest()
    subject = str(mail.get("subject") or "Sin asunto")[:180]
    body = str(mail.get("body") or "")
    if memory._SECRET_RE.search(subject + "\n" + body):
        subject, body = "Borrador de correo", "Contenido oculto por seguridad."
    return {"id": key, "name": subject, "modified_at": entry["finished_at"],
            "mail": {"body": body[:6000], "provider": "Gmail" if mail.get("provider") == "gmail" else "Outlook"}}


def _paths(entry: JsonObject, data: JsonObject) -> Iterator[object]:
    for key in ("saved_path", "output_path", "outputPath"):
        yield data.get(key)
    if entry["method"] in {"fs_edit", "fs_write"}:
        yield data.get("path")


def _draft_files(root: Path) -> Iterator[str]:
    if root.exists() and drafts.inside(root, str(root)) is not None:
        for directory, folders, files in os.walk(root):
            folders[:] = [name for name in folders if drafts.inside(root, str(Path(directory) / name))]
            for name in files:
                yield str(Path(directory) / name)


def inventory(store: AgentStore, session_id: str) -> list[JsonObject]:
    root = store.drafts_dir(session_id)
    grants = store.grants_for(session_id)
    workspace = store.workspace_dir(session_id)
    items: dict[str, JsonObject] = {}
    paths = dict.fromkeys(_draft_files(root), 0)
    for entry, data in _receipts(store, session_id):
        if entry["method"] == "mail_draft" and isinstance(data.get("mail_draft"), dict):
            mail = _mail(entry, data["mail_draft"])
            if mail:
                items[mail["id"]] = mail
        for output in _paths(entry, data):
            if isinstance(output, str) and os.path.isabs(output) and not output.startswith(("//", "\\\\")):
                paths[output] = max(paths.get(output, 0), int(entry.get("finished_at") or 0))
    for value, written in paths.items():
        try:
            path = computer_files.resolve(value, grants, root if drafts.inside(root, value) else workspace)
            if not path.is_file():
                continue
            stat = path.stat()
        except (OSError, ValueError):
            continue
        key = hashlib.sha256(os.path.normcase(str(path)).encode()).hexdigest()
        items[key] = {"id": key, "name": path.name, "path": str(path), "size": stat.st_size,
                      "modified_at": stat.st_mtime_ns // 1_000_000, "written_at": written}
    return sorted(items.values(), key=lambda item: item["modified_at"], reverse=True)
