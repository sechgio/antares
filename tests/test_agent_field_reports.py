import hashlib
from pathlib import Path

import pymupdf
import pytest

from backend.core.agent import agent, resource_grants
from backend.core.exceptions import ValidationError
from backend.handlers import agent_internal


def _pdf(path: Path, text: str) -> None:
    with pymupdf.open() as document:
        page = document.new_page()
        if text:
            page.insert_text((48, 48), text)
        document.save(path)


@pytest.mark.parametrize(("text", "expected"), [
    ("Fecha: 12/02/2026\nUbicación: Lote 2\nResponsable: Ada", "clean"),
    ("Fecha: 12/02/2026\nUbicacion: Lote 2\nResponsable:", "findings"),
    ("", "unreadable"),
    (None, "unreadable"),
])
def test_field_report_checks_authorized_pdf_without_writing(tmp_path, monkeypatch, text, expected):
    folder = tmp_path / "informes"
    folder.mkdir()
    report = folder / "muestra.pdf"
    if text is None:
        report.write_bytes(b"%PDF-1.7\nPDF cortado")
    else:
        _pdf(report, text)
    original = report.read_bytes()
    store = agent.AgentStore(tmp_path / "agent")
    monkeypatch.setattr(agent_internal, "_store", lambda: store)
    params = {"action": "prepare", "session_id": "session", "path": str(report)}
    with pytest.raises(ValidationError, match="autorizada"):
        agent_internal._field_report(params)
    store.add_grants("session", [resource_grants.folder_record(str(folder), None)])
    store.set_workspace("session", str(folder))
    binding = agent_internal._field_report(params)
    review = {**params, **binding, "action": "review", "page": 1, "fields": ["Fecha", "Ubicación", "Responsable"]}
    result = agent_internal._field_report(review)
    assert result["status"] == expected
    if expected == "findings":
        assert result["findings"] == [{"field": "Responsable", "page": 1, "reason": "Falta Responsable o su valor está vacío."}]
    if expected == "clean":
        assert result["findings"] == []
        assert result["checked"] == [{"field": field, "page": 1} for field in review["fields"]]
    if expected == "unreadable":
        assert result["reason"]
        assert "source_sha256" not in result
    else:
        assert result["source_sha256"] == hashlib.sha256(original).hexdigest()
    assert report.read_bytes() == original

    with pytest.raises(ValidationError, match="cambió"):
        agent_internal._field_report({**review, "binding": "otro"})
    with pytest.raises(ValidationError, match="sin subcarpetas"):
        agent_internal._field_report({**review, "path": str(folder / "anexo" / "otro.pdf")})
    store.revoke_grants("session")
    with pytest.raises(ValidationError, match="autorizada"):
        agent_internal._field_report(review)
