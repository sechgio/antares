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
    store.create_empty()
    before = path.read_bytes()
    content = f"{header},otra\nuno,\n,descartar\ndos,".encode()
    params = {"filename": "datos.csv", "content_b64": base64.b64encode(content).decode("ascii")}
    if kind == "informes_v2":
        params["plantilla"] = "reservorios2"
    preview = HANDLERS["report_import_preview"]({**params, "kind": kind})
    assert preview == {"valid": 2, "discarded": 1, "existing": 1}
    assert path.read_bytes() == before
    assert len(store.get_all()) == 1
    actual = HANDLERS[kind + "_import_file"](params)
    assert actual["imported_count"] == preview["valid"]
    assert actual["deleted_count"] == preview["existing"]
    invalid = {**params, "content_b64": base64.b64encode(b"unrelated\nvalue").decode("ascii")}
    assert HANDLERS["report_import_preview"]({**invalid, "kind": kind}) == {
        "valid": 0, "discarded": 1, "existing": 2,
    }
    with pytest.raises(ValueError):
        HANDLERS[kind + "_import_file"](invalid)
    assert len(store.get_all()) == 2


def test_preview_is_only_available_to_the_workspace():
    from backend.core.agent import agent_chat

    assert "report_import_preview" not in agent_chat.gated_methods()
    assert "report_import_preview" not in {tool["name"] for tool in agent_chat.local_tool_specs()}
