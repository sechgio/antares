from __future__ import annotations

import sys
from datetime import date
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import pymupdf
import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.worksheet.pagebreak import Break
from PIL import Image

from backend.core.informes_ot.batch import archive, run
from backend.core.informes_ot.cuadro import check_nis, read, review
from backend.core.informes_ot.pdf import excel
from backend.core.informes_ot.workbook import Template
from backend.core.jobs import Job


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


def test_review(lot: Job):
    rows = lot.params["items"]
    assert len(rows) == 3
    assert rows[0]["photos"] == [1, 0, 2]
    assert not rows[1]["photos"]
    assert all("OT duplicada" in r["notes"] for r in rows[1:])
    assert rows[0]["values"]["Fecha"] == "14/05/2026"
    assert check_nis("0123456", "0123457") == ["NIS no coincide"]
    assert not check_nis("0123456", "0123456")
    assert check_nis("123456") and check_nis("12345678")


def test_excel_and_archive(lot: Job, tmp_path: Path):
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
    for img, ratio in zip(sheet._images, [0.75, 4 / 3, 4 / 3], strict=True):
        assert img.width == 1200 and img.width / img.height == pytest.approx(ratio)
        assert img.anchor.ext.cx / img.anchor.ext.cy == pytest.approx(ratio, rel=0.001)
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


def test_failed_photo_and_cancel(lot: Job, tmp_path: Path):
    Path(lot.params["files"][0]).write_bytes(b"not a JPEG")
    run(lot)
    assert lot.state.ok_count == 2 and lot.state.err_count == 1
    assert "OT 10" in lot.result["errors"][0]
    lot.state.cancel_requested = True
    run(lot)
    assert lot.result["cancelled"] and len(list(tmp_path.glob("Informes OT *"))) == 1


@pytest.mark.skipif(sys.platform != "win32", reason="Excel de escritorio")
def test_pdf(lot: Job, tmp_path: Path):
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, r"Excel.Application\CLSID"):
            pass
    except FileNotFoundError:
        pytest.skip("Excel no instalado")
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
        assert len(boxes) == 3
        assert all(not a.intersects(b) for i, a in enumerate(boxes) for b in boxes[i + 1 :])
        assert max(b.y1 for b in boxes) < doc[2].search_for("10. ANEXO")[0].y0
