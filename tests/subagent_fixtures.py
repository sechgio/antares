from backend.core.agent import agent, subagent
from tests.agent_store_seed import seed_session


def subagent_session(tmp_path):
    store = agent.AgentStore(tmp_path)
    session = seed_session(store, title="Prueba")
    return store, session


def subagent_profile(**overrides):
    return {
        "id": "perfil-1",
        "name": "Investigador",
        "instructions": "Consulta el catálogo y resume.",
        "tools": ["canvas_list"],
        **overrides,
    }


def subagent_call(session, **overrides):
    return {
        "id": "c1",
        "name": subagent.TOOL_NAME,
        "params": {"agent": "Investigador", "task": "¿Qué plantillas hay?"},
        "session_id": session["id"],
        "subagent": subagent_profile(),
        **overrides,
    }
