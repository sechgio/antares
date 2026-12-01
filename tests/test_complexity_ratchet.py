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


def test_funcion_nueva_pequena_pasa(tmp_path: Path) -> None:
    _simple(tmp_path)
    assert evaluate(measure(tmp_path), {}) == []


def test_funcion_nueva_sobre_50_dispara(tmp_path: Path) -> None:
    _branched(tmp_path, NEW_FUNCTION_MAX + 5)
    violations = evaluate(measure(tmp_path), {})
    assert len(violations) == 1
    assert violations[0].kind == "new"
    assert violations[0].ccn > NEW_FUNCTION_MAX


def test_funcion_existente_no_puede_subir() -> None:
    violations = evaluate({"backend/core/hot.py::hot": [8]}, {"backend/core/hot.py::hot": [3]})
    assert violations == [Violation("regression", "backend/core/hot.py::hot", 8, 3)]


def test_bajar_ccn_pasa() -> None:
    assert evaluate({"backend/core/hot.py::hot": [2]}, {"backend/core/hot.py::hot": [9]}) == []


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


def test_sin_baseline_falla(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    _simple(tmp_path)
    code = run(["--root", str(tmp_path), "--baseline", str(tmp_path / "missing.json"), "--skip-main"])
    captured = capsys.readouterr().out
    assert code == 1
    assert "falta el baseline" in captured


def test_update_fija_techo_y_check_pasa(tmp_path: Path) -> None:
    _simple(tmp_path)
    baseline = tmp_path / "baseline.json"
    assert run(["--root", str(tmp_path), "--baseline", str(baseline), "--update", "--skip-main"]) == 0
    assert run(["--root", str(tmp_path), "--baseline", str(baseline), "--skip-main"]) == 0
    recorded = load_baseline(baseline)
    assert recorded is not None
    assert recorded["backend/core/mod.py::ready"] == [1]


def test_update_rechaza_subir_sin_force(tmp_path: Path) -> None:
    baseline = tmp_path / "baseline.json"
    dump_baseline(baseline, {"backend/core/hot.py::hot": [2]})
    _branched(tmp_path, 4)
    assert run(["--root", str(tmp_path), "--baseline", str(baseline), "--update", "--skip-main"]) == 1
    assert load_baseline(baseline) == {"backend/core/hot.py::hot": [2]}


def test_techo_del_baseline_no_supera_main() -> None:
    local = {"backend/core/hot.py::hot": [20]}
    main = {"backend/core/hot.py::hot": [10]}
    assert raised_ceilings(local, main)[0].kind == "regression"
    assert raised_ceilings({"backend/core/hot.py::hot": [4]}, main) == []


def test_json_redondo(tmp_path: Path) -> None:
    path = tmp_path / "baseline.json"
    dump_baseline(path, {"a.py::f": [3, 1]})
    assert json.loads(path.read_text(encoding="utf-8"))["newFunctionMax"] == NEW_FUNCTION_MAX
    assert load_baseline(path) == {"a.py::f": [3, 1]}
