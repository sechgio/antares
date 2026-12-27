import base64
from importlib import import_module

import pytest

from backend.handlers import HANDLERS


@pytest.mark.parametrize("kind,header", [
    ("technical_reports", "suministro"), ("informes_v2", "suministro"), ("fichas_tecnicas", "cliente"),
])
def test_preview_matches_real_import_without_writing(tmp_path, monkeypatch, kind, header):
    module = import_module(f"backend.handlers.{kind}")
    database = import_module(f"backend.core.{kind}.database")
    path = tmp_path / "reports.json"
    cls = {"technical_reports": "TechnicalReportsDB", "informes_v2": "InformesV2DB",
           "fichas_tecnicas": "FichasTecnicasDB"}[kind]
    store = getattr(database, cls)(path)
    monkeypatch.setattr(module, "_db", lambda: store)
    original = [store.create_empty() for _ in range(3)]
    before = path.read_bytes()
    content = f"{header},otra\nuno,\n ,descartar\ndos,".encode()
    params = {"filename": "datos.csv", "content_b64": base64.b64encode(content).decode("ascii")}
    if kind == "informes_v2":
        params["plantilla"] = "reservorios2"
    preview = HANDLERS["report_import_preview"]({**params, "kind": kind})
    assert preview == {"valid": 2, "discarded": 1, "existing": 3}
    assert path.read_bytes() == before
    assert store.get_all() == original
    actual = HANDLERS[kind + "_import_file"](params)
    assert actual == {
        "success": True,
        "message": "2 fichas importadas" if kind == "fichas_tecnicas" else "2 informes importados",
        "imported_count": preview["valid"],
        "deleted_count": preview["existing"],
        "total_rows_in_file": 2,
    }
    imported = store.get_all()
    assert len(imported) == 2
    assert imported[1]["id"].endswith("2")
    values = [item["cliente"] if kind == "fichas_tecnicas" else item["header"]["suministro"] for item in imported]
    assert values == ["uno", "dos"]
    after_import = path.read_bytes()
    invalid = {**params, "content_b64": base64.b64encode(b"unrelated\nvalue").decode("ascii")}
    assert HANDLERS["report_import_preview"]({**invalid, "kind": kind}) == {
        "valid": 0, "discarded": 1, "existing": 2,
    }
    with pytest.raises(ValueError, match="columnas"):
        HANDLERS[kind + "_import_file"](invalid)
    assert store.get_all() == imported
    assert path.read_bytes() == after_import


def test_preview_is_only_available_to_the_workspace():
    from backend.core.agent import agent_chat

    assert "report_import_preview" not in agent_chat.gated_methods()
    assert "report_import_preview" not in {tool["name"] for tool in agent_chat.local_tool_specs()}
