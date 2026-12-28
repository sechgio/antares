from __future__ import annotations

import pytest

from backend.core.jobs import DEFAULT_JOB_ID, Job, JobManager, resolve_job_id
from backend.core.state import ProcessState


class TestResolveJobId:
    def test_missing_or_null_job_id_uses_default(self):
        assert resolve_job_id({}) == DEFAULT_JOB_ID
        assert resolve_job_id({"job_id": None}) == DEFAULT_JOB_ID
        assert resolve_job_id({}, default="custom") == "custom"
        assert resolve_job_id({"job_id": None}, default="custom") == "custom"

    def test_explicit_job_id_is_returned_as_a_string(self):
        assert resolve_job_id({"job_id": ""}) == ""
        assert resolve_job_id({"job_id": "abc"}) == "abc"
        assert resolve_job_id({"job_id": 123}) == "123"


class TestProcessState:
    def test_reset_state_with_explicit_state(self):
        from backend.core.state import reset_state
        state = ProcessState(running=True, progress=50, ok_count=10, err_count=2)
        reset_state(state)
        assert state.running is False
        assert state.progress == 0
        assert state.ok_count == 0
        assert state.err_count == 0
        assert state.cancel_requested is False
        assert state.logs == []


class TestJob:
    def test_to_dict_returns_summary(self):
        idle = Job(id="idle", job_type="conversion").to_dict()
        assert idle["running"] is False
        assert idle["progress"] == 0

        state = ProcessState(running=True, progress=42, total=100, ok_count=5, err_count=1)
        job = Job(id="test_job", job_type="conversion", state=state)
        d = job.to_dict()
        assert d["id"] == "test_job"
        assert d["job_type"] == "conversion"
        assert d["running"] is True
        assert d["progress"] == 42
        assert d["total"] == 100
        assert d["ok_count"] == 5
        assert d["err_count"] == 1

    def test_process_status_omits_files_list(self):
        from backend.core.jobs import get_job_manager
        from backend.handlers.conversion import process_status

        mgr = get_job_manager()
        files = [f"C:/tmp/{i}.jpg" for i in range(50)]
        job = Job(
            id="status_slim",
            job_type="conversion",
            state=ProcessState(running=True, progress=10, ok_count=1, err_count=0),
            params={"files": files, "destino": "C:/out", "formato": "JPEG"},
        )
        job.state.logs.append({"message": "hi", "tag": "info"})
        mgr._jobs["status_slim"] = job

        status = process_status({"job_id": "status_slim"})
        assert status["running"] is True
        assert status["progress"] == 10
        assert status["ok_count"] == 1
        assert len(status["logs"]) == 1
        assert "files" not in (status.get("params") or {})
        assert status["params"]["file_count"] == 50
        assert status["params"]["destino"] == "C:/out"
        del mgr._jobs["status_slim"]


class TestJobManager:
    def test_missing_job_cannot_be_cancelled(self):
        mgr = JobManager()
        assert mgr.get_job("nonexistent") is None
        result = mgr.cancel_job("nonexistent")
        assert result["cancelled"] is False
        assert result["reason"] == "job_not_found"

    def test_cleanup_preserves_default_job(self):
        mgr = JobManager()
        j = Job(id=DEFAULT_JOB_ID, job_type="conversion")
        j.state.running = False
        mgr._jobs[DEFAULT_JOB_ID] = j
        removed = mgr.cleanup_completed(max_remaining=0)
        assert removed == 0
        assert mgr.get_job(DEFAULT_JOB_ID) is not None

    def test_cleanup_removes_old_completed(self):
        mgr = JobManager()
        for i in range(5):
            j = Job(id=f"c{i}", job_type="conversion")
            j.state.running = False
            mgr._jobs[f"c{i}"] = j
        removed = mgr.cleanup_completed(max_remaining=2)
        assert removed == 3
        assert len(mgr._jobs) == 2

    @pytest.mark.parametrize(("count", "formato"), [(50, "JPEG"), (75, "jpg")])
    def test_completed_job_preserves_only_status_fields(self, monkeypatch, count, formato):
        from backend.core.jobs import get_job_manager
        from backend.handlers.conversion import process_status

        job = Job(
            id="slim_allowlist",
            job_type="conversion",
            params={
                "files": [f"C:/tmp/{i}.jpg" for i in range(count)],
                "destino": "C:/out",
                "formato": formato,
                "mapping": {str(i): f"col_{i}" for i in range(100)},
                "rename_patterns": ["a", "b", "c"],
                "extra_blob": "x" * 10_000,
            },
        )
        JobManager._slim_completed_job(job)
        expected = {"file_count": count, "destino": "C:/out", "formato": formato}
        assert job.params == {**expected, "files": []}

        monkeypatch.setitem(get_job_manager()._jobs, job.id, job)
        assert process_status({"job_id": job.id})["params"] == expected

    def test_create_job_slims_params_after_finish(self):
        import time

        mgr = JobManager(max_concurrent=4)
        files = [f"C:/tmp/{i}.jpg" for i in range(100)]

        def _noop(job: Job) -> None:
            job.result = {"ok_count": len(job.params.get("files") or [])}

        started = mgr.create_job("conversion", {"files": files}, _noop, job_id="slim_after")
        assert started["started"] is True
        job = mgr.get_job("slim_after")
        assert job is not None
        assert job.thread is not None
        job.thread.join(timeout=2.0)
        time.sleep(0.05)
        assert job.params.get("files") == []
        assert job.params.get("file_count") == 100
        assert job.result == {"ok_count": 100}
