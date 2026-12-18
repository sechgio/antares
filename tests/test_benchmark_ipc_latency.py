from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "benchmark_ipc_latency.py"


def _load_bench():
    if not SCRIPT.is_file():
        pytest.fail(f"missing benchmark script: {SCRIPT}")
    spec = importlib.util.spec_from_file_location("benchmark_ipc_latency", SCRIPT)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_nearest_rank_percentile() -> None:
    bench = _load_bench()
    values = [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0]
    assert bench.nearest_rank_percentile(values, 0.50) == 50.0
    assert bench.nearest_rank_percentile(values, 0.95) == 100.0


def test_summarize_excludes_first_from_stable_percentiles() -> None:
    bench = _load_bench()
    summary = bench.summarize_latencies(
        method="version",
        first_ms=5000.0,
        stable_ms=[1.0, 2.0, 3.0, 4.0, 5.0],
        timeouts=0,
        errors=0,
        route_status="success",
    )
    assert summary["first_ms"] == 5000.0
    assert summary["n"] == 5
    assert summary["p50_ms"] == 3.0
    assert summary["p95_ms"] == 5.0
    assert summary["p95_ms"] < summary["first_ms"]


def test_stable_leader_requires_repeatable_success() -> None:
    bench = _load_bench()
    rows = [
        {
            "method": "noisy",
            "p95_ms": 900.0,
            "p50_ms": 5.0,
            "n": 30,
            "timeouts": 0,
            "route_status": "success",
            "p95_p50_ratio": 180.0,
        },
        {
            "method": "panel_aviso_corte_render_pdf",
            "p95_ms": 400.0,
            "p50_ms": 300.0,
            "n": 30,
            "timeouts": 0,
            "route_status": "success",
            "p95_p50_ratio": 1.33,
        },
        {
            "method": "broken",
            "p95_ms": 1000.0,
            "p50_ms": 1000.0,
            "n": 30,
            "timeouts": 0,
            "route_status": "error_path",
            "p95_p50_ratio": 1.0,
        },
    ]
    leader = bench.select_stable_leader(rows, max_p95_p50_ratio=10.0)
    assert leader is not None
    assert leader["method"] == "panel_aviso_corte_render_pdf"


def test_batch_p95_within_tolerance() -> None:
    bench = _load_bench()
    assert bench.batches_agree(100.0, 110.0, tolerance=0.15) is True
    assert bench.batches_agree(100.0, 130.0, tolerance=0.15) is False


def test_setup_propagates_timeouts_and_rpc_errors() -> None:
    bench = _load_bench()

    class FailedIPC:
        def rpc(self, method, params):
            return 0.0, {"error": {"message": "failed"}}

    class TimeoutIPC:
        def rpc(self, method, params):
            raise TimeoutError(method)

    with pytest.raises(RuntimeError, match="theme_get"):
        bench.setup_process(FailedIPC(), {})
    with pytest.raises(TimeoutError, match="theme_get"):
        bench.setup_process(TimeoutIPC(), {})
    with pytest.raises(ValueError):
        bench.IPCProcess._decode_response("[]")
    assert bench.IPCProcess._decode_response('{"id": 7}')[1] == 7


def test_report_benchmark_uses_created_items(tmp_path: Path) -> None:
    bench = _load_bench()
    fixtures = bench.make_fixtures(tmp_path)
    reports = {
        "technical_reports": {"id": "technical"},
        "informes_v2": {"id": "informe"},
        "fichas_tecnicas": {"id": "ficha"},
    }

    class FixtureIPC:
        def rpc(self, method: str, params: dict[str, object]) -> tuple[float, dict[str, object]]:
            prefix = method.removesuffix("_create")
            result = {"item": reports[prefix]} if prefix in reports else {}
            return 0.0, {"result": result}

    setup = bench.setup_process(FixtureIPC(), fixtures)
    params = bench.build_params(fixtures, setup, [])
    for prefix, report in reports.items():
        assert params[f"{prefix}_get"] == {"id": report["id"]}
    assert params["technical_reports_render_html"] == {"report": reports["technical_reports"]}
    assert params["informes_v2_render_html"] == {"report": reports["informes_v2"]}
