from pathlib import Path

import pytest

from backend.core.agent.agent import AgentStore
from backend.core.exceptions import DatabaseError


@pytest.mark.parametrize(
    ("name", "contents"),
    [
        ("questions.json", b"{roto"),
        ("approvals.json", b"[]"),
        ("grants.json", b"\xff"),
        ("dispatches.json", b"{roto"),
    ],
)
def test_agent_store_preserves_unreadable_json(tmp_path, name, contents):
    questions = tmp_path / "questions.json"
    pending = b'{"q":{"status":"pending"}}'
    questions.write_bytes(pending)
    path = tmp_path / name
    path.write_bytes(contents)

    with pytest.raises(DatabaseError, match=name.replace(".", r"\.")):
        AgentStore(tmp_path)

    assert path.read_bytes() == contents
    (backup,) = tmp_path.glob(f"{name}.corrupt.*.bak")
    assert backup.read_bytes() == contents
    if name != questions.name:
        assert questions.read_bytes() == pending


def test_agent_store_refuses_an_os_read_error_instead_of_overwriting(tmp_path, monkeypatch):
    path = tmp_path / "questions.json"
    contents = b'{"q":{"status":"pending"}}'
    path.write_bytes(contents)
    read = Path.read_text

    def denied(self, *args, **kwargs):
        if self == path:
            raise PermissionError("synthetic denial")
        return read(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", denied)
    with pytest.raises(DatabaseError, match=r"No se pudo leer .*questions\.json"):
        AgentStore(tmp_path)

    assert path.read_bytes() == contents
    assert not list(tmp_path.glob("questions.json.corrupt.*.bak"))


def test_agent_store_can_start_when_files_do_not_exist(tmp_path):
    store = AgentStore(tmp_path)

    assert store.get_session("missing") is None
    assert (tmp_path / "questions.json").read_bytes() == b"{}"


def test_agent_store_preserves_invalid_legacy_transcript(tmp_path):
    (tmp_path / "sessions.json").write_text('{"s":{"id":"s"}}', encoding="utf-8")
    store = AgentStore(tmp_path)
    path = tmp_path / "messages" / "s.json"
    original = b'{"unexpected":"object"}'
    path.write_bytes(original)

    with pytest.raises(DatabaseError, match=r"Formato JSON incompatible en s\.json"):
        store.mark_interrupted_turns()

    assert path.read_bytes() == original
    (backup,) = path.parent.glob("s.json.corrupt.*.bak")
    assert backup.read_bytes() == original
