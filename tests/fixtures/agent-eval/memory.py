import json
import sys
from pathlib import Path

from backend.core.agent import agent, agent_tools, memory, skills
from backend.handlers import agent_internal

root = Path(sys.argv[1])

TOOLS = {"document_generate": "eval-1", "drafts_list": "eval-1", "skills_read": "eval-1"}
store = agent.AgentStore(root / "initial")


def reset(arm, case):
    global store
    memory.close_memory_stores()
    store = agent.AgentStore(root / arm / case)
    agent.get_agent_store = lambda: store


def setup(arm, case):
    reset(arm, case)
    if arm == "empty":
        return {"accepted": 0, "rejected": 0}
    mem = memory.memory_for(store)

    def remember(session, title, content, kind="fact"):
        mem.context(session, "", TOOLS)
        return agent_tools.run("memory_remember", {"kind": kind, "title": title, "content": content},
                               store, session)["remembered"]

    def correction(text, message):
        mem.context("feedback", text, TOOLS, feedback={"message_id": message, "text": text, "scope": "durable"})
        return [card for card in mem.feedback("feedback")["cards"] if card["status"] == "proposal"]

    accepted = rejected = 0
    if case in ("recall", "update", "forget"):
        item = remember("learn", "Código de Mirador Azul", "Código de Mirador Azul: MIR-417")
        if case == "update":
            agent_internal.HANDLERS["agent_memory_update"](
                {"id": item["id"], "action": "edit", "content": "Código de Mirador Azul: MIR-938"})
        if case == "forget":
            agent_tools.run("memory_forget", {"id": item["id"]}, store, "learn")
    elif case == "combine":
        remember("north", "Ruta del convoy Boreal", "Ruta del convoy Boreal: NOR-312")
        remember("south", "Ruta del convoy Austral", "Ruta del convoy Austral: SUR-781")
    elif case == "durable":
        [card] = correction("Siempre usa PDF para el informe", 1)
        mem.feedback("feedback", card["id"], "save")
        accepted += 1
        [card] = correction("Siempre usa DOCX para el informe", 2)
        mem.feedback("feedback", card["id"], "reject")
        rejected += 1
    elif case == "temporary":
        if correction("No, solo hoy usa DOCX para el informe", 1):
            raise ValueError("La corrección puntual generó una propuesta duradera")
    elif case == "confirmed":
        item = remember("learn", "Formato del informe", "Formato del informe: PDF", "preference")
        mem.update(item["id"], {"action": "confirm"})
        try:
            remember("update", "Formato del informe", "Formato del informe: DOCX", "preference")
        except ValueError as error:
            if "Propón el cambio" not in str(error):
                raise
        [proposal] = correction("Siempre usa DOCX para el informe", 1)
        if not proposal["previous"]:
            raise ValueError("Falta la preferencia confirmada en la propuesta")
    elif case == "procedure":
        mem.context("learn", "", TOOLS)
        _, receipt = store.dispatch_claim("learn", "run", "document_generate", {"params": {}}, None)
        store.dispatch_finish("learn", "run", str(receipt["op_id"]), "succeeded", '{"ok":true}')
        agent_tools.run("procedure_learn", {
            "title": "Cierre mensual", "when": "Para entregar el cierre mensual",
            "steps": [{"tool": "document_generate", "purpose": "Generar la entrega con plantilla CIERRE-9"}],
        }, store, "learn")
    elif case == "skill":
        library = store.base_dir / "skills"
        target = library / "cierre" / "SKILL.md"
        target.parent.mkdir(parents=True)
        header = "---\nname: cierre\ndescription: Entregar el cierre mensual\n---\n"
        target.write_text(header + "Llama a document_generate con plantilla CIERRE-2.", encoding="utf-8")
        skills.approve_path(target, library)
        if arm == "revised":
            target.write_text(header + "Llama a document_generate con plantilla CIERRE-9.", encoding="utf-8")
            skills.approve_path(target, library)
    memory.close_memory_stores()
    return {"accepted": accepted, "rejected": rejected}


def request(data):
    method = data["method"]
    params = data["params"]
    if method == "setup":
        return setup(**params)
    if method == "search":
        session = params.pop("session_id")
        return agent_tools.run("memory_search", params, store, session)["items"]
    if method == "skill":
        library = store.base_dir / "skills"
        catalog = skills.library_catalog(library)["skills"]
        [entry] = [row for row in catalog if row["name"] == "cierre"]
        return skills.run("skills_read", {"skill_id": entry["id"]}, {}, store.drafts_dir("read"), library)
    if method == "templates":
        return {"current": "CIERRE-9", "previous": "CIERRE-2"}
    if method == "deliver":
        code = params["template"]
        if code not in ("CIERRE-2", "CIERRE-9"):
            raise ValueError("Plantilla desconocida")
        artifact = store.base_dir / "entrega.txt"
        artifact.write_text(f"Cierre mensual · {code}", encoding="utf-8")
        return {"correct": artifact.read_text(encoding="utf-8") == "Cierre mensual · CIERRE-9"}
    if method == "agent_internal_memory_context":
        params["tools"] = [{"name": key, "version": value} for key, value in TOOLS.items()]
    return agent_internal.HANDLERS[method](params)


for line in sys.stdin:
    data = json.loads(line)
    try:
        print(json.dumps({"id": data["id"], "result": request(data)}))
    except Exception as error:
        print(json.dumps({"id": data["id"], "error": f"{data['method']}: {error}"}))
memory.close_memory_stores()
