from __future__ import annotations

from typing import Any

import pytest

from backend.handlers.agent_internal import _tools

# Los conversores de los providers pierden estas claves y el modelo adivina formas que nunca vio.
COMPOSITION_KEYS = frozenset({"oneOf", "anyOf", "allOf", "not", "const", "$ref"})

# Deuda heredada del catálogo IPC: aplanarla cambia shared/ y exige decisión del desarrollador.
KNOWN_NESTED = frozenset({"design_preflight"})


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
    assert set(offenders) - KNOWN_NESTED == set(), offenders
    assert set(offenders) >= KNOWN_NESTED, "Una excepción ya es plana: quítala de KNOWN_NESTED."
