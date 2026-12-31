from __future__ import annotations

from typing import Any

import pytest

from backend.core.agent import task_plan
from backend.handlers.agent_internal import _tools

# @external(Provider SDKs) El soporte de estas claves varía según el proveedor y el modo de validación.
COMPOSITION_KEYS = frozenset({"oneOf", "anyOf", "allOf", "not", "const", "$ref"})


def composition_paths(node: Any, path: str = "") -> list[str]:
    if isinstance(node, dict):
        found = [f"{path}/{key}" for key in node if key in COMPOSITION_KEYS]
        for key, value in node.items():
            found += composition_paths(value, f"{path}/{key}")
        return found
    if isinstance(node, list):
        return [hit for index, item in enumerate(node) for hit in composition_paths(item, f"{path}[{index}]")]
    return []


def native_specs() -> dict[str, Any]:
    tools = _tools({})["tools"]
    return {tool["name"]: tool["inputSchema"] for tool in tools if not str(tool["name"]).startswith("mcp")}


@pytest.mark.parametrize(
    ("schema", "expected"),
    [
        ({"type": "object", "properties": {"a": {"type": "string", "enum": ["x"]}}}, []),
        ({"oneOf": [{"required": ["a"]}]}, ["/oneOf"]),
        ({"properties": {"a": {"anyOf": [{"type": "string"}]}}}, ["/properties/a/anyOf"]),
        ({"properties": {"a": {"items": [{"const": 1}]}}}, ["/properties/a/items[0]/const"]),
    ],
)
def test_composition_paths_detects_nested_keys(schema: dict[str, Any], expected: list[str]) -> None:
    assert composition_paths(schema) == expected


def test_native_tool_specs_are_flat() -> None:
    specs = native_specs()
    assert len(specs) > 50
    offenders = {name: paths for name, schema in specs.items() if (paths := composition_paths(schema))}
    assert offenders == {}


def test_plan_requires_steps_or_changes_to_an_existing_plan() -> None:
    properties = native_specs()["task_plan"]["properties"]
    assert properties["steps"]["minItems"] == properties["updates"]["minItems"] == 1
    for invalid in ({}, {"goal": "Informe"}, {"steps": [{"title": "Leer"}]}, {"goal": "Informe", "steps": []}):
        with pytest.raises(ValueError, match="objetivo y al menos un paso"):
            task_plan.update(invalid)
    plan = task_plan.update({"goal": "Informe", "steps": [{"id": "a", "title": "Leer", "status": "pending"}]})["plan"]
    with pytest.raises(ValueError, match="pasos que cambian"):
        task_plan.update({**plan, "updates": []})
    updated = task_plan.update({**plan, "updates": [{"id": "a", "status": "in_progress"}]})
    assert updated["plan"]["steps"][0]["status"] == "in_progress"
