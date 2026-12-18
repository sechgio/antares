import pytest

from backend.core.canvas import models as canvas
from backend.core.design import models as design


@pytest.mark.parametrize("module,load", [(design, design._load_design_schema), (canvas, canvas._load_canvas_schema)])
@pytest.mark.parametrize("text", [None, "{", "{}", "[]", '{"documentVersion":1}'])
def test_missing_or_malformed_schema_cannot_be_replaced_by_defaults(tmp_path, monkeypatch, module, load, text):
    path = tmp_path / "schema.json"
    monkeypatch.setattr(module, "resource_path", lambda _: path)
    if text is not None:
        path.write_text(text, encoding="utf-8")
    with pytest.raises(RuntimeError, match="esquema"):
        load()
