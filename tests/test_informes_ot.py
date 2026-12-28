from __future__ import annotations

import base64
import subprocess
import sys
from contextlib import nullcontext
from datetime import date
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import psutil
import pymupdf
import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.worksheet.pagebreak import Break
from PIL import Image

from backend.core.informes_ot.batch import archive, run
from backend.core.informes_ot.cuadro import check_nis, read, review
from backend.core.informes_ot.pdf import excel
from backend.core.informes_ot.photos import prepare
from backend.core.informes_ot.workbook import Template
from backend.core.jobs import Job
from backend.handlers.informes_ot import preview


@pytest.fixture
def lot(tmp_path: Path) -> Job:
    book = Workbook()
    cuadro = book.active
    cuadro.title = "CUADRO"
    for i, name in enumerate(["OT", "Informe OT N°", "SGIO", "Fecha de ejecución", "NIS", "DIAM."], 1):
        cuadro.cell(6, i, name)
    for n, ot in enumerate((10, 2, 2, 99)):
        cuadro.append([ot, 4 - n, str(100 + n), date(2026, 5, 14), "0123456", 8])
    cuadro.row_dimensions[10].hidden = True
    cuadro["G11"] = "fuera del cuadro"
    sheet = book.create_sheet("INFORME 0001")
    sheet["J5"] = "=N4"
    sheet["J4"] = "=+VLOOKUP($J$5,CUADRO!A7:F52,2,0)"
    sheet["F35"] = "=+VLOOKUP($J$5,CUADRO!C7:F52,4,0)"
    sheet["I86"] = "=+VLOOKUP($J$5,CUADRO!C7:F52,2,0)"
    sheet["C47"] = '="Diámetro " & TEXT(F35, "0.00")'
    sheet["C64"] = "9. REGISTRO FOTOGRÁFICO"
    sheet["C80"] = "10. ANEXO"
    sheet["C92"] = "SEDAPAL"
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    for i in (28, 62):
        sheet.row_breaks.append(Break(id=i))
    path = tmp_path / "plantilla.xlsx"
    book.save(path)
    folder = tmp_path / "Día 1" / "TRAMO 2"
    folder.mkdir(parents=True)
    images = []
    for n in (2, 1, 3):
        photo = folder / f"100_{n}.jpg"
        Image.new("RGB", (1500, 2000) if n == 1 else (1600, 1200), "green").save(photo)
        images.append(str(photo))
    rows = review(read(path), images)
    return Job(
        "lote",
        "informes_ot",
        params={
            "template": str(path),
            "cuadro": str(path),
            "files": images,
            "items": rows,
            "format": "xlsx",
            "mode": "both",
            "zip": False,
            "limit": 24,
            "output_folder": str(tmp_path),
        },
    )


def test_check_nis():
    assert check_nis("0123456", "0123457") == ["NIS no coincide"]
    assert not check_nis("0123456", "0123456")
    assert check_nis("123456") and check_nis("12345678")


def test_folder_uses_detail_id_and_never_guesses_missing_or_duplicate_ids(tmp_path: Path):
    book = Workbook()
    book.active.title = "Resumen"
    detail = book.create_sheet("Detalle")
    detail.append([" ID ", "OT", "SGIO", "NIS"])
    for key in [7, "a_b", "X", "x", None, "07", "alpha"]:
        detail.append([key, 7, "100", "0123456"])
    detail["A2"].number_format = "0000"
    path = tmp_path / "cuadro.xlsx"
    book.save(path)
    files = [
        "0007_10.jpg", "0007_2.PNG", "100_1.jpg", "A_B_1.jpeg", "X_1.jpg",
        "0007.jpg", "07_1.jpg", "alpha (2).png", "alpha-1.jpg", "00070_1.jpg",
    ]
    records = read(path)
    rows = review(records, files)
    assert rows[0]["values"]["ID"] == "0007"
    assert rows[0]["photos"] == [5, 1, 0]
    assert rows[1]["photos"] == [3]
    assert rows[5]["photos"] == [6]
    assert rows[6]["photos"] == [8, 7]
    for row in rows[2:4]:
        assert "ID duplicado" in row["notes"] and not row["photos"]
    assert "ID vacío" in rows[4]["notes"] and not rows[4]["photos"]
    detail["A2"] = "other"
    book.save(path)
    assert read(path)[0].revision() != records[0].revision()


def test_original_pixels_and_orientation(tmp_path: Path):
    png = tmp_path / "original.png"
    Image.new("RGBA", (1900, 640), (1, 2, 3, 111)).save(png)
    assert prepare(png).ref.getvalue() == png.read_bytes()
    jpeg = tmp_path / "rotada.jpg"
    metadata = Image.Exif()
    metadata[274] = 6
    Image.new("RGB", (1700, 900), "orange").save(jpeg, exif=metadata)
    before = jpeg.read_bytes()
    with Image.open(prepare(jpeg).ref) as photo, Image.open(jpeg) as original:
        assert photo.size == (900, 1700)
        assert photo.tobytes() == original.transpose(Image.Transpose.ROTATE_270).tobytes()
    assert jpeg.read_bytes() == before


def test_review_excel_and_archive(lot: Job, tmp_path: Path):
    rows = lot.params["items"]
    assert len(rows) == 3
    assert rows[0]["photos"] == [1, 0, 2]
    assert not rows[1]["photos"]
    assert all("OT duplicada" in r["notes"] for r in rows[1:])
    assert rows[0]["values"]["Fecha"] == "14/05/2026"

    run(lot)
    assert lot.result and not lot.result["errors"] and not lot.result["differences"]
    folder = Path(lot.result["folder"])
    book = load_workbook(folder / "Consolidado.xlsx")
    assert book.sheetnames == ["INFORME 0002", "INFORME 0003", "INFORME 0004"]
    assert book.worksheets[0]["C71"].value == "SIN REGISTRO FOTOGRÁFICO"
    assert "SIN REGISTRO" not in str(book.worksheets[2]["C71"].value)
    path = folder / "INFORME 0004 - SGIO 100.xlsx"
    single = load_workbook(path)
    assert len(single.worksheets) == 1
    sheet = single.active
    assert sheet["J3"].number_format == "dd/mm/yyyy"
    assert sheet["C47"].value == "Diámetro 8.00"
    assert all(c.data_type != "f" and "#REF!" not in str(c.value) for row in sheet for c in row)
    assert len(sheet._images) == 3
    originals = [Path(lot.params["files"][i]) for i in lot.params["items"][0]["photos"]]
    for img, original in zip(sheet._images, originals, strict=True):
        with Image.open(original) as photo:
            assert (img.width, img.height) == photo.size
            ratio = photo.width / photo.height
        assert img.ref.getvalue() == original.read_bytes()
        assert img.anchor.ext.cx / img.anchor.ext.cy == pytest.approx(ratio, rel=0.001)
    assert [i.ref.getvalue() for i in book.worksheets[2]._images] == [p.read_bytes() for p in originals]
    assert "I86,Fecha,14/05/2026,14/05/2026,OK" in (folder / "verificacion.csv").read_text(encoding="utf8")
    archive([path], tmp_path, 4096)
    chunks = sorted(tmp_path.glob("Informes.zip.*"))
    assert len(chunks) > 1 and max(p.stat().st_size for p in chunks) <= 4096
    with ZipFile(BytesIO(b"".join(p.read_bytes() for p in chunks))) as zipfile:
        assert zipfile.read(path.name) == path.read_bytes()


def test_changed_source_does_not_attach_photos_to_another_sgio(lot: Job):
    path = Path(lot.params["cuadro"])
    book = load_workbook(path)
    book["CUADRO"]["C7"] = "999"
    book.save(path)
    with pytest.raises(ValueError, match="cuadro cambió"):
        run(lot)


def test_missing_report_column_identifies_exports_by_sgio_without_inventing_a_number(lot: Job, tmp_path: Path):
    source = tmp_path / "resumen.xlsx"
    book = Workbook()
    book.active.append(["OT", "SGIO"])
    book.active.append([5, "001"])
    book.active.append([5, "002"])
    book.save(source)
    lot.params.update(cuadro=str(source), files=[], items=review(read(source), []))
    run(lot)
    assert not lot.result["errors"] and not lot.result["differences"]
    folder = Path(lot.result["folder"])
    sheets = load_workbook(folder / "Consolidado.xlsx").worksheets
    assert [s.title for s in sheets] == ["INFORME SGIO 001", "INFORME SGIO 002"]
    for sheet in sheets:
        individual = load_workbook(folder / f"{sheet.title}.xlsx").active
        assert individual["J5"].value == sheet["J5"].value == sheet.title[-3:]
        assert individual["J4"].value is None and sheet["J4"].value is None


def test_template_keeps_rich_text_and_excel_lookup_results(lot: Job):
    source = Path(lot.params["template"])
    book = load_workbook(source)
    data = book["CUADRO"]
    data["H6"] = "Cant. conexiones"
    data["H7"] = 3
    data["F7"] = 8.125
    sheet = book["INFORME 0001"]
    sheet["D22"] = CellRichText(
        TextBlock(InlineFont(rFont="Wingdings"), "\uf0fc"),
        TextBlock(InlineFont(rFont="Arial"), " Texto original"),
    )
    sheet["F40"] = "=+VLOOKUP($J$5,CUADRO!C7:H52,6,0)"
    sheet["D54"] = '="A & B: " & F40 & " conexiones"'
    sheet["J3"].number_format = "dd mmmm yyyy"
    sheet.oddFooter.right.text = "Hoja &P"
    sheet.page_setup.scale = 90
    book.save(source)
    rows = review(read(source), lot.params["files"])
    assert "Conexiones" in rows[1]["missing"] and rows[1]["values"]["Conexiones"] == ""
    lot.params["items"] = rows
    run(lot)
    assert lot.result and not lot.result["errors"] and not lot.result["differences"]
    folder = Path(lot.result["folder"])
    for name in ["INFORME 0004 - SGIO 100.xlsx", "Consolidado.xlsx"]:
        for result in load_workbook(folder / name, rich_text=True):
            text = result["D22"].value
            assert str(text) == "\uf0fc Texto original"
            assert [run.font.rFont for run in text] == ["Wingdings", "Arial"]
            assert result.oddFooter.right.text == "Hoja &P"
            assert result.page_setup.scale == 90
            assert result["J3"].number_format == "dd mmmm yyyy"
            count = 3 if result.title == "INFORME 0004" else 0
            assert result["F40"].value == count
            assert result["D54"].value == f"A & B: {count} conexiones"
            if count:
                assert result["C47"].value == "Diámetro 8.13"


def test_failed_photo_and_cancel(lot: Job, tmp_path: Path):
    Path(lot.params["files"][0]).write_bytes(b"not a JPEG")
    run(lot)
    assert lot.state.ok_count == 2 and lot.state.err_count == 1
    assert "OT 10" in lot.result["errors"][0]
    lot.state.cancel_requested = True
    run(lot)
    assert lot.result["cancelled"] and len(list(tmp_path.glob("Informes OT *"))) == 1


def test_preview_pages_and_live_export(lot: Job, monkeypatch: pytest.MonkeyPatch):
    conversions = []
    events = []

    def convert(path: Path, pdf: Path):
        conversions.append(path.name)
        with pymupdf.open() as doc:
            for n in range(1, 4):
                doc.new_page(width=120, height=120).insert_text((10, 50), str(n))
            doc.save(pdf)

    monkeypatch.setattr("backend.handlers.informes_ot.excel", lambda: nullcontext(convert))
    monkeypatch.setattr("backend.core.informes_ot.batch.excel", lambda: nullcontext(convert))
    monkeypatch.setattr("backend.core.informes_ot.batch.send_notification", lambda *args: events.append(args))
    legacy = preview(lot.params)
    assert list(legacy) == ["image"] and legacy["image"].startswith("data:image/png;base64,")
    full = preview({**lot.params, "full_document": True})
    assert full["image"] == legacy["image"]
    assert len(set([*full["first_pages"], full["image"]])) == 3
    assert "pdf_base64" not in full
    vector = preview({**lot.params, "full_document": True, "pdf_preview": True})
    with pymupdf.open(stream=base64.b64decode(vector["pdf_base64"]), filetype="pdf") as document:
        assert [page.get_text().strip() for page in document] == ["1", "2", "3"]
    conversions.clear()
    lot.params["format"] = "both"
    lot.params["live_preview"] = True
    run(lot)
    assert len(conversions) == 3
    assert [method for method, _ in events] == ["job.lote.preview"] * 3
    assert [event["row"] for _, event in events] == [9, 8, 7]
    for _, event in events:
        assert "pdf_base64" not in event
        assert len(set(event["pages"])) == 3
        for image in event["pages"]:
            Image.open(BytesIO(base64.b64decode(image.split(",")[1]))).verify()
    assert lot.result and set(lot.result) == {"errors", "folder", "differences"}
    events.clear()
    conversions.clear()
    lot.params["pdf_preview"] = True
    run(lot)
    assert len(conversions) == len(events) == 3
    folder = Path(lot.result["folder"])
    for name, (_, event) in zip(conversions, events, strict=True):
        assert base64.b64decode(event["pdf_base64"]) == (folder / name).with_suffix(".pdf").read_bytes()
    events.clear()
    with monkeypatch.context() as patch:
        patch.setattr("backend.ipc_protocol._MAX_PAYLOAD_SIZE", 1024)
        run(lot)
        assert len(events) == 3
        assert all("supera el tamaño" in event["error"] and "pdf_base64" not in event for _, event in events)
        assert len(list(Path(lot.result["folder"]).glob("INFORME *.pdf"))) == 3
    events.clear()
    lot.params.pop("live_preview")
    run(lot)
    assert not events


def test_preview_failure_preserves_xlsx(lot: Job, monkeypatch: pytest.MonkeyPatch):
    events = []

    def unavailable():
        raise RuntimeError("Excel no disponible")

    monkeypatch.setattr("backend.core.informes_ot.batch.excel", unavailable)
    monkeypatch.setattr("backend.core.informes_ot.batch.send_notification", lambda *args: events.append(args))
    lot.params["live_preview"] = True
    run(lot)
    assert lot.result and not lot.result["errors"] and lot.state.ok_count == 3
    assert not list(Path(lot.result["folder"]).glob("*.pdf"))
    assert "Excel no disponible" in events[0][1]["error"]
    lot.params["format"] = "pdf"
    with pytest.raises(RuntimeError, match="Excel no disponible"):
        run(lot)


@pytest.fixture
def desktop_excel():
    if sys.platform != "win32":
        pytest.skip("Excel de escritorio")
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, r"Excel.Application\CLSID"):
            pass
    except FileNotFoundError:
        pytest.skip("Excel no instalado")


@pytest.mark.usefixtures("desktop_excel")
def test_abrupt_backend_exit_releases_only_its_excel():
    script = """
import ctypes, os, psutil
from ctypes import wintypes
import comtypes.client
from backend.core.informes_ot.excel import worker

create = comtypes.client.CreateObject
def capture(*args, **kwargs):
    app = create(*args, **kwargs)
    pid = wintypes.DWORD()
    ctypes.windll.user32.GetWindowThreadProcessId(app.Hwnd, ctypes.byref(pid))
    print(pid.value, psutil.Process(pid.value).create_time(), flush=True)
    return app

comtypes.client.CreateObject = capture
worker.warm_up()
os._exit(0)
"""
    existing = set(psutil.pids())
    result = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, check=True, timeout=30)
    pid, started = result.stdout.strip().split()
    assert int(pid) not in existing
    try:
        proc = psutil.Process(int(pid))
        if proc.create_time() != float(started):
            return
        assert proc.name().lower() == "excel.exe"
        try:
            proc.wait(timeout=3)
        except psutil.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)
            pytest.fail("La instancia privada de Excel sobrevivió al cierre del backend")
    except psutil.NoSuchProcess:
        return


@pytest.mark.usefixtures("desktop_excel")
def test_live_xlsx_only(lot: Job, monkeypatch: pytest.MonkeyPatch):
    events = []
    monkeypatch.setattr("backend.core.informes_ot.batch.send_notification", lambda *args: events.append(args))
    lot.params["live_preview"] = True
    run(lot)
    assert lot.result and not lot.result["errors"] and not lot.result["differences"]
    assert [event["row"] for _, event in events] == [9, 8, 7]
    for _, event in events:
        assert len(event["pages"]) == 3
        for src in event["pages"]:
            assert src.startswith("data:image/jpeg;base64,")
            with Image.open(BytesIO(base64.b64decode(src.split(",")[1]))) as image:
                assert image.width / image.height == pytest.approx(210 / 297, abs=0.002)
    files = list(Path(lot.result["folder"]).iterdir())
    assert len(files) == 5
    assert {file.suffix for file in files} == {".xlsx", ".csv"}


@pytest.mark.usefixtures("desktop_excel")
def test_pdf(lot: Job, tmp_path: Path):
    source = Path(lot.params["template"])
    path = tmp_path / "ot.xlsx"
    Template(source).make(read(source)[0], list(map(Path, lot.params["files"])), path)
    pdf = path.with_suffix(".pdf")
    with excel() as convert:
        convert(path, pdf)
    with pymupdf.open(pdf) as doc:
        assert len(doc) == 3
        for i, page in enumerate(doc, 1):
            assert f"pág. {i}" in page.get_text()
        assert "SEDAPAL" in doc[2].get_text()
        boxes = [pymupdf.Rect(i["bbox"]) for i in doc[2].get_image_info()]
        embedded = [doc.extract_image(i["xref"])["image"] for i in doc[2].get_image_info(xrefs=True)]
        assert sorted(embedded) == sorted(Path(f).read_bytes() for f in lot.params["files"])
        assert len(boxes) == 3
        assert {image[0] for image in doc[2].get_images()} == {i["xref"] for i in doc[2].get_image_info(xrefs=True)}
        assert all(not a.intersects(b) for i, a in enumerate(boxes) for b in boxes[i + 1 :])
        assert max(b.y1 for b in boxes) < doc[2].search_for("10. ANEXO")[0].y0
