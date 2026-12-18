import json
from pathlib import Path
from typing import Any


def read_document_schema(path: Path, fields: tuple[str, ...]) -> dict[str, Any]:
    try:
        schema = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"No se pudo leer el esquema {path.name}.") from exc
    if not isinstance(schema, dict) or not all(schema.get(key) for key in ("documentVersion", *fields)):
        raise RuntimeError(f"Faltan propiedades obligatorias en el esquema {path.name}.")
    return schema
