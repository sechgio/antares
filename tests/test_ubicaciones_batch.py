from __future__ import annotations

import base64
from pathlib import Path

import fitz
import pytest
from openpyxl import Workbook

from backend.core.exceptions import ValidationError
from backend.core.ipc_catalog import validate_params_schema
from backend.core.ubicaciones import batch
from backend.handlers import ubicaciones


def _write_xlsx(path: Path, *, middle: object = "sin latitud", first: str = "A1") -> None:
    book = Workbook()
    sheet = book.active
    assert sheet is not None
    sheet.title = "Consulta"
    sheet.append(["codigo", "direccion", "latitud", "longitud"])
    sheet.append([first, "Calle uno", -12, -77])
    sheet.append(["B2", "Calle dos", middle, -77])
    sheet.append(["C3", "Calle tres", -12, -77])
    book.save(path)


def _select(rows: list[dict], *, only_pending: bool = False) -> list[dict]:
    return [
        {
            **{key: row[key] for key in ("sheet", "row", "codeId", "fingerprint")},
            "selected": not only_pending or row["state"] != "written",
        }
        for row in rows
    ]


def test_review_generate_retry_and_open_does_not_touch_original(monkeypatch, tmp_path: Path) -> None:
    source = tmp_path / "original.xlsx"
    corrected = tmp_path / "corregido.xlsx"
    destination = tmp_path / "pdf"
    _write_xlsx(source)
    _write_xlsx(corrected, middle=-12)
    originals = source.read_bytes(), corrected.read_bytes()
    rendered: list[str] = []

    def render(data, name, _format, *, overwrite, **_kwargs):
        assert overwrite is False
        assert not Path(name).exists()
        rendered.append(data["cod_componente"])
        with fitz.open() as doc:
            doc.new_page().insert_text((72, 72), data["cod_componente"])
            doc.save(name)

    monkeypatch.setattr(ubicaciones, "generar_imagen_ubicacion", render)
    preflight = {"excelPath": str(source), "outputDir": str(destination), "batch": {"action": "review"}}
    assert validate_params_schema("generar_ubicaciones", preflight) is None
    reviewed = ubicaciones.handle_generar_ubicaciones(preflight)
    assert [(row["sheet"], row["row"], row["state"]) for row in reviewed["batchRows"]] == [
        ("Consulta", 2, "ready"), ("Consulta", 3, "omitted"), ("Consulta", 4, "ready"),
    ]
    assert not destination.exists()
    assert not rendered

    initial = {**preflight, "batch": {
        "action": "generate", "revision": reviewed["batchRevision"], "rows": _select(reviewed["batchRows"]),
    }}
    assert validate_params_schema("generar_ubicaciones", initial) is None
    with pytest.raises(ValidationError, match="Excel cambió"):
        ubicaciones.handle_generar_ubicaciones({**initial, "excelPath": str(corrected)})
    assert not destination.exists()

    result = ubicaciones.handle_generar_ubicaciones(initial)
    assert result["generados"] == 2
    assert result["omitidasSinCoordenadas"] == 1
    assert [row["state"] for row in result["batchRows"]] == ["written", "omitted", "written"]
    generated = {file.name: (file.read_bytes(), file.stat().st_mtime_ns) for file in destination.iterdir()}

    retry = {**preflight, "excelPath": str(corrected), "batch": {
        "action": "retry", "rows": _select(result["batchRows"], only_pending=True),
    }}
    rerun = ubicaciones.handle_generar_ubicaciones(retry)
    assert [(row["row"], row["state"]) for row in rerun["batchRows"]] == [(3, "written")]
    assert rendered == ["A1", "C3", "B2"]
    for name, receipt in generated.items():
        previous = destination / name
        assert (previous.read_bytes(), previous.stat().st_mtime_ns) == receipt
    assert (source.read_bytes(), corrected.read_bytes()) == originals

    row = rerun["batchRows"][0]
    open_request = {"outputDir": str(destination), "batch": {"action": "open", "pdfReceipt": row["pdfReceipt"]}}
    opened = ubicaciones.handle_generar_ubicaciones(open_request)
    assert base64.b64decode(opened["pdfBase64"]) == (destination / row["filename"]).read_bytes()
    with pytest.raises(ValidationError):
        ubicaciones.handle_generar_ubicaciones({**open_request, "outputDir": str(tmp_path)})
    with pytest.raises(ValidationError):
        ubicaciones.handle_generar_ubicaciones(
            {**open_request, "batch": {"action": "open", "pdfReceipt": str(source)}},
        )
    with (destination / row["filename"]).open("ab") as altered:
        altered.write(b"changed")
    with pytest.raises(ValidationError, match="cambió"):
        ubicaciones.handle_generar_ubicaciones(open_request)

    edited = tmp_path / "cambio-otra-fila.xlsx"
    _write_xlsx(edited, middle=-12, first="OTRO")
    with pytest.raises(ValidationError, match="identidad"):
        ubicaciones.handle_generar_ubicaciones({**retry, "excelPath": str(edited)})
    assert rendered == ["A1", "C3", "B2"]


def test_consolidated_points_to_committed_pages_without_replacing_existing_pdf(monkeypatch, tmp_path: Path) -> None:
    source = tmp_path / "original.xlsx"
    destination = tmp_path / "pdf"
    destination.mkdir()
    prior = destination / "ubicaciones_consolidado.pdf"
    prior.write_bytes(b"original")
    _write_xlsx(source)

    def render(data, name, _format, **_kwargs):
        with fitz.open() as doc:
            doc.new_page().insert_text((72, 72), data["cod_componente"])
            doc.save(name)

    monkeypatch.setattr(ubicaciones, "generar_imagen_ubicacion", render)
    base = {"excelPath": str(source), "outputDir": str(destination), "consolidado": True}
    review = ubicaciones.handle_generar_ubicaciones({**base, "batch": {"action": "review"}})
    assert review["batchHeaders"] == ["codigo", "direccion", "latitud", "longitud"]
    result = ubicaciones.handle_generar_ubicaciones({**base, "batch": {
        "action": "generate", "revision": review["batchRevision"], "rows": _select(review["batchRows"]),
    }})
    rows = result["batchRows"]
    assert [row["page"] for row in rows] == [1, None, 2]
    assert rows[0]["pdfReceipt"] == rows[2]["pdfReceipt"]
    assert rows[0]["filename"] == rows[2]["filename"] == Path(result["consolidatedPath"]).name
    assert prior.read_bytes() == b"original"
    with fitz.open(result["consolidatedPath"]) as actual:
        assert [page.get_text().strip() for page in actual] == ["A1", "C3"]
    with pytest.raises(ValidationError, match="individuales"):
        ubicaciones.handle_generar_ubicaciones({**base, "batch": {
            "action": "retry", "rows": _select(rows, only_pending=True),
        }})
    assert prior.read_bytes() == b"original"


def test_preflight_limits_manifest_without_disabling_legacy(monkeypatch, tmp_path: Path) -> None:
    source = tmp_path / "original.xlsx"
    destination = tmp_path / "pdf"
    _write_xlsx(source)
    monkeypatch.setattr(ubicaciones, "MAX_BATCH_ROWS", 2)
    base = {"excelPath": str(source), "outputDir": str(destination)}
    with pytest.raises(ValidationError, match="hasta 2 filas"):
        ubicaciones.handle_generar_ubicaciones({**base, "batch": {"action": "review"}})
    assert not destination.exists()
    monkeypatch.setattr(ubicaciones, "generar_imagen_ubicacion", lambda *args, **kwargs: None)
    assert ubicaciones.handle_generar_ubicaciones(base)["generados"] == 2


def test_receipts_survive_a_full_batch_and_expire_oldest(monkeypatch, tmp_path: Path) -> None:
    pdf = tmp_path / "a.pdf"
    pdf.write_bytes(b"%PDF-1.4")
    monkeypatch.setattr(batch, "_pdf_receipts", batch._pdf_receipts.copy())
    first = batch.register_pdf(pdf)
    record = batch._pdf_receipts[first]
    for index in range(batch.MAX_BATCH_ROWS - 2):
        batch._pdf_receipts[str(index)] = record
    last = batch.register_pdf(pdf)
    assert batch.open_pdf(str(tmp_path), first)["filename"] == pdf.name
    batch.register_pdf(pdf)
    with pytest.raises(ValidationError, match="caducó"):
        batch.open_pdf(str(tmp_path), first)
    assert batch.open_pdf(str(tmp_path), last)["filename"] == pdf.name


def test_unavailable_preview_preserves_written_state_and_explains_why(monkeypatch, tmp_path: Path) -> None:
    rows = [batch.make_row("Consulta", n, {"cod_componente": n}, "written") for n in range(2)]
    pdf = tmp_path / "lote.pdf"
    batch.attach_pdf_receipt(rows[0], pdf)
    assert rows[0].reason and "carpeta de salida" in rows[0].reason
    pdf.write_bytes(b"%PDF-1.4")
    monkeypatch.setattr(batch, "_MAX_OPEN_BYTES", 1)
    batch.attach_consolidated(rows, str(pdf))
    for row in rows:
        assert row.state == "written" and row.filename == pdf.name and row.pdfReceipt is None
        assert row.reason and "límite" in row.reason
    monkeypatch.setattr(batch, "_MAX_OPEN_BYTES", 100)
    batch.attach_consolidated(rows, str(pdf))
    assert all(row.pdfReceipt and row.reason is None for row in rows)
