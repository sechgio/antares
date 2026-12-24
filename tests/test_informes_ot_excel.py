from __future__ import annotations

import base64
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, get_ident
from unittest.mock import Mock

import pymupdf
import pytest
from openpyxl import Workbook
from openpyxl.drawing.image import Image as Drawing
from PIL import Image

from backend.core.exceptions import AntaresBaseException
from backend.core.informes_ot import excel as excel_session
from backend.core.informes_ot import pdf
from backend.core.informes_ot.batch import run
from backend.core.informes_ot.excel import ExcelWorker
from backend.core.informes_ot.pdf_cache import PdfCache
from backend.core.jobs import Job
from backend.handlers.informes_ot import inspect, preview


class Disconnected(Exception):
    hresult = -2147023170


@pytest.fixture
def automation(monkeypatch: pytest.MonkeyPatch):
    pdf._worker.shutdown()
    monkeypatch.setattr(pdf, "_worker", ExcelWorker())
    monkeypatch.setattr(pdf, "_cache", PdfCache())
    monkeypatch.setattr(excel_session, "_window_pid", lambda hwnd: hwnd)
    monkeypatch.setattr(excel_session, "attach_kill_job", Mock())
    com = Mock(COMError=Disconnected)
    monkeypatch.setitem(sys.modules, "comtypes", com)
    monkeypatch.setitem(sys.modules, "comtypes.client", com.client)
    yield com
    pdf._worker.shutdown()


def _print(kind: int, target: str):
    assert kind == 0
    with pymupdf.open() as doc:
        for _ in range(3):
            doc.new_page()
        doc.save(target)


def _app(export=_print):
    app = Mock(Hwnd=2**32 - 1, Visible=False, UserControl=False)
    book = app.Workbooks.Open.return_value
    book.ExportAsFixedFormat.side_effect = export
    return app


@pytest.mark.parametrize("attr", ["existing", "Visible", "UserControl"])
def test_never_attaches_or_quits_an_interactive_excel(automation, attr):
    app = _app()
    if attr == "existing":
        app.Hwnd = excel_session.psutil.Process().pid
    else:
        setattr(app, attr, True)
    automation.client.CreateObject.return_value = app
    with pytest.raises(AntaresBaseException, match="privada"):
        pdf._worker.warm_up()
    pdf.close_excel()
    excel_session.attach_kill_job.assert_not_called()
    app.Quit.assert_not_called()


def test_excel_that_becomes_interactive_during_attachment_is_left_open(automation):
    app = _app()
    automation.client.CreateObject.return_value = app

    def attach(pid, *, verify_owner, include_children):
        app.UserControl = True
        verify_owner()

    excel_session.attach_kill_job.side_effect = attach
    with pytest.raises(AntaresBaseException, match="privada"):
        pdf._worker.warm_up()
    pdf.close_excel()
    app.Quit.assert_not_called()


def test_job_is_released_even_if_quit_fails(automation):
    app = _app()
    app.Quit.side_effect = Disconnected()
    automation.client.CreateObject.return_value = app
    pdf._worker.warm_up()
    attach = excel_session.attach_kill_job
    assert attach.call_args.args == (app.Hwnd,)
    assert attach.call_args.kwargs["include_children"] is False
    attach.return_value.assert_not_called()
    pdf.close_excel()
    pdf.close_excel()
    attach.return_value.assert_called_once_with()


def _convert(folder: Path, name: str):
    path = folder / f"{name}.xlsx"
    Workbook().save(path)
    with pdf.excel() as convert:
        convert(path, path.with_suffix(".pdf"))
    with pymupdf.open(path.with_suffix(".pdf")) as doc:
        assert len(doc) == 3


def test_disconnect_retries_the_same_report_without_reusing_partial_pdf(tmp_path: Path, automation):
    def fail(kind: int, target: str):
        Path(target).write_bytes(b"incomplete")
        raise Disconnected()

    def recover(kind: int, target: str):
        assert not Path(target).exists()
        _print(kind, target)

    first, second = _app(fail), _app(recover)
    first.Workbooks.Open.return_value.Close.side_effect = AttributeError("Close")
    first.Quit.side_effect = AttributeError("Quit")
    automation.client.CreateObject.side_effect = [first, second]
    _convert(tmp_path, "misma")
    _convert(tmp_path, "siguiente")
    assert automation.client.CreateObject.call_count == 2
    assert [Path(call.args[0]).stem for call in second.Workbooks.Open.call_args_list] == ["misma", "siguiente"]
    for app in (first, second):
        assert app.AutomationSecurity == 3 and app.EnableEvents is False
        assert all(call.args[1:] == (0, True) for call in app.Workbooks.Open.call_args_list)


def test_two_failures_are_visible_and_do_not_poison_the_next_order(tmp_path: Path, automation):
    automation.client.CreateObject.side_effect = [_app(Disconnected()), _app(Disconnected()), _app()]
    with pytest.raises(AntaresBaseException, match="Excel"):
        _convert(tmp_path, "fallida")
    assert automation.client.CreateObject.call_count == 2
    assert not (tmp_path / "fallida.pdf").exists()
    _convert(tmp_path, "otra")


def test_excel_start_failure_is_reported_once_per_batch_and_retried_next_time(tmp_path: Path, automation):
    automation.client.CreateObject.side_effect = [OSError("unavailable"), _app()]
    with pdf.excel() as convert:
        for name in ("primera", "segunda"):
            path = tmp_path / f"{name}.xlsx"
            Workbook().save(path)
            with pytest.raises(AntaresBaseException, match="iniciar Excel"):
                convert(path, path.with_suffix(".pdf"))
            assert not path.with_suffix(".pdf").exists()
    assert automation.client.CreateObject.call_count == 1
    _convert(tmp_path, "segunda")
    assert automation.client.CreateObject.call_count == 2


def test_bad_page_count_is_not_retried_or_published(tmp_path: Path, automation):
    def truncated(kind: int, target: str):
        with pymupdf.open() as doc:
            doc.new_page()
            doc.save(target)

    automation.client.CreateObject.return_value = _app(truncated)
    with pytest.raises(ValueError, match="en lugar de 3"):
        _convert(tmp_path, "corta")
    assert automation.client.CreateObject.call_count == 1
    assert not (tmp_path / "corta.pdf").exists()


def test_parallel_callers_share_one_excel_thread_and_close_after_idle(tmp_path: Path, automation, monkeypatch):
    threads = []
    closed = Event()

    def log_thread(*args):
        threads.append(get_ident())

    def close():
        log_thread()
        closed.set()

    app = _app()
    app.Quit.side_effect = close

    def open_book(*args):
        log_thread()
        return app.Workbooks.Open.return_value

    app.Workbooks.Open.side_effect = open_book
    automation.client.CreateObject.return_value = app
    automation.CoInitialize.side_effect = log_thread
    monkeypatch.setattr(pdf._worker, "idle_seconds", 0.3)
    with ThreadPoolExecutor(2) as callers:
        list(callers.map(lambda name: _convert(tmp_path, name), ("vista", "lote", "vista2")))
    assert closed.wait(3)
    assert automation.client.CreateObject.call_count == 1
    assert len(set(threads)) == 1 and app.Workbooks.Open.call_count == 3
    app.Quit.assert_called_once_with()
    _convert(tmp_path, "nueva")
    assert automation.client.CreateObject.call_count == 2


@pytest.fixture
def source(tmp_path: Path):
    template = tmp_path / "template.xlsx"
    book = Workbook()
    book.active.title = "CUADRO"
    book.active["A6"] = "SGIO"
    book.active["B6"] = "OT"
    book.active.append(["001", 1])
    sheet = book.create_sheet("INFORME 0001")
    sheet["F12"] = "=VLOOKUP(J5,CUADRO!A7:B8,2,0)"
    book.save(template)
    return template, book


def test_warmup_only_starts_excel_once_and_reuses_it_for_the_first_preview(automation, source):
    app = _app()
    automation.client.CreateObject.return_value = app
    pdf._worker.warm_up()
    pdf._worker.warm_up()
    automation.client.CreateObject.assert_called_once()
    app.Workbooks.Open.assert_not_called()
    template, _ = source
    params = {"template": str(template), "cuadro": str(template), "files": []}
    preview({**params, "items": inspect(params)["rows"]})
    automation.client.CreateObject.assert_called_once()
    app.Workbooks.Open.assert_called_once()
    pdf.close_excel()
    app.Quit.assert_called_once()


def test_export_releases_excel_before_reporting_success(tmp_path: Path, automation, source):
    template, _ = source
    app = _app()
    automation.client.CreateObject.return_value = app
    params = {"template": str(template), "cuadro": str(template), "files": []}
    rows = inspect(params)["rows"]
    preview({**params, "items": rows})
    params.update(items=rows, output_folder=str(tmp_path), format="pdf", mode="individual", zip=False)
    job = Job("prueba", "informes_ot", params=params)
    run(job)
    assert job.state.ok_count == 1 and not job.result["errors"]
    assert automation.client.CreateObject.call_count == 1
    app.Quit.assert_called_once_with()
    automation.CoUninitialize.assert_called_once_with()


def test_export_uses_preview_pdf_until_contents_change(tmp_path: Path, automation, source):
    template, book = source
    app = _app()
    automation.client.CreateObject.return_value = app
    params = {"template": str(template), "cuadro": str(template), "files": [], "pdf_preview": True}
    params["items"] = inspect(params)["rows"]
    first = preview(params)
    pdf.close_excel()
    assert preview(params)["pdf_base64"] == first["pdf_base64"]
    params.update(output_folder=str(tmp_path), format="pdf", mode="individual", zip=False)
    job = Job("cached", "informes_ot", params=params)
    run(job)
    (output,) = Path(job.result["folder"]).glob("*.pdf")
    assert output.read_bytes() == base64.b64decode(first["pdf_base64"])
    assert automation.client.CreateObject.call_count == app.Workbooks.Open.call_count == 1
    book["CUADRO"]["B7"] = 42
    book.save(template)
    params["items"] = inspect(params)["rows"]
    preview(params)
    assert app.Workbooks.Open.call_count == 2
    book["INFORME 0001"]["F8"] = "Otra empresa"
    book.save(template)
    preview(params)
    assert app.Workbooks.Open.call_count == 3


def test_pdf_rechecks_photo_bytes_and_order(tmp_path: Path, automation, monkeypatch):
    app = _app()
    automation.client.CreateObject.return_value = app
    monkeypatch.setattr(pdf, "restore_originals", lambda *_: False)
    path = tmp_path / "orden.xlsx"
    photos = [tmp_path / "a.png", tmp_path / "b.png"]
    for photo, color in zip(photos, ["green", "blue"], strict=True):
        Image.new("RGB", (10, 10), color).save(photo)
    for i, order in enumerate((photos, photos, photos[::-1], photos[::-1])):
        if i == 3:
            Image.new("RGB", (10, 10), "red").save(photos[0])
        book = Workbook()
        for n, photo in enumerate(order, 1):
            book.active.add_image(Drawing(photo), f"B{n}")
        book.save(path)
        with pdf.excel() as convert:
            convert(path, path.with_suffix(".pdf"))
        assert app.Workbooks.Open.call_count == [1, 1, 2, 3][i]


def test_pdf_cache_evicts_by_bytes_and_excludes_print_time_fields(tmp_path: Path):
    cache = PdfCache(limit=2)
    printed = []
    book = Workbook()
    output = tmp_path / "informe.pdf"

    def convert(path: Path, target: Path):
        printed.append(path.stem)
        target.write_bytes(path.stem.encode())

    for name in ["a", "b", "a", "c", "b", "abc", "abc"]:
        path = tmp_path / f"{name}.xlsx"
        book.save(path)
        cache.render(path, output, convert)
        assert output.read_bytes() == name.encode()
    assert printed == ["a", "b", "c", "b", "abc", "abc"]
    path = tmp_path / "d.xlsx"
    book.active.oddFooter.right.text = "&D &T"
    book.save(path)
    for _ in range(2):
        cache.render(path, output, convert)
    assert len(printed) == 8


def test_preview_reuses_only_unchanged_templates(source, automation, monkeypatch):
    from backend.core.informes_ot import workbook

    template, book = source
    params = {"template": str(template), "cuadro": str(template), "files": []}
    reader = Mock(wraps=workbook.load_workbook)
    monkeypatch.setattr(workbook, "load_workbook", reader)
    automation.client.CreateObject.return_value = _app()
    rows = inspect(params)["rows"]
    preview({**params, "items": rows})
    preview({**params, "items": rows})
    assert sum(call.kwargs.get("keep_links") is False for call in reader.call_args_list) == 1
    book["INFORME 0001"]["F12"] = None
    book.save(template)
    with pytest.raises(ValueError, match="BUSCARV"):
        preview({**params, "items": rows})
