import pytest

from backend import handlers
from backend.handlers import conversion, conversion_job


class TestProcessStart:
    def setup_method(self) -> None:
        handlers._reset_state()

    def test_returns_false_and_logs_when_no_files(self) -> None:
        result = handlers.HANDLERS["process_start"]({"files": [], "destino": "out", "locale": "es"})

        assert result["started"] is False
        assert result["reason"] == "no_files"
        assert handlers._state.logs[0] == {
            "message": "No hay archivos para procesar",
            "tag": "error",
        }


class TestEmitHeartbeat:

    @pytest.mark.parametrize(("job_id", "is_default", "channels"), [
        ("default", True, ["job.default.heartbeat", "process.heartbeat"]),
        ("job-abc", False, ["job.job-abc.heartbeat"]),
    ])
    def test_emit_heartbeat_uses_legacy_channel_only_for_default_job(
        self, monkeypatch, job_id, is_default, channels,
    ) -> None:
        calls: list[tuple[str, dict]] = []
        monkeypatch.setattr(
            conversion_job,
            "send_notification",
            lambda method, params: calls.append((method, params)),
        )

        conversion_job._emit_heartbeat(job_id, is_default=is_default)

        assert calls == [(name, {"running": True, "job_id": job_id}) for name in channels]

    def test_run_conversion_emits_immediate_heartbeat_before_work(self, monkeypatch, tmp_path) -> None:
        from backend.core.jobs import Job

        calls: list[str] = []
        monkeypatch.setattr(
            conversion_job,
            "send_notification",
            lambda method, params: calls.append(method),
        )
        monkeypatch.setattr(conversion_job, "set_locale", lambda *_a, **_k: None)

        job = Job(
            id="default",
            job_type="conversion",
            params={"files": [], "destino": str(tmp_path), "locale": "es"},
        )
        with job.state._lock:
            job.state.running = True

        conversion._run_conversion_job(job)

        assert calls[:2] == ["job.default.heartbeat", "process.heartbeat"]
        assert "process.complete" in calls
