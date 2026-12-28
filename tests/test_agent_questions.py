import pytest

from backend.core.agent.questions import validate


def _question(**extra):
    return {"id": "q1", "prompt": "¿Qué formato prefieres?", **extra}


def test_validate_normalizes_legacy_and_structured_questions_in_order():
    legacy, multiple, single = validate({"questions": [
        _question(options=["A4", "Carta"]),
        _question(id="q2", header="Formato", multiSelect=True,
                  options=[{"label": "PDF", "description": "Listo para imprimir"}, {"label": "Excel"}]),
        _question(id="q3", multiSelect=False, options=[{"label": "PDF", "description": ""}]),
    ]})
    assert legacy["options"] == ["A4", "Carta"]
    assert "multiSelect" not in legacy
    assert multiple["header"] == "Formato"
    assert multiple["multiSelect"] is True
    assert multiple["options"] == [{"label": "PDF", "description": "Listo para imprimir"}, {"label": "Excel"}]
    assert "multiSelect" not in single
    assert single["options"] == [{"label": "PDF"}]


@pytest.mark.parametrize("options", [
    [{"description": "sin etiqueta"}],
    [{"label": ""}],
    [{"label": "x" * 201}],
    [{"label": "PDF", "description": "x" * 301}],
    [42],
    ["x" * 201],
])
def test_validate_rejects_invalid_options(options):
    with pytest.raises(ValueError, match=r"Opciones de pregunta inválidas|Descripción de opción inválida"):
        validate({"questions": [_question(options=options)]})


@pytest.mark.parametrize("header", [41 * "x", 42])
def test_validate_rejects_invalid_headers(header):
    with pytest.raises(ValueError, match="Encabezado"):
        validate({"questions": [_question(header=header)]})


def test_validate_rejects_non_boolean_multiselect():
    with pytest.raises(ValueError, match="multiSelect"):
        validate({"questions": [_question(multiSelect="sí")]})
