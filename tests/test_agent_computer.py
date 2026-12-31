import json
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest

from backend.core.agent import (
    agent,
    agent_chat,
    agent_tools,
    computer_desktop,
    computer_files,
    computer_jobs,
    computer_shell,
    resource_grants,
    task_plan,
)
from backend.core.agent.cancel import RunCancelled, _CancelEvent
from backend.core.exceptions import ValidationError
from backend.handlers import agent_internal
from backend.utils.paths import resource_path


@pytest.fixture()
def store(tmp_path, monkeypatch):
    instance = agent.AgentStore(tmp_path / "agent")
    monkeypatch.setattr(agent, "get_agent_store", lambda: instance)
    monkeypatch.setattr(agent_internal, "_resource_locks", {})
    monkeypatch.setattr(agent_internal, "_native_leases", {})
    return instance


def _run(store, name, **args):
    return agent_tools.run(name, args, store, "s1")


def _capture_progress(events):
    def capture(session_id, source, event, **fields):
        events.append(("agent.progress", {"session_id": session_id, "source": source, "event": event, **fields}))
    return capture


def test_computer_tools_are_registered_with_their_permission_level():
    specs = {s["name"]: s for s in agent_chat.tool_specs()}
    for name in ("fs_list", "fs_read", "fs_search"):
        assert specs[name]["gated"] is False
        assert specs[name]["module"] == "computer"
    assert specs["task_plan"]["gated"] is False
    assert specs["task_plan"]["module"] == "plan"
    assert specs["task_reflect"]["gated"] is False
    assert specs["task_reflect"]["module"] == "plan"
    for name in ("fs_write", "fs_edit", "shell_run", "desktop_observe", "desktop_click", "desktop_type",
                 "desktop_key", "desktop_scroll", "desktop_launch", "desktop_focus", "shell_job_start", "shell_job_cancel"):
        assert specs[name]["gated"] is True
        assert name in agent_chat.gated_methods()
    assert specs["shell_job_status"]["gated"] is False
    assert "shell_job_status" not in agent_chat.gated_methods()
    for name in ("shell_run", "shell_job_start"):
        assert "requiere aprobación salvo en Acceso completo" in specs[name]["description"]


def test_workspace_write_read_edit_and_search_round_trip(store):
    saved = _run(store, "fs_write", path="notas/informe.md", content="# Título\nlínea dos\nfin")
    root = store.drafts_dir("s1")
    assert saved["saved_path"] == str(root / "notas" / "informe.md")
    read = _run(store, "fs_read", path="notas/informe.md", offset=2, limit=1)
    assert read["content"] == "2\tlínea dos" and read["total_lines"] == 3 and read["next_offset"] == 3
    assert _run(store, "fs_edit", path=saved["saved_path"], old="línea dos", new="línea 2")["replacements"] == 1
    assert (root / "notas" / "informe.md").read_text(encoding="utf-8") == "# Título\nlínea 2\nfin"
    hits = _run(store, "fs_search", pattern="LÍNEA \\d")["hits"]
    assert hits == [{"file": saved["saved_path"], "line": 2, "text": "línea 2"}]
    listing = _run(store, "fs_list")
    assert listing["workspace"] == str(root) and [e["name"] for e in listing["entries"]] == ["notas"]


def test_list_current_directory_reports_when_names_are_incomplete(store, monkeypatch):
    root = store.drafts_dir("s1")
    root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(computer_files, "_MAX_LIST", 1)
    (root / "uno.txt").touch()
    full = _run(store, "fs_list", path=".")
    assert full["path"] == str(root) and full["truncated"] is False
    (root / "dos.txt").touch()
    partial = _run(store, "fs_list", path=".")
    assert len(partial["entries"]) == 1 and partial["truncated"] is True
    assert partial["file_count"] == 2 and partial["next_offset"] == 1
    last = _run(store, "fs_list", path=".", offset=partial["next_offset"])
    assert last["file_count"] == 2 and last["truncated"] is False
    assert [e["name"] for e in partial["entries"] + last["entries"]] == ["dos.txt", "uno.txt"]


def test_list_pages_follow_the_output_budget_and_stay_in_the_workspace(store, tmp_path):
    root = store.drafts_dir("s1")
    root.mkdir(parents=True, exist_ok=True)
    (root / "subcarpeta").mkdir()
    for index in range(80):
        (root / f"foto-{index:03}.jpg").touch()
    names = []
    offset = 0
    while True:
        result = _run(store, "fs_list", path=".", offset=offset)
        assert result["file_count"] == 80
        assert result["entries"]
        names.extend(entry["name"] for entry in result["entries"])
        if not result["truncated"]:
            break
        offset = result["next_offset"]
        assert offset == len(names) <= 81
    assert offset > 0
    assert names == ["subcarpeta", *(f"foto-{index:03}.jpg" for index in range(80))]
    with pytest.raises(ValueError):
        _run(store, "fs_list", path=str(tmp_path), offset=1)
    for invalid in (-1, True, "1"):
        with pytest.raises(ValueError):
            _run(store, "fs_list", path=".", offset=invalid)


@pytest.mark.parametrize("ending", ["\n", "\r\n", "\r", ""])
def test_read_template_distinguishes_final_newline_without_changing_numbered_lines(store, ending):
    source = "Pedido {{numero}}\nCliente {{cliente}}" + ending
    _run(store, "fs_write", path="plantilla.txt", content=source)
    template = _run(store, "fs_read", path="plantilla.txt")
    assert template["content"] == "1\tPedido {{numero}}\n2\tCliente {{cliente}}"
    assert template["final_newline"] == ending


def test_read_unique_document_requires_one_visible_file_at_workspace_root(store, tmp_path):
    folder = tmp_path / "docs"
    folder.mkdir()
    store.add_grants("s1", [resource_grants.folder_record(str(folder), None)])
    store.set_workspace("s1", str(folder))
    (folder / ".privado.txt").write_text("oculto")
    (folder / "otra").mkdir()
    (folder / "otra" / "interno.txt").write_text("interno")
    with pytest.raises(ValueError, match="No hay un archivo"):
        _run(store, "fs_read", path="*.txt")
    first = folder / "uno.TXT"
    first.write_text("primera\nsegunda")
    result = _run(store, "fs_read", path="*.txt", limit=1)
    assert result["path"] == str(first) and result["content"] == "1\tprimera" and result["next_offset"] == 2
    with pytest.raises(ValueError, match="ruta exacta"):
        _run(store, "fs_read", path="*.txt", verify_content=True)
    other = folder / "dos.txt"
    other.write_text("otro")
    with pytest.raises(ValueError, match="fs_list"):
        _run(store, "fs_read", path="*.txt")
    other.unlink()
    assert _run(store, "fs_read", path="*.txt", offset=2)["content"] == "2\tsegunda"
    store.set_workspace("s1", None)
    with pytest.raises(ValueError, match="No hay un archivo"):
        _run(store, "fs_read", path="*.txt")


def test_unique_document_never_uses_a_partial_listing_or_a_directory(store, monkeypatch):
    root = store.drafts_dir("s1")
    (root / "datos.pdf").mkdir(parents=True)
    with pytest.raises(ValueError, match="ruta exacta"):
        _run(store, "fs_read", path="*.pdf")
    (root / "datos.txt").write_text("texto")
    monkeypatch.setattr(computer_files, "_MAX_LIST", 1)
    with pytest.raises(ValueError, match="Carpeta extensa"):
        _run(store, "fs_read", path="*.txt")


def test_unique_document_checks_the_resolved_file_before_reading(store, monkeypatch):
    root = store.drafts_dir("s1")
    root.mkdir(parents=True)
    target = root / "informe.txt"
    target.write_text("privado")
    realpath = computer_files.os.path.realpath
    monkeypatch.setattr(computer_files.os.path, "realpath",
                        lambda path: str(root.parent / "otro.txt") if path == target else realpath(path))
    with pytest.raises(ValueError, match="enlaces"):
        _run(store, "fs_read", path="*.txt")


def test_write_and_targeted_read_prove_the_complete_file_bytes(store):
    import hashlib

    content = "ID,Estado\r\nA,coincide\r\n"
    saved = _run(store, "fs_write", path="conciliacion.csv", content=content)
    expected = hashlib.sha256(content.encode("utf-8")).hexdigest()
    output = store.drafts_dir("s1") / "conciliacion.csv"
    assert output.read_bytes() == content.encode("utf-8")
    assert saved["verified"] is True and saved["sha256"] == expected
    assert _run(store, "fs_read", path="conciliacion.csv", verify_content=True) == {
        "path": saved["saved_path"], "criterion": "file_content", "sha256": expected,
    }

    output.write_text("ID,Estado\nA,falta", encoding="utf-8")
    assert _run(store, "fs_read", path="conciliacion.csv", verify_content=True)["sha256"] != expected


def test_draft_restart_after_write_before_receipt_does_not_duplicate(store, tmp_path, monkeypatch):
    args = {"path": "B.md", "content": "Borrador B, versión 2, cantidad 12"}
    _run(store, "fs_write", path="A.md", content="Borrador A, cantidad 5")
    intent = agent_internal._intent("s1", "fs_write", args)
    handlers = agent_internal.HANDLERS
    approval = handlers["agent_internal_approval_ensure"]({
        "session_id": "s1", "call_id": "edit-B", "method": "fs_write", "params": args,
    })["approval"]
    handlers["agent_internal_approval_decide"]({"approval_id": approval["id"], "approve": True})
    claim = ("s1", "edit-B", "fs_write", intent, approval["id"])
    state, pending = store.dispatch_claim(*claim)
    assert state == "new"
    saved = _run(store, "fs_write", **args)

    reopened = agent.AgentStore(tmp_path / "agent")
    monkeypatch.setattr(agent, "get_agent_store", lambda: reopened)
    state, receipt = reopened.dispatch_claim(*claim)
    assert state == "existing" and receipt["op_id"] == pending["op_id"]
    assert receipt["status"] == "uncertain"
    root = reopened.drafts_dir("s1")
    assert sorted(path.name for path in root.iterdir()) == ["A.md", "B.md"]
    assert (root / "A.md").read_text(encoding="utf-8") == "Borrador A, cantidad 5"
    assert (root / "B.md").read_text(encoding="utf-8") == args["content"]
    read = _run(reopened, "fs_read", path="B.md", verify_content=True)
    assert read["path"] == saved["saved_path"] and read["sha256"] == saved["sha256"]
    _run(reopened, "fs_edit", path="B.md", old="cantidad 12", new="cantidad 5")
    assert _run(reopened, "fs_read", path="B.md", verify_content=True)["sha256"] != saved["sha256"]


def test_results_fit_the_runtime_budget_and_paginate(store):
    _run(store, "fs_write", path="largo.txt", content="\n".join(f"fila {i} " + "x" * 80 for i in range(2000)))
    first = _run(store, "fs_read", path="largo.txt")
    assert len(json.dumps(first, ensure_ascii=False)) <= agent._MAX_TOOL_RESULT_CHARS
    following = _run(store, "fs_read", path="largo.txt", offset=first["next_offset"])
    assert following["content"].startswith(f"{first['next_offset']}\tfila {first['next_offset'] - 1} ")
    noisy = computer_files.fit({"stdout": "y" * 50_000, "exit_code": 0, "items": list(range(5000))})
    assert len(json.dumps(noisy)) <= 5_600 and noisy["exit_code"] == 0 and noisy["truncated"] is True


def test_write_refuses_existing_files_without_overwrite_and_ambiguous_edits(store):
    _run(store, "fs_write", path="a.txt", content="x x")
    with pytest.raises(ValueError, match="overwrite"):
        _run(store, "fs_write", path="a.txt", content="nuevo")
    with pytest.raises(ValueError, match="2 veces"):
        _run(store, "fs_edit", path="a.txt", old="x", new="y")
    assert _run(store, "fs_edit", path="a.txt", old="x", new="y", replace_all=True)["replacements"] == 2
    with pytest.raises(ValueError, match="No se encontró"):
        _run(store, "fs_edit", path="a.txt", old="zzz", new="y")


def test_edit_applies_several_edits_atomically_and_returns_a_numbered_snippet(store):
    _run(store, "fs_write", path="app.py", content="def a():\n    return 1\n\n\ndef b():\n    return 2\n")
    path = store.drafts_dir("s1") / "app.py"
    result = _run(store, "fs_edit", path="app.py", edits=[
        {"old": "return 1", "new": "return 10"}, {"old": "def b():\n    return 2", "new": "def b():\n    return 20"}])
    assert result["replacements"] == 2
    assert path.read_text(encoding="utf-8") == "def a():\n    return 10\n\n\ndef b():\n    return 20\n"
    assert result["snippet"].splitlines() == ["2\t    return 10", "3\t", "4\t", "5\tdef b():", "6\t    return 20"]
    assert "-    return 1\n+    return 10" in result["diff"]
    assert "-    return 2\n+    return 20" in result["diff"]
    with pytest.raises(ValueError, match="Edición 2: No se encontró"):
        _run(store, "fs_edit", path="app.py", edits=[{"old": "return 10", "new": "x"}, {"old": "zzz", "new": "y"}])
    assert "return 10" in path.read_text(encoding="utf-8")


def test_edit_preserves_cp1252_and_reports_the_encoding(store):
    path = store.drafts_dir("s1") / "latin.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes("café\n".encode("cp1252"))
    _run(store, "fs_read", path="latin.txt")
    with pytest.raises(ValueError, match="cp1252"):
        _run(store, "fs_edit", path="latin.txt", old="café", new="café →")
    assert path.read_bytes() == "café\n".encode("cp1252")
    result = _run(store, "fs_edit", path="latin.txt", old="café", new="café!")
    assert result["encoding"] == "cp1252"
    assert path.read_bytes() == "café!\n".encode("cp1252")
    assert result["verified"] is True and result["expected_sha256"] == result["sha256"]


def test_edit_preserves_utf8_bom_and_returns_a_diff(store):
    path = store.drafts_dir("s1") / "bom.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\xef\xbb\xbfhola\n")
    _run(store, "fs_read", path="bom.txt")
    result = _run(store, "fs_edit", path="bom.txt", old="hola", new="adiós")
    assert result["encoding"] == "utf-8-sig" and "-hola\n+adiós" in result["diff"]
    assert path.read_bytes() == b"\xef\xbb\xbfadi\xc3\xb3s\n"


def test_edit_receipt_matches_its_exact_bytes_and_not_a_later_rewrite(store, monkeypatch):
    import hashlib

    filename = "revision.txt"
    path = store.drafts_dir("s1") / filename
    _run(store, "fs_write", path=filename, content="antes")
    result = _run(store, "fs_edit", path=filename, old="antes", new="después")
    expected = hashlib.sha256("después".encode()).hexdigest()
    assert result["path"] == str(path)
    assert result["criterion"] == "file_content"
    assert result["sha256"] == result["expected_sha256"] == expected
    assert result["verified"] is True

    write_original = computer_files._atomic_write

    def write_and_replace(target, writer):
        write_original(target, writer)
        target.write_bytes(b"outside modification")

    monkeypatch.setattr(computer_files, "_atomic_write", write_and_replace)
    result = _run(store, "fs_edit", path=filename, old="después", new="corregido")
    assert result["uncertain"] is True and result["verified"] is False
    assert result["sha256"] == hashlib.sha256(b"outside modification").hexdigest()
    assert result["expected_sha256"] == hashlib.sha256(b"corregido").hexdigest()


def test_edit_refuses_binary_and_delegated_formats(store):
    _run(store, "fs_write", path="salida.pdf", content="%PDF-1.7")
    with pytest.raises(ValueError, match="solo edita texto"):
        _run(store, "fs_edit", path="salida.pdf", old="1.7", new="2.0")
    _run(store, "fs_write", path="datos.bin", content="a\x00b")
    with pytest.raises(ValueError, match="binario"):
        _run(store, "fs_edit", path="datos.bin", old="a", new="c")


def test_edit_no_op_returns_without_rewriting(store, monkeypatch):
    _run(store, "fs_write", path="igual.txt", content="hola")

    def forbidden(*_args, **_kwargs):
        raise AssertionError("una edición sin cambios no debe escribir")

    monkeypatch.setattr(computer_files, "_atomic_write", forbidden)
    result = _run(store, "fs_edit", path="igual.txt", old="hola", new="hola")
    assert result["replacements"] == 1 and result["diff"] == ""


def test_edit_matches_lf_fragments_in_crlf_files(store):
    path = store.drafts_dir("s1") / "win.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"uno\r\ndos\r\ntres\r\n")
    _run(store, "fs_read", path="win.txt")
    assert _run(store, "fs_edit", path="win.txt", old="uno\ndos", new="1\n2")["replacements"] == 1
    assert path.read_bytes() == b"1\r\n2\r\ntres\r\n"


def test_edit_and_overwrite_require_reading_the_current_revision(store):
    path = store.drafts_dir("s1") / "ajeno.txt"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("v1", encoding="utf-8")
    with pytest.raises(ValueError, match=r"Lee ajeno\.txt con fs_read"):
        _run(store, "fs_edit", path="ajeno.txt", old="v1", new="v2")
    with pytest.raises(ValueError, match=r"Lee ajeno\.txt con fs_read"):
        _run(store, "fs_write", path="ajeno.txt", content="nuevo", overwrite=True)
    _run(store, "fs_read", path="ajeno.txt")
    assert _run(store, "fs_edit", path="ajeno.txt", old="v1", new="v2")["replacements"] == 1
    assert _run(store, "fs_edit", path="ajeno.txt", old="v2", new="v3")["replacements"] == 1
    path.write_text("cambiado fuera", encoding="utf-8")
    with pytest.raises(ValueError, match="cambió desde que lo leíste"):
        _run(store, "fs_edit", path="ajeno.txt", old="cambiado", new="x")
    assert path.read_text(encoding="utf-8") == "cambiado fuera"
    assert _run(store, "fs_read", path="ajeno.txt")["content"] == "1\tcambiado fuera"
    assert _run(store, "fs_edit", path="ajeno.txt", old="fuera", new="dentro")["replacements"] == 1


def test_edit_tolerates_trailing_whitespace_and_explains_numbered_fragments(store):
    _run(store, "fs_write", path="mod.py", content="def a():  \n    return 1\n\nfin\n")
    path = store.drafts_dir("s1") / "mod.py"
    assert _run(store, "fs_edit", path="mod.py", old="def a():\n    return 1 \n", new="def a():\n    return 2\n")[
        "replacements"] == 1
    assert path.read_text(encoding="utf-8") == "def a():\n    return 2\n\nfin\n"
    with pytest.raises(ValueError, match="quita el número de línea"):
        _run(store, "fs_edit", path="mod.py", old="2\t    return 2", new="x")


def test_search_supports_path_globs_context_and_file_counts(store):
    _run(store, "fs_write", path="src/pkg/mod.py", content="import os\nVALOR = 1\nprint(VALOR)\n")
    _run(store, "fs_write", path="src/notas.txt", content="VALOR en texto")
    _run(store, "fs_write", path="node_modules/dep/index.py", content="VALOR = 2")
    root = store.drafts_dir("s1")
    hits = _run(store, "fs_search", pattern="VALOR =", glob="src/**/*.py", context=1)["hits"]
    assert hits == [{"file": str(root / "src" / "pkg" / "mod.py"), "line": 2, "text": "VALOR = 1",
                     "before": ["import os"], "after": ["print(VALOR)"]}]
    assert _run(store, "fs_search", pattern="valor", glob="**/*.py", files_only=True)["hits"] == [
        {"file": str(root / "src" / "pkg" / "mod.py"), "matches": 2}]


def test_paths_outside_the_workspace_need_a_grant(store, tmp_path):
    outside = tmp_path / "privado"
    outside.mkdir()
    (outside / "secreto.txt").write_text("dato", encoding="utf-8")
    with pytest.raises(ValueError, match="no está autorizad"):
        _run(store, "fs_read", path=str(outside / "secreto.txt"))
    with pytest.raises(ValueError, match="no está autorizado"):
        _run(store, "fs_write", path=str(outside / "nuevo.txt"), content="x")
    with pytest.raises(ValueError, match=r"'\.\.'"):
        _run(store, "fs_read", path="../agent/approvals.json")
    store.add_grants("s1", [resource_grants.folder_record(str(outside), None)])
    assert _run(store, "fs_read", path=str(outside / "secreto.txt"))["content"] == "1\tdato"
    assert _run(store, "fs_write", path=str(outside / "nuevo.txt"), content="hola")["replaced"] is False
    assert [e["name"] for e in _run(store, "fs_list", path=str(outside))["entries"]] == ["nuevo.txt", "secreto.txt"]


def test_individually_attached_files_remain_read_only(store, tmp_path):
    attached = tmp_path / "adjunto.txt"
    attached.write_text("contenido sensible", encoding="utf-8")
    store.add_grants("s1", [resource_grants.grant_record(str(attached), None)])
    assert _run(store, "fs_read", path=str(attached))["content"] == "1\tcontenido sensible"
    with pytest.raises(ValueError, match="solo autoriza lectura"):
        _run(store, "fs_write", path=str(attached), content="modificado", overwrite=True)
    assert attached.read_text(encoding="utf-8") == "contenido sensible"


def test_word_documents_are_written_read_and_edited(store):
    docx = pytest.importorskip("docx")
    path = _run(store, "fs_write", path="carta.docx", content="# Aviso\nEstimado cliente:\nSaludos")["saved_path"]
    word = agent_internal._intent("s1", "fs_write", {"path": "carta.docx", "content": "otro", "overwrite": True})
    assert "write_diff" not in word["context"], "el docx no se compara como texto plano"
    assert [p.text for p in docx.Document(path).paragraphs] == ["Aviso", "Estimado cliente:", "Saludos"]
    assert "2\tEstimado cliente:" in _run(store, "fs_read", path="carta.docx")["content"]
    assert _run(store, "fs_edit", path="carta.docx", old="cliente", new="vecino")["replacements"] == 1
    assert docx.Document(path).paragraphs[1].text == "Estimado vecino:"


def test_write_approval_binds_the_current_file_revision(store):
    _run(store, "fs_write", path="plan.txt", content="v1")
    path = str(store.drafts_dir("s1") / "plan.txt")
    before = agent_internal._intent("s1", "fs_edit", {"path": "plan.txt", "old": "v1", "new": "v2"})
    assert before["resources"][0]["path"] == path and before["resources"][0]["sha256"]
    (store.drafts_dir("s1") / "plan.txt").write_text("cambiado", encoding="utf-8")
    after = agent_internal._intent("s1", "fs_edit", {"path": "plan.txt", "old": "v1", "new": "v2"})
    assert after["resources"] != before["resources"]
    fresh = agent_internal._intent("s1", "fs_write", {"path": "nuevo.txt", "content": "x"})
    assert fresh["resources"] == [{"path": str(store.drafts_dir("s1") / "nuevo.txt"), "exists": False}]
    assert "write_diff" not in fresh["context"], "un archivo nuevo no tiene nada que comparar"
    with pytest.raises(ValidationError, match="no está autorizado"):
        agent_internal._intent("s1", "fs_write", {"path": "C:\\Windows\\x.txt", "content": "x"})


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_runs_powershell_in_the_workspace(store, monkeypatch):
    monkeypatch.setattr(computer_shell, "time", SimpleNamespace(monotonic=time.monotonic))
    out = _run(store, "shell_run", command="Write-Output ('ñandú ' + (2+3)); Get-Location | % Path; exit 3")
    assert out["exit_code"] == 3
    assert out["stdout"].splitlines() == ["ñandú 5", str(store.drafts_dir("s1"))]
    assert "código 3" in out["error"] and agent.result_failed(json.dumps(out))


def _wait_for_file(gate):
    path = str(gate).replace("'", "''")
    return (f"$wait=[Diagnostics.Stopwatch]::StartNew(); while (-not [IO.File]::Exists('{path}')) "
            "{ if ($wait.Elapsed.TotalSeconds -gt 15) { exit 1 }; Start-Sleep -Milliseconds 20 };")


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_that_exceeds_its_timeout_continues_as_a_job_without_repeating(store, tmp_path):
    gate = tmp_path / "adopted.ready"
    command = f"[Console]::Write('antes'); {_wait_for_file(gate)} [Console]::Write('despues')"
    try:
        out = _run(store, "shell_run", command=command, timeout_s=1)
        assert out["status"] == "running" and out["exit_code"] is None and "error" not in out
        assert out["output_id"] == out["job_id"] and "shell_job_status" in out["background"]
        assert out["duration_s"] < 10 and not agent.result_failed(json.dumps(out))
        gate.touch()
        finished = _wait_job(store, out["job_id"], {"exited"}, timeout=20)
        assert finished["exit_code"] == 0
        assert _run(store, "shell_output", output_id=out["output_id"])["content"] == "antesdespues"
    finally:
        computer_jobs.kill_all()


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_timeout_still_stops_the_command_when_no_job_slot_is_free(store, monkeypatch):
    monkeypatch.setattr(computer_jobs, "_MAX_JOBS_PER_SESSION", 0)
    timed = _run(store, "shell_run", command="Start-Sleep -Seconds 20", timeout_s=1)
    assert "superó 1 s" in timed["error"] and timed["duration_s"] < 10 and "job_id" not in timed


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_preserves_the_middle_of_long_output_and_scopes_paged_reads(store):
    out = _run(store, "shell_run", command="[Console]::Write(('a'*3000)+'CENTRO'+('b'*3000)); [Console]::Error.Write('error completo')")
    assert "CENTRO" not in out["stdout"]
    page = _run(store, "shell_output", output_id=out["output_id"], offset=3000, limit=6)
    assert page["content"] == "CENTRO" and page["next_offset"] == 3006
    assert page["total_chars"] == 6006
    assert _run(store, "shell_output", output_id=out["output_id"], stream="stderr")["content"] == "error completo"
    reloaded = agent.AgentStore(store.base_dir)
    assert agent_tools.run("shell_output", {"output_id": out["output_id"], "offset": 6000}, reloaded, "s1")["content"] == "b" * 6
    with pytest.raises(ValueError):
        agent_tools.run("shell_output", {"output_id": out["output_id"]}, store, "s2")
    with pytest.raises(ValueError):
        _run(store, "shell_output", output_id="../approvals")


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_cancellation_kills_the_command(store):
    token = _CancelEvent()
    threading.Timer(1.0, token.cancel).start()
    started = time.monotonic()
    with pytest.raises(RunCancelled):
        agent_tools.run("shell_run", {"command": "Start-Sleep -Seconds 30"}, store, "s1", token)
    assert time.monotonic() - started < 10


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_reports_output_while_the_command_runs(store, tmp_path):
    token = _CancelEvent()
    seen = []
    gate = tmp_path / "progress.ready"
    command = f"'uno'; 'dos'; {_wait_for_file(gate)} 'tres'"
    worker = threading.Thread(target=lambda: seen.append(agent_tools.run(
        "shell_run", {"command": command}, store, "s1", token)))
    worker.start()
    try:
        deadline = time.monotonic() + 10
        while "dos" not in token.progress and time.monotonic() < deadline:
            time.sleep(0.05)
        assert token.progress == "uno\ndos\n" and worker.is_alive()
    finally:
        gate.touch()
        worker.join(15)
    assert token.progress == "uno\ndos\ntres\n" and seen[0]["stdout"] == "uno\ndos\ntres\n"


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_streams_partial_lines_and_split_utf8_while_running(store, tmp_path):
    token = _CancelEvent()
    gate = tmp_path / "partial.ready"
    command = (
        "$bytes=[Text.Encoding]::UTF8.GetBytes('ñandú✓');$out=[Console]::OpenStandardOutput();"
        "$out.Write($bytes,0,1);$out.Flush();Start-Sleep -Milliseconds 150;"
        "$out.Write($bytes,1,$bytes.Length-1);$out.Flush();"
        f"[Console]::Error.Write('aviso');[Console]::Error.Flush();{_wait_for_file(gate)}[Console]::Write('fin')"
    )
    with ThreadPoolExecutor(max_workers=1) as executor:
        future = executor.submit(agent_tools.run, "shell_run", {"command": command}, store, "s1", token)
        try:
            deadline = time.monotonic() + 10
            while ("ñandú✓" not in token.progress or "aviso" not in token.progress) and time.monotonic() < deadline:
                time.sleep(0.05)
            assert not future.done() and "ñandú✓" in token.progress and "aviso" in token.progress
            assert "fin" not in token.progress
        finally:
            gate.touch()
        result = future.result(timeout=15)
    assert result["stdout"] == "ñandú✓fin" and result["stderr"] == "aviso"
    assert "�" not in token.progress
    assert _run(store, "shell_output", output_id=result["output_id"])["content"] == "ñandú✓fin"


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_job_persists_partial_lines_during_a_silent_command(store, monkeypatch, tmp_path):
    monkeypatch.setattr(computer_jobs, "_WRITE_INTERVAL_S", 1.5)
    gate = tmp_path / "persisted.ready"
    job = _run(store, "shell_job_start", command=(
        "[Console]::Write('ñandú✓');[Console]::Out.Flush();"
        f"[Console]::Error.Write('aviso');[Console]::Error.Flush();{_wait_for_file(gate)}"
    ))
    try:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            stdout = _run(store, "shell_output", output_id=job["output_id"])["content"]
            stderr = _run(store, "shell_output", output_id=job["output_id"], stream="stderr")["content"]
            if stdout and stderr:
                break
            time.sleep(0.05)
        assert stdout == "ñandú✓" and stderr == "aviso"
        assert _run(store, "shell_job_status", job_id=job["job_id"])["status"] == "running"
        gate.touch()
        assert _wait_job(store, job["job_id"], {"exited"})["exit_code"] == 0
    finally:
        computer_jobs.cancel_session("s1")


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_job_defers_incomplete_utf8_and_crlf_until_more_output(store, tmp_path, monkeypatch):
    monkeypatch.setattr(computer_jobs, "_WRITE_INTERVAL_S", 0.1)
    gates = [tmp_path / "utf8.ready", tmp_path / "newline.ready"]
    waits = [_wait_for_file(gate) for gate in gates]
    job = _run(store, "shell_job_start", command=(
        "$bytes=[Text.Encoding]::UTF8.GetBytes('unoñ');$out=[Console]::OpenStandardOutput();"
        "$out.Write($bytes,0,4);$out.Flush();" + waits[0]
        + "$out.Write($bytes,4,1);$out.WriteByte(13);$out.Flush();" + waits[1]
        + "$tail=[Text.Encoding]::UTF8.GetBytes(\"`nfin`r\");$out.Write($tail,0,$tail.Length);$out.Flush()"
    ))
    try:
        for expected, gate in zip(("uno", "unoñ"), gates, strict=True):
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                output = _run(store, "shell_output", output_id=job["output_id"])
                if output["total_chars"] >= len(expected):
                    break
                time.sleep(0.05)
            assert output["content"] == expected
            assert _run(store, "shell_job_status", job_id=job["job_id"])["status"] == "running"
            gate.touch()
        assert _wait_job(store, job["job_id"], {"exited"})["exit_code"] == 0
        assert _run(store, "shell_output", output_id=job["output_id"])["content"] == "unoñ\nfin\r"
    finally:
        for gate in gates:
            gate.touch()
        computer_jobs.cancel_session("s1")


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_job_publishes_terminal_status_after_its_final_output(store, monkeypatch):
    writing = threading.Event()
    release = threading.Event()
    events = []
    monkeypatch.setattr(computer_jobs.agent_progress, "emit", _capture_progress(events))
    write = computer_shell.write_output

    def hold_final_output(root, output_id, payload):
        if payload.get("stdout") == "final":
            writing.set()
            if not release.wait(10):
                raise OSError("La prueba no liberó la escritura final")
        return write(root, output_id, payload)

    monkeypatch.setattr(computer_jobs, "_WRITE_INTERVAL_S", 3600)
    monkeypatch.setattr(computer_shell, "write_output", hold_final_output)
    job = _run(store, "shell_job_start", command="[Console]::Write('final')")
    try:
        assert writing.wait(10)
        assert _run(store, "shell_output", output_id=job["output_id"])["content"] == ""
        assert _run(store, "shell_job_status", job_id=job["job_id"])["status"] == "running"
    finally:
        release.set()
    assert _wait_job(store, job["job_id"], {"exited"})["exit_code"] == 0
    assert _run(store, "shell_output", output_id=job["output_id"])["content"] == "final"
    [finished] = _wait_progress(events, job["job_id"], "finish")
    assert finished["stdout"] == "final" and finished["exit_code"] == 0


def test_shell_output_waits_for_concurrent_publish(store, monkeypatch):
    output_id = "a" * 32
    root = store.drafts_dir("s1")
    computer_shell.write_output(root, output_id, {"stdout": "anterior"})
    writing = threading.Event()
    reading = threading.Event()
    release = threading.Event()
    lock = computer_shell._OUTPUT_IO_LOCK
    write = computer_shell.atomic_write_json

    class ObservedLock:
        def __enter__(self):
            if writing.is_set():
                reading.set()
            lock.acquire()

        def __exit__(self, *_):
            lock.release()

    def hold_publish(path, payload):
        writing.set()
        assert release.wait(10)
        write(path, payload)

    monkeypatch.setattr(computer_shell, "_OUTPUT_IO_LOCK", ObservedLock())
    monkeypatch.setattr(computer_shell, "atomic_write_json", hold_publish)

    with ThreadPoolExecutor(max_workers=2) as pool:
        publish = pool.submit(computer_shell.write_output, root, output_id, {"stdout": "actual"})
        try:
            assert writing.wait(10)
            page = pool.submit(_run, store, "shell_output", output_id=output_id)
            assert reading.wait(10)
        finally:
            release.set()
        publish.result(timeout=10)
        assert page.result(timeout=10)["content"] == "actual"


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_job_runs_in_background_and_exposes_paged_output(store):
    command = "'uno'; Start-Sleep -Milliseconds 700; 'dos'"
    job = _run(store, "shell_job_start", command=command, timeout_s=20)
    try:
        assert job["status"] == "running" and len(job["job_id"]) == 32
        meta = json.loads(computer_jobs._meta_path(store.drafts_dir("s1"), job["job_id"]).read_text(encoding="utf-8"))
        assert meta["name"] == command
    finally:
        finished = _wait_job(store, job["job_id"], {"exited"}, timeout=20)
    assert finished["exit_code"] == 0 and finished["output_id"] == job["job_id"]
    page = agent_tools.run("shell_output", {"output_id": job["output_id"]}, store, "s1")
    assert page["content"] == "uno\ndos\n"
    stderr_page = agent_tools.run("shell_output", {"output_id": job["output_id"], "stream": "stderr"}, store, "s1")
    assert stderr_page["content"] == ""
    with pytest.raises(ValueError, match="no existe"):
        agent_tools.run("shell_job_status", {"job_id": job["job_id"]}, store, "s2")


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_job_emits_progress_and_cancel_events(store, monkeypatch):
    monkeypatch.setattr(computer_jobs, "_WRITE_INTERVAL_S", 0.1)
    events = []
    monkeypatch.setattr(computer_jobs.agent_progress, "emit", _capture_progress(events))
    try:
        job = _run(store, "shell_job_start", command="[Console]::Write('parcial'); Start-Sleep -Seconds 3", timeout_s=20)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if any(params.get("event") == "step" and "parcial" in (params.get("stdout") or "")
                   for method, params in events if method == "agent.progress"):
                break
            time.sleep(0.05)
        assert any(params.get("event") == "step" and "parcial" in (params.get("stdout") or "")
                   for method, params in events if method == "agent.progress")
        assert _run(store, "shell_job_cancel", job_id=job["job_id"])["cancelled"] is True
        assert _wait_job(store, job["job_id"], {"cancelled"}, timeout=15)["status"] == "cancelled"
        _wait_progress(events, job["job_id"], "finish")
        job_events = [params for method, params in events
                      if method == "agent.progress" and params.get("id") == job["job_id"]]
        assert job_events[0]["event"] == "start" and job_events[0]["source"] == "shell_job"
        assert job_events[0]["session_id"] == "s1" and job_events[0]["cancellable"] is True
        assert job_events[-1]["event"] == "finish" and job_events[-1]["status"] == "cancelled"
        assert job_events[-1]["cancellable"] is False
    finally:
        computer_jobs.kill_all()


def _write_running_meta(store, job_id, **extra):
    root = store.drafts_dir("s1")
    computer_jobs.atomic_write_json(computer_jobs._meta_path(root, job_id), {
        "job_id": job_id,
        "session_id": "s1",
        "status": "running",
        "started_at": time.time(),
        "output_id": job_id,
        **extra,
    })


def _interrupted_finish(events):
    return [params for _, params in events if params.get("event") == "finish"][-1]


def test_interrupted_status_keeps_the_job_name(store, monkeypatch):
    events = []
    monkeypatch.setattr(computer_jobs.agent_progress, "emit", _capture_progress(events))
    job_id = "b" * 32
    _write_running_meta(store, job_id, name="npm run build")

    assert _run(store, "shell_job_status", job_id=job_id)["status"] == "interrupted"
    finish = _interrupted_finish(events)
    assert finish["name"] == "npm run build" and finish["status"] == "interrupted"
    assert finish["cancellable"] is False


def test_interrupted_cancel_keeps_the_job_name(store, monkeypatch):
    events = []
    monkeypatch.setattr(computer_jobs.agent_progress, "emit", _capture_progress(events))
    job_id = "c" * 32
    _write_running_meta(store, job_id, name="npm run build")

    assert _run(store, "shell_job_cancel", job_id=job_id)["status"] == "interrupted"
    assert _interrupted_finish(events)["name"] == "npm run build"


def test_interrupted_status_without_a_stored_name_omits_it(store, monkeypatch):
    events = []
    monkeypatch.setattr(computer_jobs.agent_progress, "emit", _capture_progress(events))
    job_id = "d" * 32
    _write_running_meta(store, job_id)

    assert _run(store, "shell_job_status", job_id=job_id)["status"] == "interrupted"
    assert "name" not in _interrupted_finish(events)


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_job_emits_error_when_it_fails(store, monkeypatch):
    events = []
    monkeypatch.setattr(computer_jobs.agent_progress, "emit", _capture_progress(events))
    try:
        job = _run(store, "shell_job_start", command="[Console]::Error.Write('diagnóstico'); exit 2")
        assert _wait_job(store, job["job_id"], {"failed"}, timeout=15)["exit_code"] == 2
        errors = _wait_progress(events, job["job_id"], "error")
        assert errors[-1]["status"] == "failed" and errors[-1]["exit_code"] == 2
        assert errors[-1]["stderr"] == "diagnóstico"
    finally:
        computer_jobs.kill_all()


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_agent_shell_job_cancel_is_exposed_to_the_renderer(store):
    job = _run(store, "shell_job_start", command="Start-Sleep -Seconds 30", timeout_s=60)
    try:
        result = agent_internal.HANDLERS["agent_shell_job_cancel"]({"session_id": "s1", "job_id": job["job_id"]})
        assert result["cancelled"] is True
        assert _wait_job(store, job["job_id"], {"cancelled"}, timeout=15)["status"] == "cancelled"
    finally:
        computer_jobs.kill_all()


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_job_cancel_timeout_concurrency_and_cleanup(store):
    try:
        slow = _run(store, "shell_job_start", command="Start-Sleep -Seconds 30", timeout_s=60)
        cancelled = _run(store, "shell_job_cancel", job_id=slow["job_id"])
        assert cancelled["cancelled"] is True
        assert _wait_job(store, slow["job_id"], {"cancelled"}, timeout=15)["status"] == "cancelled"
        timed = _run(store, "shell_job_start", command="Start-Sleep -Seconds 10", timeout_s=1)
        assert _wait_job(store, timed["job_id"], {"timed_out"}, timeout=15)["timed_out"] is True
        first = _run(store, "shell_job_start", command="Start-Sleep -Seconds 10", timeout_s=30)
        second = _run(store, "shell_job_start", command="Start-Sleep -Seconds 10", timeout_s=30)
        with pytest.raises(ValueError, match="jobs en marcha"):
            _run(store, "shell_job_start", command="'tercero'", timeout_s=30)
        computer_jobs.cancel_session("s1")
        _wait_job(store, first["job_id"], {"cancelled"}, timeout=15)
        _wait_job(store, second["job_id"], {"cancelled"}, timeout=15)
        assert _run(store, "shell_job_status", job_id=first["job_id"])["status"] == "cancelled"
    finally:
        computer_jobs.kill_all()


def _wait_job(store, job_id, expected, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = _run(store, "shell_job_status", job_id=job_id)
        if status["status"] in expected:
            return status
        time.sleep(0.05)
    raise AssertionError(f"El job {job_id} no llegó a {expected}")


def _wait_progress(events, job_id, event, timeout=5):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        matches = [params for method, params in events
                   if method == "agent.progress" and params.get("id") == job_id and params.get("event") == event]
        if matches:
            return matches
        time.sleep(0.05)
    raise AssertionError(f"El job {job_id} no emitió {event}")


def test_cancel_event_keeps_the_start_of_long_progress():
    token = _CancelEvent()
    token.report("a" * 70_000)
    token.report("b")
    assert token.progress == "a" * 64_000


def test_shell_rejects_unauthorized_working_folders(store, tmp_path):
    with pytest.raises(ValueError, match="no está autorizada"):
        computer_shell.run({"command": "dir", "cwd": str(tmp_path)}, {}, store.drafts_dir("s1"))


def test_attached_folder_becomes_the_conversation_workspace(store, tmp_path):
    first, second = tmp_path / "web", tmp_path / "otra"
    first.mkdir()
    second.mkdir()
    added = agent_internal.HANDLERS["agent_internal_grants_add"]({"session_id": "s1", "paths": [], "folders": [str(first)]})
    assert added["workspace"] == str(first) and store.workspace_dir("s1") == first

    saved = _run(store, "fs_write", path="archivo.html", content="<p>hola</p>")
    assert saved["saved_path"] == str(first / "archivo.html")
    assert not (store.drafts_dir("s1") / "archivo.html").exists()
    assert [e["name"] for e in _run(store, "fs_list")["entries"]] == ["archivo.html"]
    assert _run(store, "fs_search", pattern="hola")["hits"][0]["file"] == str(first / "archivo.html")

    agent_internal.HANDLERS["agent_internal_grants_add"]({"session_id": "s1", "paths": [], "folders": [str(second)]})
    assert store.workspace_dir("s1") == second
    assert agent_internal.HANDLERS["agent_internal_workspace_set"]({"session_id": "s1", "path": str(first)}) == {"workspace": str(first)}
    assert agent_internal.HANDLERS["agent_internal_artifacts"]({"session_id": "s1"})["context"]["workspace"] == str(first)
    with pytest.raises(ValidationError, match="no está adjunta"):
        agent_internal.HANDLERS["agent_internal_workspace_set"]({"session_id": "s1", "path": str(tmp_path)})

    store.revoke_grant("s1", str(first))
    assert store.workspace_dir("s1") == store.drafts_dir("s1")
    assert agent_internal.HANDLERS["agent_internal_artifacts"]({"session_id": "s1"})["context"]["workspace"] is None


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
@pytest.mark.parametrize("cwd", [None, "subcarpeta"])
def test_shell_runs_in_the_attached_folder_by_default(store, tmp_path, cwd):
    folder = tmp_path / "proyecto"
    folder.mkdir()
    (folder / "subcarpeta").mkdir()
    agent_internal.HANDLERS["agent_internal_grants_add"]({"session_id": "s1", "paths": [], "folders": [str(folder)]})
    out = _run(store, "shell_run", command="Get-Location | % Path; $env:ANTARES_AGENT_WORKSPACE", **({"cwd": cwd} if cwd else {}))
    output = _run(store, "shell_output", output_id=out["output_id"])["content"]
    assert out["stdout"] == output
    assert output.splitlines() == [str(folder / cwd if cwd else folder), str(folder)]
    assert not list(folder.glob("shell-*.json"))


@pytest.mark.skipif(sys.platform != "win32", reason="PowerShell")
def test_shell_jobs_use_workspace_and_keep_logs_in_drafts(store, tmp_path):
    folder = tmp_path / "proyecto"
    folder.mkdir()
    child = folder / "src"
    child.mkdir()
    agent_internal.HANDLERS["agent_internal_grants_add"]({"session_id": "s1", "paths": [], "folders": [str(folder)]})
    for cwd in (None, "src"):
        job = _run(store, "shell_job_start", command="Get-Location | % Path; $env:ANTARES_AGENT_WORKSPACE; 'hecho' | Set-Content salida.txt",
                   **({"cwd": cwd} if cwd else {}))
        finished = _wait_job(store, job["job_id"], {"exited"})
        assert finished["status"] == "exited" and finished["exit_code"] == 0
        target = child if cwd else folder
        deadline = time.monotonic() + 5
        while job["job_id"] in computer_jobs._JOBS and time.monotonic() < deadline:
            time.sleep(0.05)
        assert job["job_id"] not in computer_jobs._JOBS
        output = _run(store, "shell_output", output_id=job["output_id"])
        assert output["content"].splitlines() == [str(target), str(folder)]
        assert (target / "salida.txt").read_text().strip() == "hecho"
    assert not list(folder.rglob("shell-*.json"))
    assert list(store.drafts_dir("s1").glob("shell-*.json"))


def test_task_reflect_records_the_reflection_and_returns_the_next_step(store):
    with pytest.raises(ValueError, match="distinto a continuaci"):
        task_plan.reflect({"unexpected_outcome": "El archivo no existe", "analysis": "Ruta mal escrita"}, store, "s1")
    out = task_plan.reflect({
        "unexpected_outcome": "  fs_read devolvió\n«no existe»  ",
        "analysis": "La ruta usa barras invertidas",
        "next_step": "Listar la carpeta para obtener la ruta real",
    }, store, "s1")
    saved = json.loads((store.base_dir / "memory.json").read_text(encoding="utf-8"))
    version = next(iter(saved["items"].values()))["versions"][0]
    assert out["analysis"] in version["content"]
    assert version["source"]["session_id"] == "s1"
    assert out == {
        "recorded": True,
        "unexpected_outcome": "fs_read devolvió «no existe»",
        "relevant_instructions": "",
        "analysis": "La ruta usa barras invertidas",
        "conclusion": "",
        "next_step": "Listar la carpeta para obtener la ruta real",
        "next": "Aplica ahora: Listar la carpeta para obtener la ruta real",
    }


def test_task_plan_requires_evidence_to_close_a_step():
    with pytest.raises(ValueError, match="evidencia"):
        task_plan.update({"goal": "g", "steps": [{"title": "Crear archivo", "status": "done"}]})
    out = task_plan.update({"goal": "g", "steps": [
        {"title": "Crear archivo", "status": "done", "evidence": "fs_read muestra 3 líneas"},
        {"title": "Abrir web", "status": "in_progress"},
    ]})
    assert out == {
        "recorded": True,
        "plan": {"goal": "g", "steps": [
            {"id": "crear-archivo", "title": "Crear archivo", "status": "done", "dependencies": [],
             "evidence": "fs_read muestra 3 líneas"},
            {"id": "abrir-web", "title": "Abrir web", "status": "in_progress", "dependencies": []},
        ]},
        "done": 1, "total": 2, "remaining": ["Abrir web"], "ready": ["Abrir web"],
        "needs_in_progress": False, "next_step": "Abrir web", "next": "Sigue con: Abrir web",
    }
    closed = task_plan.update({"goal": "g", "steps": [{"title": "a", "status": "done", "evidence": "visto"}]})
    assert closed["remaining"] == [] and "comprueba el objetivo" in closed["next"]
    assert "failed" not in closed


def test_task_plan_preserves_ids_and_dependencies():
    out = task_plan.update({"goal": "g", "steps": [
        {"id": "revisar", "title": "Revisar", "status": "done", "evidence": "visto"},
        {"id": "x" * (task_plan._MAX_ID_CHARS + 5), "title": "Contrastar", "status": "in_progress",
         "dependencies": ["revisar", "Revisar"]},
    ]})
    steps = out["plan"]["steps"]
    assert steps[0] == {"id": "revisar", "title": "Revisar", "status": "done", "dependencies": [],
                        "evidence": "visto"}
    assert len(steps[1]["id"]) == task_plan._MAX_ID_CHARS
    assert steps[1]["dependencies"] == ["revisar", "Revisar"]
    with pytest.raises(ValueError, match="hasta"):
        task_plan.update({"goal": "g", "steps": [{
            "title": "a", "status": "pending",
            "dependencies": [f"d{index}" for index in range(task_plan._MAX_STEP_DEPENDENCIES + 1)],
        }]})


def test_task_plan_contract_matches_shared_definition():
    contract = json.loads(resource_path("shared/agent-plan.json").read_text(encoding="utf-8"))
    assert list(task_plan._STATUSES) == contract["statuses"]
    assert contract["max_steps"] == task_plan._MAX_STEPS
    assert contract["max_title_chars"] == task_plan._MAX_TITLE_CHARS
    assert contract["max_evidence_chars"] == task_plan._MAX_EVIDENCE_CHARS
    assert contract["max_id_chars"] == task_plan._MAX_ID_CHARS
    assert contract["max_step_dependencies"] == task_plan._MAX_STEP_DEPENDENCIES
    assert contract["max_evidence_ref_chars"] == task_plan._MAX_EVIDENCE_REF_CHARS
    assert list(contract["evidence_ref_kinds"]) == list(task_plan._EVIDENCE_REF_KINDS)
    normalized = task_plan.update({"goal": "  g  ", "steps": [
        {"title": " x" * 200, "status": "pending", "evidence": " e" * 200},
    ]})
    assert normalized["plan"]["goal"] == "g"
    assert len(normalized["plan"]["steps"][0]["title"]) == task_plan._MAX_TITLE_CHARS
    assert len(normalized["plan"]["steps"][0]["evidence"]) == task_plan._MAX_EVIDENCE_CHARS


def test_task_plan_resolves_dependencies_and_ready_steps():
    out = task_plan.update({"goal": "g", "steps": [
        {"id": "leer", "title": "Leer", "status": "done", "evidence": "12 filas"},
        {"title": "Editar", "status": "pending", "dependencies": ["leer"]},
        {"title": "Publicar", "status": "pending", "dependencies": ["Editar"]},
    ]})
    assert out["ready"] == ["Editar"]
    assert out["remaining"] == ["Editar", "Publicar", "Comprobar el resultado"]
    assert out["blocked"] == [{"title": "Publicar", "waiting_for": ["Editar"]},
                              {"title": "Comprobar el resultado", "waiting_for": ["Editar", "Publicar"]}]
    assert out["needs_in_progress"] is True
    assert out["next_step"] == "Editar" and out["next"] == "Sigue con: Editar"

    with pytest.raises(ValueError, match="no existe"):
        task_plan.update({"goal": "g", "steps": [
            {"title": "a", "status": "pending", "dependencies": ["b"]},
        ]})
    with pytest.raises(ValueError, match="sí mismo"):
        task_plan.update({"goal": "g", "steps": [
            {"title": "a", "status": "pending", "dependencies": ["a"]},
        ]})
    with pytest.raises(ValueError, match="circulares"):
        task_plan.update({"goal": "g", "steps": [
            {"title": "a", "status": "pending", "dependencies": ["b"]},
            {"title": "b", "status": "pending", "dependencies": ["a"]},
        ]})


def test_task_plan_validates_evidence_ref():
    with pytest.raises(ValueError, match="objeto"):
        task_plan.update({"goal": "g", "steps": [
            {"title": "a", "status": "done", "evidence": "visto", "evidence_ref": "tool_call"},
        ]})
    with pytest.raises(ValueError, match="kind"):
        task_plan.update({"goal": "g", "steps": [
            {"title": "a", "status": "done", "evidence": "visto", "evidence_ref": {"kind": "magia", "ref": "x"}},
        ]})
    with pytest.raises(ValueError, match="ref"):
        task_plan.update({"goal": "g", "steps": [
            {"title": "a", "status": "done", "evidence": "visto", "evidence_ref": {"kind": "tool_call", "ref": "  "}},
        ]})
    out = task_plan.update({"goal": "g", "steps": [
        {"title": "a", "status": "done", "evidence": "visto",
         "evidence_ref": {"kind": "tool_call", "ref": " call-1 "}},
    ]})
    assert out["plan"]["steps"][0]["evidence_ref"] == {"kind": "tool_call", "ref": "call-1"}
    long_ref = task_plan.update({"goal": "g", "steps": [
        {"title": "a", "status": "done", "evidence": "visto",
         "evidence_ref": {"kind": "file", "ref": "r" * (task_plan._MAX_EVIDENCE_REF_CHARS + 20)}},
    ]})
    assert len(long_ref["plan"]["steps"][0]["evidence_ref"]["ref"]) == task_plan._MAX_EVIDENCE_REF_CHARS


def test_task_plan_reports_failed_steps_as_unresolved():
    out = task_plan.update({"goal": "g", "steps": [
        {"title": "Leer", "status": "done", "evidence": "visto"},
        {"title": "Publicar", "status": "failed"},
    ]})
    assert out["failed"] == ["Publicar"]
    assert out["remaining"] == []
    assert out["next_step"] == "Publicar"
    assert "fallidos" in out["next"]


def test_desktop_keys_and_coordinates_are_validated():
    assert computer_desktop._vk_for("Enter") == 0x0D and computer_desktop._vk_for("a") == ord("A")
    assert computer_desktop._vk_for("F5") == 0x74
    with pytest.raises(ValueError, match="Tecla desconocida"):
        computer_desktop._vk_for("hiper")
    with pytest.raises(ValueError, match="coordenada x"):
        computer_desktop._physical(True, "x")
    with pytest.raises(ValueError, match="no disponible"):
        computer_desktop.run("desktop_teleport", {}, None)


@pytest.mark.skipif(sys.platform != "win32", reason="Escritorio de Windows")
def test_desktop_observe_returns_a_scaled_capture_and_windows(store):
    out = computer_desktop.observe(store.drafts_dir("s1"), elements=False)
    assert out["screen"]["width"] <= 1280 and out["image"]["mime"] == "image/jpeg"
    assert out["image"]["path"].startswith(str(store.drafts_dir("s1")) + ".screens")
    assert isinstance(out["windows"], list)
    assert json.dumps(out)


def test_desktop_dispatch_requires_an_approval(store):
    out = agent_internal.HANDLERS["agent_internal_dispatch"](
        {"session_id": "s1", "call_id": "c1", "name": "desktop_click", "params": {"x": 1, "y": 1}})
    assert "aprobación" in json.loads(out["result"])["error"]
    assert {"fs_write", "fs_edit"} == computer_files.WRITE_TOOLS


def test_desktop_actions_from_different_sessions_do_not_overlap(store, monkeypatch):
    started = threading.Event()
    release = threading.Event()
    clicked = threading.Event()

    def observe(root, elements=True):
        started.set()
        assert release.wait(5)
        return {"observed": True}

    monkeypatch.setattr(computer_desktop, "observe", observe)
    monkeypatch.setattr(computer_desktop, "click", lambda *_: clicked.set() or {"clicked": True})
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(agent_tools.run, "desktop_observe", {}, store, "s1")
        assert started.wait(5)
        second = pool.submit(agent_tools.run, "desktop_click", {"x": 1, "y": 1}, store, "s2")
        try:
            assert not clicked.wait(0.2)
        finally:
            release.set()
        assert first.result(timeout=5) == {"observed": True}
        assert second.result(timeout=5) == {"clicked": True}


def _mock_desktop_focus(monkeypatch, *, password=False):
    monkeypatch.setattr(computer_desktop, "_last", None)
    guard = SimpleNamespace(begin=lambda: None, end=lambda: None, broken=False)
    control = SimpleNamespace(GetCurrentPropertyValue=lambda prop: password, GetRuntimeId=lambda: (1, 2),
                              CurrentIsEnabled=True, CurrentHasKeyboardFocus=True)
    monkeypatch.setattr(computer_desktop.input_guard, "InputGuard", lambda: guard)
    monkeypatch.setattr(computer_desktop.driver, "_iuia", lambda: SimpleNamespace(GetFocusedElement=lambda: control))
    monkeypatch.setattr(computer_desktop.driver, "_run_on_worker", lambda fn, timeout: fn())


def test_desktop_stops_typing_when_the_turn_is_cancelled(store, monkeypatch):
    token = _CancelEvent()
    sent = []

    def send(*inputs):
        sent.extend(inputs)
        token.cancel()

    monkeypatch.setattr(computer_desktop, "_send", send)
    monkeypatch.setattr(computer_desktop, "_user32", lambda: SimpleNamespace(GetForegroundWindow=lambda: 1))
    _mock_desktop_focus(monkeypatch)
    with pytest.raises(RunCancelled):
        agent_tools.run("desktop_type", {"text": "a" * 64}, store, "s1", token)
    assert len(sent) == 64
    monkeypatch.setattr(computer_desktop, "observe", lambda *_: {"observed": True})
    assert _run(store, "desktop_observe") == {"observed": True}


def test_desktop_control_read_failure_is_not_an_empty_window(monkeypatch):
    def fail(*args):
        raise TimeoutError("UIA")

    monkeypatch.setattr(computer_desktop.driver, "_run_on_worker", fail)
    with pytest.raises(TimeoutError, match="UIA"):
        computer_desktop._desktop_observation._elements({"_hwnd": 1}, 1.0)


def test_desktop_type_refuses_a_focused_password_field(store, monkeypatch):
    sent = []
    monkeypatch.setattr(computer_desktop, "_send", lambda *inputs: sent.extend(inputs))
    monkeypatch.setattr(computer_desktop, "_user32", lambda: SimpleNamespace(GetForegroundWindow=lambda: 1))
    _mock_desktop_focus(monkeypatch, password=True)
    with pytest.raises(ValueError, match="contraseña"):
        _run(store, "desktop_type", text="secreto")
    assert sent == []


def test_desktop_type_stops_if_the_foreground_window_changes(store, monkeypatch):
    sent = []
    foreground = iter([1, 1, 2])
    monkeypatch.setattr(computer_desktop, "_send", lambda *inputs: sent.append(inputs))
    monkeypatch.setattr(computer_desktop, "_user32", lambda: SimpleNamespace(GetForegroundWindow=lambda: next(foreground)))
    _mock_desktop_focus(monkeypatch)

    with pytest.raises(ValueError, match="La ventana activa cambió"):
        _run(store, "desktop_type", text="abc\r\ntexto para la ventana original")
    assert len(sent) == 1 and len(sent[0]) == 8


@pytest.mark.parametrize("titles", [("Informe A", "Informe B"), ("Informe", "Informe")])
def test_desktop_focus_refuses_ambiguous_titles(store, monkeypatch, titles):
    limit = computer_desktop._MAX_WINDOWS
    listed = [titles[0], *(f"Ventana {index}" for index in range(limit)), titles[1]]
    windows = [{"title": title, "_hwnd": hwnd} for hwnd, title in enumerate(listed, 1)]
    monkeypatch.setattr(computer_desktop, "_windows", lambda cap=limit: windows[:cap])
    monkeypatch.setattr(computer_desktop, "_user32", lambda: pytest.fail("intentó activar una ventana ambigua"))

    with pytest.raises(ValueError, match="Varias ventanas"):
        _run(store, "desktop_focus", title="informe")


@pytest.mark.parametrize("already_focused", [True, False])
def test_desktop_focus_prefers_the_exact_title_and_verifies_the_active_window(store, monkeypatch, already_focused):
    _mock_desktop_focus(monkeypatch)
    windows = [{"title": "Informe anterior", "_hwnd": 1}, {"title": "Informe", "_hwnd": 2}]
    foreground = 2 if already_focused else 1
    calls = []

    def activate(hwnd):
        nonlocal foreground
        foreground = hwnd
        calls.append(hwnd)

    user32 = SimpleNamespace(
        GetForegroundWindow=lambda: foreground, IsIconic=lambda _: False, SetForegroundWindow=activate
    )
    monkeypatch.setattr(computer_desktop, "_windows", lambda *_: windows)
    monkeypatch.setattr(computer_desktop, "_user32", lambda: user32)
    monkeypatch.setattr(computer_desktop, "_send", lambda *_: calls.append("Alt"))
    def observe(root, *, target, expected_hwnd):
        assert expected_hwnd == foreground == 2
        return {"active_window": windows[foreground - 1]["title"]}

    monkeypatch.setattr(computer_desktop, "observe", observe)

    assert _run(store, "desktop_focus", title=" INFORME ") == {
        "focused": "Informe", "observation": {"active_window": "Informe"}
    }
    assert calls == ([] if already_focused else ["Alt", 2])


def test_desktop_focus_rejects_an_activation_windows_did_not_apply(store, monkeypatch):
    _mock_desktop_focus(monkeypatch)
    user32 = SimpleNamespace(
        GetForegroundWindow=lambda: 1, IsIconic=lambda _: False, SetForegroundWindow=lambda _: True
    )
    monkeypatch.setattr(computer_desktop, "_windows", lambda *_: [{"title": "Informe mensual", "_hwnd": 2}])
    monkeypatch.setattr(computer_desktop, "_user32", lambda: user32)
    monkeypatch.setattr(computer_desktop, "_send", lambda *_: None)
    monkeypatch.setattr(computer_desktop, "_SETTLE_S", 0)
    monkeypatch.setattr(computer_desktop, "observe", lambda _: pytest.fail("capturó una ventana ajena"))

    with pytest.raises(ValueError, match="primer plano"):
        _run(store, "desktop_focus", title="mensual")


def test_cancelled_desktop_action_does_not_execute_after_waiting(store, monkeypatch):
    started = threading.Event()
    release = threading.Event()
    clicked = threading.Event()
    token = _CancelEvent()

    def observe(root, elements=True):
        started.set()
        assert release.wait(5)
        return {"observed": True}

    monkeypatch.setattr(computer_desktop, "observe", observe)
    monkeypatch.setattr(computer_desktop, "click", lambda *_: clicked.set() or {})
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(agent_tools.run, "desktop_observe", {}, store, "s1")
        assert started.wait(5)
        second = pool.submit(agent_tools.run, "desktop_click", {"x": 1, "y": 1}, store, "s2", token)
        token.cancel()
        release.set()
        first.result(timeout=5)
        with pytest.raises(RunCancelled):
            second.result(timeout=5)
    assert not clicked.is_set()


def test_desktop_validates_all_shortcuts_before_sending_input(store, monkeypatch):
    sent = []
    monkeypatch.setattr(computer_desktop, "_send", lambda *inputs: sent.extend(inputs))
    with pytest.raises(ValueError, match="Tecla desconocida"):
        _run(store, "desktop_key", keys="ctrl+s hiper")
    assert sent == []


def test_path_status_reuses_workspace_and_grant_resolution(store, tmp_path):
    root = store.drafts_dir("s1")
    build = root / "build"
    build.mkdir(parents=True)
    out = build / "resultado.txt"
    out.write_text("ok", encoding="utf-8")
    status = computer_files.stat_path("build/resultado.txt", {}, root)
    assert status["exists"] is True and status["type"] == "file" and status["size"] == 2
    assert status["path"] == str(out)
    assert computer_files.stat_path("build/pendiente.txt", {}, root) == {
        "path": str(build / "pendiente.txt"), "exists": False,
    }
    outside = tmp_path / "otra"
    outside.mkdir()
    with pytest.raises(ValueError, match="autoriza"):
        computer_files.stat_path(str(outside / "nuevo.txt"), {}, root)
    store.add_grants("s1", [resource_grants.folder_record(str(outside), None)])
    assert computer_files.stat_path(str(outside / "nuevo.txt"), store.grants_for("s1"), root)["exists"] is False
    existing = outside / "existente.txt"
    existing.write_text("x", encoding="utf-8")
    with pytest.raises(ValueError, match="autoriza"):
        computer_files.stat_path(str(existing), {}, root)
    store.add_grants("s1", [resource_grants.grant_record(str(existing), None)])
    assert computer_files.stat_path(str(existing), store.grants_for("s1"), root)["exists"] is True


def test_write_approval_carries_a_bounded_diff_of_the_replacement(store):
    original = "línea uno\nlínea dos\nlínea tres\n"
    _run(store, "fs_write", path="informe.txt", content=original)
    intent = agent_internal._intent("s1", "fs_write", {
        "path": "informe.txt", "content": "línea uno\nlínea cambiada\nlínea tres\nlínea cuatro\n", "overwrite": True,
    })
    diff = intent["context"]["write_diff"]
    assert diff["added_lines"] == 2 and diff["removed_lines"] == 1
    assert "-línea dos" in diff["preview"] and "+línea cambiada" in diff["preview"]
    assert diff["truncated"] is False and diff["unchanged"] is False
    same = agent_internal._intent("s1", "fs_write", {"path": "informe.txt", "content": original, "overwrite": True})
    assert same["context"]["write_diff"]["unchanged"] is True
    assert same["context"]["write_diff"]["added_lines"] == 0


def test_write_diff_counts_header_like_content_across_hunks_even_when_truncated(store, monkeypatch):
    original = "--antes\n1\n2\n3\n4\n5\n-- final"
    _run(store, "fs_write", path="signos.txt", content=original)
    params = {"path": "signos.txt", "content": "++despues\n1\n2\n3\n4\n5\n++ final", "overwrite": True}
    diff = agent_internal._intent("s1", "fs_write", params)["context"]["write_diff"]
    assert diff["preview"].startswith("--- \n+++ \n@@")
    assert "\n---antes\n+++despues\n" in diff["preview"]
    assert diff["preview"].count("\n@@") == 2
    assert diff["added_lines"] == diff["removed_lines"] == 2
    monkeypatch.setattr(computer_files, "_DIFF_MAX_LINES", 5)
    short = agent_internal._intent("s1", "fs_write", params)["context"]["write_diff"]
    assert short["truncated"] and short["preview"].endswith("+++despues")
    assert short["added_lines"] == short["removed_lines"] == 2


def test_write_diff_never_breaks_the_approval(store):
    _run(store, "fs_write", path="binario.txt", content="texto inicial")
    (store.drafts_dir("s1") / "binario.txt").write_bytes(b"\xff\xfe\x00\x01binario")
    intent = agent_internal._intent("s1", "fs_write", {"path": "binario.txt", "content": "nuevo", "overwrite": True})
    assert "write_diff" not in intent["context"], "un archivo no decodificable no rompe la aprobación"
    assert intent["resources"][0]["sha256"], "la revisión del archivo sigue verificándose"
