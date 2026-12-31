from __future__ import annotations

import pytest

from backend.core.agent import agent, agent_tools


def table(store: agent.AgentStore, **props):
    return agent_tools.run("panel_show", {"type": "table", "props": props}, store, "s")["panel"]["props"]


def test_large_csv_keeps_a_labeled_sample_instead_of_a_silent_slice(tmp_path):
    store = agent.AgentStore(tmp_path)
    path = store.workspace_dir("s") / "visitas.csv"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("Zona,Total\n" + ("a" * 500 + ",2\n") * 500)
    props = table(store, spreadsheet_path=path.name)
    assert props["sample"]
    assert 8 < len(props["rows"]) < 500
    assert props["source"] == path.name


def test_typed_columns_handle_numeric_strings_and_refuse_invalid_input(tmp_path):
    store = agent.AgentStore(tmp_path)
    columns = ["Zona", {"name": "Importe", "type": "currency", "unit": "PEN"}]
    props = table(store, columns=columns, rows=[["Norte", "1.25"]], chart={"label": 0, "value": 1})
    assert props["rows"] == [["Norte", 1.25]]
    with pytest.raises(ValueError):
        table(store, columns=columns, rows=[["Centro", "no disponible"]])
    with pytest.raises(ValueError):
        table(store, columns=columns, rows=[["Centro", True]])
    with pytest.raises(ValueError):
        table(store, columns=columns, rows=[["Centro", float("nan")]])
    with pytest.raises(ValueError):
        table(store, columns=columns, rows=[["Centro", 2]], chart={"label": 0, "value": 3})
    with pytest.raises(ValueError):
        table(store, columns=columns, rows=[["Centro", 2]], totals=["Total"])
