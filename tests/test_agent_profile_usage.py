import json
import sqlite3
import threading
import time
from contextlib import closing
from datetime import date, timedelta

from backend.core.agent import agent, agent_chat
from backend.core.agent.profile_usage import ProfileUsage
from backend.handlers import agent_internal
from tests.agent_store_seed import seed_session


def test_cancelled_subagent_keeps_usage_without_delaying_stop_or_counting_replay(tmp_path, monkeypatch):
    store = agent.AgentStore(tmp_path)
    session = seed_session(store, provider="faux", model="faux-1", title="Padre")
    runner = agent.AgentRunner(store, lambda name: None)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    monkeypatch.setattr(agent, "get_agent_runner", lambda: runner)
    started, release = threading.Event(), threading.Event()
    calls = []

    def chat(*args, **kwargs):
        calls.append(True)
        started.set()
        assert release.wait(5)
        return {"text": "Respuesta cancelada", "calls": [], "usage": {"input": 8, "output": 3}}

    monkeypatch.setattr(agent_chat, "chat", chat)
    request = {"session_id": session["id"], "call_id": "c1", "name": "subagent_run", "params": {"task": "Revisa"},
               "context": {"subagent": {"id": "hijo", "name": "Hijo", "tools": [], "remaining_tokens": 1000}}}
    agent_internal._dispatch(request)
    try:
        assert started.wait(5)
        assert agent_internal._dispatch_cancel({"session_id": session["id"], "call_id": "c1"})["cancelled"]
    finally:
        release.set()
    deadline = time.monotonic() + 5
    result = None
    while time.monotonic() < deadline:
        result = agent_internal._dispatch_result({"session_id": session["id"], "call_id": "c1"})
        if result["dispatch"]["status"] != "running":
            break
        time.sleep(0.01)
    assert result["dispatch"]["status"] == "uncertain"
    assert "error" in json.loads(result["result"])
    assert "Respuesta cancelada" not in result["result"]
    params = {"profile_id": "hijo", "day": date.today().isoformat()}
    assert agent_internal.HANDLERS["agent_internal_profile_usage"](params) == {"tokens": 11}
    assert agent_internal._dispatch(request)["dispatch"]["status"] == "uncertain"
    assert calls == [True]
    restored = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: restored)
    assert agent_internal.HANDLERS["agent_internal_profile_usage"](params) == {"tokens": 11}
    assert agent_internal.HANDLERS["agent_internal_profile_usage"]({**params, "profile_id": "otro"}) == {"tokens": 0}
    assert agent_internal.HANDLERS["agent_internal_profile_usage"]({**params, "day": "2000-01-01"}) == {"tokens": 0}
    assert agent_internal.HANDLERS["agent_usage_list"]({})["rows"] == [{
        "day": params["day"], "profile_id": "hijo", "routine_id": "", "tokens": 11,
        "unpriced_tokens": 11, "cost_usd": None,
    }]


def test_daily_usage_sums_turns_and_preserves_existing_sqlite(tmp_path):
    db = tmp_path / "agent.sqlite"
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("CREATE TABLE durable_metadata (value TEXT)")
        conn.execute("INSERT INTO durable_metadata VALUES ('historial existente')")
    today = date(2026, 8, 31)
    store = ProfileUsage(db)
    priced = {"provider": "openai", "model": "gpt-4o-mini"}
    base = {"day": today.isoformat(), "profile_id": "bot", "routine_id": "rutina", "private": False}
    store.record(**base, **priced, usage={"input": 100, "output": 20, "cache_read": 80, "content": "mensaje privado"})
    store.record(**base, **priced, usage={"input": 40, "output": 10, "cache_write": 20})
    store.record(**base, provider="otro", model="sin-tarifa", usage={"input": 50})
    store.record(**{**base, "private": True}, **priced, usage={"input": 100})
    for delta in (29, 30, -1):
        store.record(**{**base, "day": (today - timedelta(days=delta)).isoformat()},
                     provider="otro", model="sin-tarifa", usage={"input": 2})

    restored = ProfileUsage(db)
    assert restored.recent(today) == [
        {"day": "2026-08-31", "profile_id": "bot", "routine_id": "rutina",
         "tokens": 320, "unpriced_tokens": 50, "cost_usd": 0.000048},
        {"day": "2026-08-02", "profile_id": "bot", "routine_id": "rutina",
         "tokens": 2, "unpriced_tokens": 2, "cost_usd": None},
    ]
    assert b"mensaje privado" not in db.read_bytes()
    with closing(sqlite3.connect(db)) as conn:
        assert conn.execute("SELECT value FROM durable_metadata").fetchone() == ("historial existente",)
        assert conn.execute("SELECT COUNT(*) FROM _schema_migrations").fetchone() == (1,)


def test_incognito_cost_only_counts_towards_the_profile_budget(tmp_path, monkeypatch):
    store = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: store)
    params = {"profile_id": "bot", "routine_id": "rutina", "private": True, "provider": "anthropic",
              "model": "claude-sonnet-4-5", "usage": {"cache_write": 1000}}
    agent_internal.HANDLERS["agent_internal_profile_usage_record"](params)
    assert agent_internal.HANDLERS["agent_usage_list"]({}) == {"rows": []}
    query = {"profile_id": "bot", "day": date.today().isoformat()}
    usage = agent_internal.HANDLERS["agent_internal_profile_usage"]
    assert usage(query) == {"tokens": 0}
    assert usage({**query, "include_usd": True}) == {"tokens": 0, "used_usd": 0.00375}
    assert usage({**query, "day": "2000-01-01", "include_usd": True}) == {"tokens": 0, "used_usd": 0}
