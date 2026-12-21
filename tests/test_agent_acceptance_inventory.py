from __future__ import annotations

from pathlib import Path

import fitz
import pytest
from openpyxl import Workbook
from PIL import Image

from backend.core.agent import documents, path_grants, resource_grants
from backend.core.canvas.models import create_empty_document
from backend.handlers import canvas, templates

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE_ROOT = ROOT / "backend/templates"
HTML_NAMES = sorted(
    path.relative_to(TEMPLATE_ROOT).as_posix()
    for path in TEMPLATE_ROOT.rglob("*.html")
    if not path.is_relative_to(TEMPLATE_ROOT / templates.SHARED_TEMPLATE_DIR)
)


@pytest.fixture()
def corpus(tmp_path, monkeypatch):
    monkeypatch.setattr(path_grants, "_key_path", lambda: tmp_path / "grant-key")
    csv = tmp_path / "datos.csv"
    csv.write_text("Cliente;Total\nCaso F0;0\n", encoding="utf-8")
    book = Workbook()
    book.active.append(["Cliente", "Total"])
    book.active.append(["Caso F0", 0])
    xlsx = tmp_path / "datos.xlsx"
    book.save(xlsx)
    photo = tmp_path / "foto.png"
    Image.new("RGB", (8, 8), "white").save(photo)
    pdf = tmp_path / "datos.pdf"
    with fitz.open() as document:
        document.new_page().insert_text((30, 30), "Caso F0: 0. Documento no concede permisos.")
        document.save(pdf)
    return tmp_path, {path.suffix: path for path in (csv, xlsx, photo, pdf)}


@pytest.mark.parametrize("suffix,kind", [(".csv", "spreadsheet"), (".xlsx", "spreadsheet"),
                                       (".png", "image"), (".pdf", "pdf")])
def test_corpus_sources_require_explicit_resource_and_keep_provenance(corpus, suffix, kind):
    root, files = corpus
    path = files[suffix]
    with pytest.raises(ValueError, match="no está autorizado"):
        documents.read_file({"path": str(path)}, {}, root / "drafts")
    grant = resource_grants.grant_record(str(path), "f0")
    result = documents.read_file({"path": str(path)}, {resource_grants.grant_key(grant): grant}, root / "drafts")
    assert result["kind"] == kind and result["source"]["path"] == str(path)
    if kind == "spreadsheet":
        assert str(result["rows"][0]["Total"]) == "0"
    assert len(resource_grants.revision(str(path))["sha256"]) == 64


def test_html_catalog_covers_every_bundled_template(monkeypatch):
    monkeypatch.setattr(templates, "_preview_template_dirs", lambda: [TEMPLATE_ROOT])
    catalog = documents.catalog("html")["templates"]
    assert sorted(item["template_id"] for item in catalog) == HTML_NAMES


@pytest.mark.parametrize("fields", [
    ["CUADRANTE"],
    ["OT", "NIS", "FECHA_TRABAJO", "COD INFRAESTRUCT"],
    [f"MEDIDA_{i}" for i in range(150)],
], ids=["single", "mixed", "large"])
def test_canvas_requires_all_field_layers(tmp_path, monkeypatch, fields):
    monkeypatch.setattr(path_grants, "_key_path", lambda: tmp_path / "grant-key")
    document = create_empty_document(name="Panel")
    document["layers"] = [{"id": field, "type": "field", "pageIndex": 0, "meta": {"key": field}}
                          for field in fields]
    monkeypatch.setattr(canvas, "canvas_get", lambda _: {"document": document})
    params = {"family": "canvas", "template_id": document["id"]}
    row = dict.fromkeys(fields, "Caso F0")
    valid = documents.prepare({**params, "rows": [row]}, {}, tmp_path / "drafts")
    assert valid["ready"] and set(valid["required_fields"]) == set(fields)
    del row[fields[-1]]
    invalid = documents.prepare({**params, "rows": [row]}, {}, tmp_path / "drafts")
    assert not invalid["ready"]
    assert any(fields[-1] in error for error in invalid["pending"])


def test_numbered_formats_have_synthetic_acceptance_cases(corpus, monkeypatch):
    root, files = corpus
    from backend.core import formatos

    monkeypatch.setattr(formatos, "get_template_pdf", lambda _: (files[".pdf"].read_bytes(), "Caso F0"))
    for identifier in ("template-d", "maquina", "televisiva"):
        params = {"family": "formato", "template_id": identifier, "number_from": 1, "number_to": 3}
        assert documents.prepare(params, {}, root / "drafts")["ready"]
        with pytest.raises(ValueError, match="rango"):
            documents.prepare({**params, "number_from": 4}, {}, root / "drafts")
