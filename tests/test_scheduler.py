from __future__ import annotations

import subprocess
import sys
import threading
import time

import pytest


@pytest.mark.parametrize("lane,limit", [("light", 5), ("heavy", 2)])
def test_pressure_probes_only_at_the_reduced_limit_and_rechecks_capacity(
    monkeypatch: pytest.MonkeyPatch, lane: str, limit: int,
) -> None:
    from backend.core import scheduler as sched

    pool = sched.WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=4, light_queue_limit=8)
    submit = pool.submit_light if lane == "light" else pool.submit_heavy
    release = threading.Event()
    probes: list[bool] = []
    pressure = True

    def probe() -> bool:
        probes.append(pressure)
        return pressure

    monkeypatch.setattr(sched, "is_memory_pressure", probe)
    try:
        tasks = [submit(release.wait) for _ in range(limit)]
        assert not probes
        with pytest.raises(sched.SchedulerBusy) as busy:
            submit(release.wait)
        assert busy.value.reason == "memory_pressure"
        assert pool.metrics()[f"{lane}_memory_pressure_rejected"] == 1
        assert tasks[-1].cancel()
        submit(release.wait)
        assert probes == [True]
        pressure = False
        submit(release.wait)
        assert probes == [True, False]
        assert pool.metrics()[f"{lane}_outstanding"] == limit + 1
    finally:
        release.set()
        pool.shutdown(wait=True)


def test_slot_freed_during_memory_probe_is_available_immediately(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.core import scheduler as sched

    pool = sched.WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=4)
    release = threading.Event()
    try:
        pool.submit_heavy(release.wait)
        queued = pool.submit_heavy(release.wait)
        assert queued is not None

        def probe() -> bool:
            cancel = threading.Thread(target=queued.cancel)
            cancel.start()
            cancel.join(timeout=2)
            assert not cancel.is_alive()
            assert queued.cancelled()
            return True

        monkeypatch.setattr(sched, "is_memory_pressure", probe)
        assert pool.submit_heavy(release.wait) is not None
        assert pool.metrics()["heavy_outstanding"] == 2
    finally:
        release.set()
        pool.shutdown(wait=True)


def test_heavy_queue_is_bounded() -> None:
    from backend.core.scheduler import SchedulerBusy, WorkScheduler

    release = threading.Event()
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1)

    try:
        scheduler.submit_heavy(release.wait)
        scheduler.submit_heavy(release.wait)

        with pytest.raises(SchedulerBusy):
            scheduler.submit_heavy(release.wait)

        metrics = scheduler.metrics()
        assert metrics["heavy_capacity"] == 2
        assert metrics["heavy_outstanding"] == 2
        assert metrics["heavy_rejected"] == 1
    finally:
        release.set()
        scheduler.shutdown(wait=True)


def test_light_work_runs_while_heavy_capacity_is_full() -> None:
    from backend.core.scheduler import WorkScheduler

    release = threading.Event()
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=0)

    try:
        scheduler.submit_heavy(release.wait)
        future = scheduler.submit_light(lambda: "ok")

        assert future.result(timeout=1) == "ok"
    finally:
        release.set()
        scheduler.shutdown(wait=True)


def test_light_work_does_not_wait_behind_queued_heavy_work() -> None:
    from backend.core.scheduler import WorkScheduler

    release = threading.Event()
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1)

    try:
        scheduler.submit_heavy(release.wait)
        scheduler.submit_heavy(release.wait)

        light = scheduler.submit_light(lambda: "ok")

        assert light.result(timeout=1) == "ok"
    finally:
        release.set()
        scheduler.shutdown(wait=True)


def test_blocking_heavy_submit_stops_when_cancel_requested() -> None:
    from backend.core.scheduler import WorkScheduler

    release = threading.Event()
    cancelled = threading.Event()
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=0)

    try:
        scheduler.submit_heavy(release.wait)

        cancelled.set()
        started = time.monotonic()
        second = scheduler.submit_heavy(
            release.wait,
            block=True,
            cancel_check=cancelled.is_set,
        )
        elapsed = time.monotonic() - started

        assert second is None
        assert elapsed < 1
        assert scheduler.metrics()["heavy_cancelled_waits"] == 1
    finally:
        release.set()
        scheduler.shutdown(wait=True)


def test_cancelled_queued_heavy_future_releases_slot() -> None:
    from backend.core.scheduler import WorkScheduler

    release = threading.Event()
    started = threading.Event()

    def blocker() -> None:
        started.set()
        release.wait(timeout=5)

    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1)
    try:
        scheduler.submit_heavy(blocker)
        assert started.wait(timeout=1)

        queued = scheduler.submit_heavy(lambda: None)
        assert scheduler.metrics()["heavy_outstanding"] == scheduler.heavy_capacity

        assert queued.cancel() is True

        extra = scheduler.submit_heavy(lambda: None)
        assert extra is not None
        assert scheduler.metrics()["heavy_outstanding"] == scheduler.heavy_capacity
        assert scheduler.metrics()["heavy_cancelled"] == 1
    finally:
        release.set()
        scheduler.shutdown(wait=True)

def test_heavy_run_concurrency_capped_at_heavy_workers() -> None:
    from backend.core.scheduler import SchedulerBusy, WorkScheduler

    heavy_workers = 2
    queue_limit = 4
    release = threading.Event()
    active = 0
    max_active = 0
    lock = threading.Lock()
    saw_capacity = threading.Event()

    def blocker() -> None:
        nonlocal active, max_active
        with lock:
            active += 1
            if active > max_active:
                max_active = active
            if active == heavy_workers:
                saw_capacity.set()
        release.wait(timeout=5)
        with lock:
            active -= 1

    scheduler = WorkScheduler(
        light_workers=4,
        heavy_workers=heavy_workers,
        heavy_queue_limit=queue_limit,
    )
    futures = []
    try:
        for _ in range(scheduler.heavy_capacity):
            futures.append(scheduler.submit_heavy(blocker))

        assert scheduler.heavy_capacity == heavy_workers + queue_limit
        assert saw_capacity.wait(timeout=2)

        deadline = time.monotonic() + 0.3
        while time.monotonic() < deadline:
            metrics = scheduler.metrics()
            with lock:
                assert active <= heavy_workers
                assert max_active <= heavy_workers
            assert metrics["heavy_active"] <= heavy_workers
            assert metrics["heavy_outstanding"] == scheduler.heavy_capacity
            assert metrics["heavy_run_slots"] == heavy_workers - metrics["heavy_active"]
            time.sleep(0.01)

        with pytest.raises(SchedulerBusy):
            scheduler.submit_heavy(blocker)

        metrics = scheduler.metrics()
        assert metrics["heavy_outstanding"] == scheduler.heavy_capacity
        assert metrics["heavy_active"] <= heavy_workers
        assert metrics["heavy_queued"] >= queue_limit
        with lock:
            assert max_active == heavy_workers
    finally:
        release.set()
        for fut in futures:
            fut.result(timeout=5)
        scheduler.shutdown(wait=True)


def test_light_queue_is_bounded() -> None:
    from backend.core.scheduler import SchedulerBusy, WorkScheduler

    started = threading.Event()
    release = threading.Event()
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1, light_queue_limit=1)

    try:
        scheduler.submit_light(lambda: (started.set(), release.wait(5)))
        assert started.wait(2), "first light task did not start"

        scheduler.submit_light(lambda: "queued")

        with pytest.raises(SchedulerBusy) as excinfo:
            scheduler.submit_light(lambda: "overflow")
        assert "light_queue_full" in str(excinfo.value)

        metrics = scheduler.metrics()
        assert metrics["light_capacity"] == 2
        assert metrics["light_rejected"] == 1
    finally:
        release.set()
        scheduler.shutdown(wait=True)

    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1, light_queue_limit=1)
    try:
        future = scheduler.submit_light(lambda: "ok")
        assert future.result(timeout=2) == "ok"
    finally:
        scheduler.shutdown(wait=True)


def test_cancelled_queued_light_future_releases_slot() -> None:
    from backend.core.scheduler import WorkScheduler

    started = threading.Event()
    release = threading.Event()
    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=1, light_queue_limit=0)

    try:
        scheduler.submit_light(lambda: (started.set(), release.wait(5)))
        assert started.wait(2), "first light task did not start"

        queued = scheduler.submit_light(lambda: "queued")
        queued.cancel()

        metrics = scheduler.metrics()
        assert metrics["light_outstanding"] == 1, "cancelled queued light future must release its slot"
    finally:
        release.set()
        scheduler.shutdown(wait=True)

@pytest.mark.skipif(sys.platform != "win32", reason="Windows memory API")
def test_windows_startup_checks_live_memory_before_loading_psutil() -> None:
    subprocess.run([sys.executable, "-c", """
import sys
from backend.core import scheduler
assert 'psutil' not in sys.modules
scheduler._detect_limits()
available = scheduler._available_bytes()
assert available is not None and available >= 0
assert 'psutil' not in sys.modules
from backend.utils import windows_memory
windows_memory.available_physical_bytes = lambda: 0
assert scheduler._detect_limits()[3] == 4
windows_memory.available_physical_bytes = lambda: 3 * 1024**3
assert scheduler._detect_limits()[3] >= 16
def fail():
    raise OSError("memory query failed")
windows_memory.available_physical_bytes = fail
assert scheduler._available_bytes() is not None
assert 'psutil' in sys.modules
"""], check=True)


def _stub_psutil(monkeypatch, available_bytes: int) -> None:
    class _Mem:
        available = available_bytes

    class _Psutil:
        @staticmethod
        def virtual_memory():
            return _Mem()

    monkeypatch.setitem(__import__('sys').modules, 'psutil', _Psutil())


def test_detect_limits_allows_8_heavy_on_high_ram(monkeypatch) -> None:
    from backend.core import scheduler as sched

    monkeypatch.setattr(sched.os, 'cpu_count', lambda: 16)

    _stub_psutil(monkeypatch, 20 * (1024 ** 3))
    _light, heavy, queue, light_queue = sched._detect_limits()
    assert heavy <= 8
    assert heavy >= 2
    assert heavy == 8, f'expected heavy_workers=8 on high RAM, got {heavy}'
    assert queue >= heavy
    assert light_queue >= 16


def test_detect_limits_caps_at_6_below_16gb(monkeypatch) -> None:
    from backend.core import scheduler as sched

    monkeypatch.setattr(sched.os, 'cpu_count', lambda: 16)

    _stub_psutil(monkeypatch, 10 * (1024 ** 3))
    _light, heavy, _queue, _light_queue = sched._detect_limits()
    assert heavy <= 6


def test_detect_limits_allows_one_heavy_worker_when_ram_is_low(monkeypatch) -> None:
    from backend.core import scheduler as sched

    monkeypatch.setattr(sched.os, 'cpu_count', lambda: 16)

    _stub_psutil(monkeypatch, 512 * 1024 ** 2)
    _light, heavy, queue, _light_queue = sched._detect_limits()

    assert heavy == 1
    assert queue == 2


def test_submit_heavy_releases_slot_when_executor_submit_raises() -> None:
    from backend.core.scheduler import WorkScheduler

    scheduler = WorkScheduler(light_workers=1, heavy_workers=2, heavy_queue_limit=1)
    capacity = scheduler.heavy_capacity
    scheduler.shutdown(wait=True)

    with pytest.raises(RuntimeError):
        scheduler.submit_heavy(lambda: None)

    metrics = scheduler.metrics()
    assert metrics["heavy_outstanding"] == 0
    assert metrics["heavy_submitted"] == 0
    for _ in range(capacity):
        assert scheduler._heavy_slots.acquire(blocking=False), "semaphore permit was leaked"


def test_submit_light_does_not_inflate_submitted_when_executor_submit_raises() -> None:
    from backend.core.scheduler import WorkScheduler

    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=0)
    scheduler.shutdown(wait=True)

    with pytest.raises(RuntimeError):
        scheduler.submit_light(lambda: None)

    metrics = scheduler.metrics()
    assert metrics["light_outstanding"] == 0
    assert metrics["light_submitted"] == 0
    assert scheduler._light_slots.acquire(blocking=False), "semaphore permit was leaked"


def test_metrics_probes_ram_without_holding_the_lock(monkeypatch: pytest.MonkeyPatch) -> None:
    import psutil

    from backend.core.scheduler import WorkScheduler

    class _Vm:
        total = 8 * 1024**3
        available = 6 * 1024**3
        percent = 25

    observed: dict[str, bool] = {}

    def fake_virtual_memory() -> _Vm:
        seen: dict[str, bool] = {}

        def probe() -> None:
            acquired = scheduler._lock.acquire(blocking=False)
            if acquired:
                scheduler._lock.release()
            seen["free"] = acquired

        worker = threading.Thread(target=probe)
        worker.start()
        worker.join(timeout=5)
        observed["lock_free"] = seen.get("free", False)
        return _Vm()

    scheduler = WorkScheduler(light_workers=1, heavy_workers=1, heavy_queue_limit=0)
    monkeypatch.setattr(psutil, "virtual_memory", fake_virtual_memory)

    try:
        metrics = scheduler.metrics()
    finally:
        scheduler.shutdown(wait=True)

    assert observed["lock_free"] is True, "metrics() sondió la RAM con el lock tomado"
    assert metrics["system_ram_available_mb"] == 6 * 1024
    assert metrics["memory_pressure"] is False
