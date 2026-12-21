from __future__ import annotations

import pytest

from backend.core.agent import documents


@pytest.mark.parametrize("template", documents.catalog("html")["templates"], ids=lambda item: item["template_id"])
def test_each_registered_html_template_prepares_and_renders(template, tmp_path):
    profile = documents.describe(template)
    values = {field: "0" for field in profile["fields"]}
    values.update({"OT": "OT-CORPUS", "FECHA_TRABAJO": "2026-10-11"})
    for field in profile["fields"]:
        if "fecha" in field.casefold():
            values[field] = "2026-10-11"
        if field in {"productos", "personal_tecnico"}:
            values[field] = "[]"
    params = {**template, "filename_pattern": "corpus.pdf", "rows": [values]}
    drafts = tmp_path / "drafts"
    prepared = documents.prepare(params, {}, drafts)
    assert prepared["ready"], prepared
    if profile["required_fields"]:
        missing = profile["required_fields"][0]
        incomplete = {key: value for key, value in values.items() if key != missing}
        invalid = documents.prepare({**params, "rows": [incomplete]}, {}, drafts)
        assert not invalid["ready"] and invalid["pending"]

    plan = documents.render_plan(params, {}, drafts)
    assert not plan.get("complete"), plan.get("result")
    assert plan["metadata"]["template_revision"] == profile["revision"]
    assert plan["items"]
    assert all(item["htmls"] and "<html" in item["htmls"][0].lower() for item in plan["items"])
    assert list(tmp_path.rglob("*.pdf")) == []


def test_html_rejects_empty_batches_and_non_record_rows(tmp_path):
    params = {"family": "html", "template_id": "report.html"}
    with pytest.raises(ValueError, match="registros"):
        documents.prepare({**params, "rows": []}, {}, tmp_path)
    with pytest.raises(ValueError, match="filas"):
        documents.render_plan({**params, "rows": ["datos inválidos"]}, {}, tmp_path)
