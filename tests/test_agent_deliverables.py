import json

from backend.core.agent import resource_grants, skills
from backend.core.agent.agent import AgentStore
from backend.core.agent.deliverables import inventory


def test_library_survives_restart_updates_rewrites_and_respects_access(tmp_path):
    base = tmp_path / "agent"
    store = AgentStore(base)
    folder = tmp_path / "output"
    folder.mkdir()
    source = folder / "entrada.txt"
    source.write_text("original")
    sheet = store.drafts_dir("ventas") / "ventas.xlsx"
    sheet.parent.mkdir(parents=True)
    sheet.write_bytes(b"old")
    report = folder / "informe.pdf"
    report.write_bytes(b"%PDF")
    store.add_grants("reportes", [resource_grants.folder_record(str(folder), None)])
    for call_id, path, status in (("1", report, "succeeded"), ("2", source, "failed"), ("3", report, "succeeded")):
        _, op = store.dispatch_claim("reportes", call_id, "fs_write", {}, None)
        store.dispatch_finish("reportes", call_id, op["op_id"], status, json.dumps({"saved_path": str(path)}))

    old = inventory(store, "ventas")
    sheet.write_bytes(b"updated")
    reopened = AgentStore(base)
    new = inventory(reopened, "ventas")
    assert len(new) == 1 and new[0]["id"] == old[0]["id"]
    assert new[0]["size"] == 7
    assert [item["name"] for item in inventory(reopened, "reportes")] == ["informe.pdf"]
    reopened.revoke_grants("reportes")
    assert not inventory(reopened, "reportes")
    sheet.unlink()
    assert not inventory(reopened, "ventas")


def test_mail_is_a_receipt_not_an_executable_file(tmp_path):
    store = AgentStore(tmp_path / "agent")
    for call_id, body in (("a", "Texto inicial"), ("b", "Texto final")):
        _, op = store.dispatch_claim("correo", call_id, "mail_draft", {}, None)
        result = {"mail_draft": {"draft_id": "gmail:one", "provider": "gmail", "sha256": "1" * 64,
                                 "subject": "Entrega", "body": body, "account": "private@example.org"}}
        store.dispatch_finish("correo", call_id, op["op_id"], "succeeded", json.dumps(result))
    item, = inventory(store, "correo")
    assert item["mail"] == {"body": "Texto final", "provider": "Gmail"}
    assert "path" not in item


def test_export_only_approved_text_skills_without_private_data(tmp_path):
    library = tmp_path / "skills"
    for name, body in (("conteo", "Cuenta las filas y verifica el total."), ("datos", "Escribe a nombre@example.org")):
        skill = skills.create(library, name, "Comprueba la hoja", body)
        assert "portable_body" not in skills.review_detail(skill["id"], {}, library)
        result = skills.review_detail(skill["id"], {}, library, portable=True)
        if name == "conteo":
            assert result["portable_body"] == body
        else:
            assert "portable_body" not in result
        (library / name / "extra.txt").write_text("cambio")
        assert "portable_body" not in skills.review_detail(skill["id"], {}, library, portable=True)
