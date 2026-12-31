import pytest
from openpyxl import Workbook

from backend.core.agent import agent, agent_tools, file_preview, pages


@pytest.mark.parametrize("count", [5, 500])
def test_table_from_granted_file_and_revision(tmp_path, count):
    store = agent.AgentStore(tmp_path)
    path = store.workspace_dir("s") / "data.csv"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("Zona,Total\n" + "Centro,2\n" * count)
    props = {"spreadsheet_path": path.name, "columns": ["Zona", {"name": "Total", "type": "number", "unit": "m"}],
             "chart": {"label": 0, "value": 1}, "totals": ["Total", count * 2]}
    panel = agent_tools.run("panel_show", {"type": "table", "props": props}, store, "s")["panel"]
    assert sum(row[1] for row in panel["props"]["rows"]) == count * 2
    store.add_panel("s", "first", "a", panel)
    update = dict(panel, panel_id="first", expected_revision=1)
    assert store.add_panel("s", "second", "b", update)["revision"] == 2
    with pytest.raises(ValueError):
        store.add_panel("s", "third", "c", update)
    assert len(agent.AgentStore(tmp_path).panels_for("s")) == 1


def test_markdown_page_id_and_concurrent_change(tmp_path):
    store = agent.AgentStore(tmp_path)
    original = pages.create({"title": "Nota", "markdown": "# Uno"}, store, "s")
    item = original["artifact"]
    update = {"title": "Nota", "markdown": "# Dos", "artifact_id": item["id"],
              "expected_revision": item["template_revision"]}
    revised = pages.create(update, store, "s")
    for key, output in [("a", original), ("b", revised)]:
        store.add_panel("s", key, key, output["panel"])
    assert revised["artifact"]["id"] == item["id"]
    assert len(store.panels_for("s")) == 1
    with pytest.raises(ValueError, match="cambió"):
        pages.create(update, store, "s")


def test_preview_shows_uncached_formula(tmp_path):
    book = Workbook()
    book.active["B2"] = "=1+1"
    book.create_sheet("Dos")
    path = tmp_path / "new.xlsx"
    book.save(path)
    page = file_preview._xlsx(path, 0, 0)
    assert page["rows"][1][1] == "=1+1"
    assert page["uncalculated"] == [[2, 1]]
    assert len(page["sheets"]) == 2


def test_preview_prefers_cached_zero_and_marks_only_missing_values(tmp_path):
    from zipfile import ZipFile

    book = Workbook()
    book.active.append(["=2-2", "=3+4"])
    book.save(tmp_path / "base.xlsx")
    path = tmp_path / "cached.xlsx"
    with ZipFile(tmp_path / "base.xlsx") as source, ZipFile(path, "w") as result:
        for name in source.namelist():
            content = source.read(name)
            if name == "xl/worksheets/sheet1.xml":
                content = content.replace(b"<v></v>", b"<v>0</v>", 1)
            result.writestr(name, content)
    page = file_preview.render_file(path, {})
    assert page["rows"] == [["0", "=3+4"]]
    assert page["uncalculated"] == [[1, 1]]


def test_page_edit_compare_restore_and_restart(tmp_path):
    from backend.core.agent import artifacts

    store = agent.AgentStore(tmp_path)
    original = pages.create({"title": "Nota", "markdown": "# Uno"}, store, "s")
    store.add_panel("s", "first", "call", original["panel"])
    item = original["artifact"]
    request = {"artifact_id": item["id"], "sha256": item["template_revision"], "action": "save_markdown",
               "markdown": "# Dos"}
    saved = artifacts.action(store, "s", request)
    with pytest.raises(ValueError, match="cambió"):
        artifacts.action(store, "s", request)
    request.update(sha256=saved["sha256"], action="revision_detail", revision=1)
    assert artifacts.action(store, "s", request)["markdown"] == "# Uno"
    restored = artifacts.action(store, "s", dict(request, action="restore"))
    assert restored["sha256"] == item["template_revision"]
    reopened = agent.AgentStore(tmp_path)
    assert reopened.panels_for("s")[0]["props"]["sha256"] == restored["sha256"]
    assert len(reopened.artifacts_for("s")) == 1
