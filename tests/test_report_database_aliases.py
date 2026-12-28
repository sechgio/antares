import json

import pytest

from backend.core.exceptions import DatabaseError
from backend.core.fichas_tecnicas.database import FichasTecnicasDB
from backend.core.fichas_tecnicas.models import create_empty_ficha
from backend.core.informes_v2.database import InformesV2DB
from backend.core.informes_v2.models import create_empty_report as create_informe
from backend.core.technical_reports.database import TechnicalReportsDB
from backend.core.technical_reports.models import create_empty_report as create_technical


@pytest.mark.parametrize(("store", "filename"), [
    (FichasTecnicasDB, "fichas_tecnicas.json"),
    (TechnicalReportsDB, "technical_reports.json"),
])
def test_corrupt_json_is_preserved_and_backed_up(tmp_path, store, filename) -> None:
    path = tmp_path / filename
    original = b'{"broken": '
    path.write_bytes(original)

    with pytest.raises(DatabaseError, match="corrupto"):
        store(path)

    assert path.read_bytes() == original
    (backup,) = tmp_path.glob(f"{filename}.corrupt.*.bak")
    assert backup.read_bytes() == original


@pytest.mark.parametrize(("store", "factory", "report_id", "field"), [
    (InformesV2DB, create_informe, "IV2-0001", "estacion"),
    (TechnicalReportsDB, create_technical, "RPT-0001", "cs"),
])
def test_report_write_results_are_detached(tmp_path, store, factory, report_id, field) -> None:
    db = store(tmp_path / "reports.json")
    created = db.create(factory(1))
    created["header"][field] = "MUTATED"
    assert db.get(report_id)["header"][field] == ""

    payload = db.get(report_id)
    payload["header"][field] = "UPDATED"
    updated = db.update(report_id, payload)
    updated["header"][field] = "MUTATED AGAIN"
    assert db.get(report_id)["header"][field] == "UPDATED"

    replaced, deleted = db.replace_all_counted([factory(1)])
    assert deleted == 1
    replaced[0]["header"][field] = "MUTATED REPLACEMENT"
    assert db.get(report_id)["header"][field] == ""


def test_technical_load_normalizes_volume_and_returns_detached_rows(tmp_path) -> None:
    path = tmp_path / "technical.json"
    raw = create_technical(1)
    raw["header"]["volumen"] = "not-a-number"
    path.write_text(json.dumps({raw["id"]: raw}), encoding="utf-8")

    db = TechnicalReportsDB(path)
    listed = db.get_all()
    assert listed[0]["header"]["volumen"] == 0
    listed[0]["header"]["volumen"] = 42
    assert db.get("RPT-0001")["header"]["volumen"] == 0


def test_ficha_load_normalizes_satisfaccion_and_desinfeccion(tmp_path) -> None:
    path = tmp_path / "fichas.json"
    raw = create_empty_ficha(1)
    raw["satisfaccion"] = "no-existe"
    raw["servicio"]["desinfeccion"] = "SI"
    path.write_text(json.dumps({raw["id"]: raw}), encoding="utf-8")

    db = FichasTecnicasDB(path)

    got = db.get(raw["id"])
    assert got is not None
    assert got["satisfaccion"] == ""
    assert got["servicio"]["desinfeccion"] is True
    assert db.get_all()[0]["servicio"]["desinfeccion"] is True
