import pytest

from backend.core.agent import task_plan


def test_plan_updates_keep_constraints_evidence_and_final_check():
    plan = task_plan.update({
        "goal": "Informe", "done_when": "Total comprobado", "constraints": ["Solo CSV"],
        "steps": [{"title": title} for title in ("Leer", "Sumar", "Guardar")],
    })["plan"]
    assert plan["steps"][-1]["title"] == "Comprobar el resultado"
    step = plan["steps"][0]["id"]
    updated = task_plan.update({**plan, "updates": [{"id": step, "status": "done", "evidence": "3 filas"}]})
    assert updated["done"] == 1
    assert updated["plan"]["steps"][1:] == plan["steps"][1:]
    assert updated["plan"]["constraints"] == ["Solo CSV"]
    assert updated["plan"]["done_when"] == "Total comprobado"
    with pytest.raises(ValueError, match="no existe"):
        task_plan.update({**plan, "updates": [{"id": "otro", "status": "pending"}]})
    with pytest.raises(ValueError, match="evidencia"):
        task_plan.update({**plan, "updates": [{"id": step, "status": "done"}]})
