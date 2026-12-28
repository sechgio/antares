from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from complexity_ratchet import (
    NEW_FUNCTION_MAX,
    Violation,
    dump_baseline,
    evaluate,
    load_baseline,
    measure,
    raised_ceilings,
    run,
)


def _write(root: Path, rel: str, source: str) -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source, encoding="utf-8")


def _simple(root: Path) -> None:
    _write(root, "backend/core/mod.py", "def ready(value):\n    return value\n")


def _branched(root: Path, branches: int) -> None:
    body = "\n".join(f"    if value == {index}:\n        return {index}" for index in range(branches))
    _write(root, "backend/core/hot.py", f"def hot(value):\n{body}\n    return -1\n")


def test_solo_las_funciones_nuevas_sobre_el_limite_disparan(tmp_path: Path) -> None:
    _simple(tmp_path)
    _branched(tmp_path, 49)
    current = measure(tmp_path)
    assert current == {"backend/core/mod.py::ready": [1], "backend/core/hot.py::hot": [50]}
    assert evaluate(current, {}) == []

    _branched(tmp_path, 50)
    assert evaluate(measure(tmp_path), {}) == [Violation("new", "backend/core/hot.py::hot", 51, 50)]


def test_solo_subir_la_complejidad_existente_dispara() -> None:
    baseline = {"backend/core/hot.py::hot": [3]}
    higher = {"backend/core/hot.py::hot": [8]}
    lower = {"backend/core/hot.py::hot": [2]}
    expected = [Violation("regression", "backend/core/hot.py::hot", 8, 3)]
    assert evaluate(higher, baseline) == expected
    assert evaluate(lower, baseline) == []
    assert raised_ceilings(higher, baseline) == expected
    assert raised_ceilings(lower, baseline) == []


def test_homonimos_se_emparejan_por_ccn() -> None:
    baseline = {"a.py::f": [8, 3]}
    assert evaluate({"a.py::f": [8, 2]}, baseline) == []
    assert evaluate({"a.py::f": [9, 2]}, baseline) == [Violation("regression", "a.py::f", 9, 8)]
    assert evaluate({}, {"a.py::gone": [90]}) == []


@pytest.mark.parametrize("ccn", [40, 51])
def test_homonimo_nuevo_respeta_su_propio_techo(tmp_path: Path, ccn: int) -> None:
    source = "class Existing { f(value: number) { return value; } }"
    _write(tmp_path, "a.ts", source)
    baseline = measure(tmp_path)
    assert baseline == {"a.ts::f": [1]}
    branches = "\n".join(f"if (value === {index}) return {index};" for index in range(ccn - 1))
    _write(tmp_path, "a.ts", source + f"\nclass Added {{ f(value: number) {{\n{branches}\nreturn -1;\n}} }}")
    current = measure(tmp_path)
    assert current == {"a.ts::f": [ccn, 1]}
    expected = [Violation("new", "a.ts::f", ccn, NEW_FUNCTION_MAX)] if ccn > NEW_FUNCTION_MAX else []
    assert evaluate(current, baseline) == expected
    assert raised_ceilings(current, baseline) == expected


def test_check_requiere_baseline_y_acepta_el_creado_por_update(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    _simple(tmp_path)
    baseline = tmp_path / "baseline.json"
    args = ["--root", str(tmp_path), "--baseline", str(baseline), "--skip-main"]
    assert run(args) == 1
    assert "falta el baseline" in capsys.readouterr().out
    assert run([*args, "--update"]) == 0
    assert run(args) == 0
    assert load_baseline(baseline) == {"backend/core/mod.py::ready": [1]}
    assert json.loads(baseline.read_text(encoding="utf-8"))["newFunctionMax"] == NEW_FUNCTION_MAX


def test_update_rechaza_subir_sin_force(tmp_path: Path) -> None:
    baseline = tmp_path / "baseline.json"
    previous = {"backend/core/hot.py::hot": [2], "a.py::f": [3, 1]}
    dump_baseline(baseline, previous)
    assert load_baseline(baseline) == previous
    _branched(tmp_path, 4)
    assert run(["--root", str(tmp_path), "--baseline", str(baseline), "--update", "--skip-main"]) == 1
    assert load_baseline(baseline) == previous
