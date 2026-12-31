from __future__ import annotations

import hashlib
import json
import re
import threading
import unicodedata
from pathlib import Path

from backend.core.integrations.types import JsonObject
from backend.utils.atomic_write import atomic_write_json

_STARTERS: dict[str, tuple[str, str, str, str]] = {
    "responder-con-datos": (
        "Usa cuando una pregunta requiere calcular o comparar cifras disponibles. No uses cuando hay que investigar en la web.",
        "cuant cual total calcul compar porcent promedio variacion|dato tabla venta cifra fila columna excel csv importe monto",
        "¿Cuánto crecieron las ventas si pasaron de 120 a 150 unidades?",
        """1. Identifica la medida, las unidades, la población y el periodo.
2. Comprueba los valores de origen, los filtros y los duplicados. Calcula y contrasta con otra operación.
3. Si falta un valor o la cuenta falla, pide el dato necesario e indica qué queda sin verificar.

## Resultado
Secciones: Respuesta | Cálculo | Fuente
Incluye la cifra con su unidad, la operación y la referencia al origen."""),
    "investigar-web": (
        "Usa cuando necesitas investigar en la web o contrastar fuentes públicas. No uses cuando basta el material adjunto.",
        "investig busca verifica contrast consulta|web internet fuente public actual noticia enlinea",
        "Investiga en la web qué cambió en la última versión de Python y cita las fuentes oficiales.",
        """1. Delimita la pregunta, región y fecha. Busca fuentes primarias y comprueba su vigencia.
2. Contrasta los hallazgos, distingue hechos de inferencias y cita solo páginas que hayas leído.
3. Si falta acceso o las fuentes discrepan, indica el límite y pide la referencia que resolvería la duda.

## Resultado
Secciones: Hallazgos | Fuentes | Límites
Vincula cada afirmación a una fuente con enlace y fecha."""),
    "resumir-documentos": (
        "Usa cuando se pide resumir documentos o extraer ideas clave de un PDF. No uses cuando se pide corregir el texto.",
        "resum sintetiz sintesis|document pdf informe adjunt acta contrato archivo",
        "Resume el documento adjunto e indica en qué páginas se apoyan las conclusiones.",
        """1. Confirma qué documentos están disponibles y revisa su cobertura.
2. Extrae las tesis, cifras, decisiones y excepciones. Contrasta el resumen con las páginas originales.
3. Si faltan páginas o falla la lectura, delimita lo leído y pide la parte necesaria.

## Resultado
Secciones: Resumen | Puntos clave | Referencias
Identifica el documento y la página o apartado de cada punto."""),
    "redactar-textos": (
        "Usa cuando hay que redactar un texto nuevo desde notas o una idea. No uses cuando se pide revisar un borrador.",
        "redact escrib prepar crea|texto carta correo mensaje comunicado borrador articulo",
        "Redacta un correo breve para invitar al equipo a una reunión el lunes a las 10.",
        """1. Identifica destinatario, propósito y tono a partir del encargo.
2. Ordena la información y redacta el texto. Conserva los hechos y evita prometer acciones no acordadas.
3. Si falta un dato decisivo, pídelo. Si no puedes verificar un detalle, omítelo y explica la duda.

## Resultado
Secciones: Borrador
Entrega el texto listo para copiar, sin enviarlo."""),
    "revisar-textos": (
        "Usa cuando hay que revisar o corregir un texto existente. No uses cuando se pide redactar desde cero.",
        "revis corrig correg mejor ortograf|texto carta correo mensaje comunicado borrador articulo parrafo",
        "Revisa este texto y explica los cambios. «Los informe llegaron ayer.»",
        """1. Identifica el propósito y conserva la voz, los nombres y las cifras.
2. Corrige ortografía, gramática y claridad. Compara con el original para detectar cambios de sentido.
3. Pide el texto si falta. Si una frase admite varias lecturas, conserva su sentido original y señala la duda.

## Resultado
Secciones: Texto revisado | Cambios
Incluye el texto completo y una lista breve de correcciones."""),
    "organizar-archivos": (
        "Usa cuando se pide organizar archivos en carpetas por tipo o fecha. No uses cuando solo hay que leer un archivo.",
        "organiz orden clasific agrup distribuy mueve|archivo carpeta descarga fichero",
        "Propón cómo organizar los archivos de la carpeta adjunta por tipo, sin moverlos.",
        """1. Revisa el inventario autorizado y propone una correspondencia entre origen y destino.
2. Respeta el alcance solicitado y las aprobaciones. Evita sobrescribir o borrar archivos. Verifica cada traslado.
3. Si falta acceso, hay colisiones o falla un traslado, detente y señala qué queda pendiente antes de reintentar.

## Resultado
Secciones: Organización | Pendientes
Distingue movimientos propuestos y verificados, con origen y destino."""),
}
_IDS = {hashlib.sha256(("antares/starter/" + name).encode()).hexdigest()[:24]: name for name in _STARTERS}
_lock = threading.Lock()


def _settings(library: Path) -> Path:
    return library.parent / "skill-reviews" / "starters.json"


def _disabled(library: Path) -> set[str]:
    try:
        state = json.loads(_settings(library).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return set()
    if not isinstance(state, dict) or state.get("version") != 1 or not isinstance(state.get("disabled"), list) \
            or not all(isinstance(value, str) for value in state["disabled"]):
        raise ValueError("Registro de habilidades iniciales incompatible")
    return set(state["disabled"])


def _entry(key: str, enabled: bool) -> JsonObject:
    name = _IDS[key]
    description, triggers, example, _ = _STARTERS[name]
    return {"id": key, "name": name, "description": description, "provenance": "starter",
            "review_status": "approved", "enabled": enabled, "example": example,
            "triggers": [group.split() for group in triggers.split("|")]}


def catalog(library: Path, *, manage: bool = False) -> list[JsonObject]:
    disabled = _disabled(library)
    return [_entry(key, key not in disabled) for key in _IDS if manage or key not in disabled]


def matches(library: Path, query: str, allowed: list[str] | None) -> list[JsonObject]:
    query = query.strip()
    if len(query) < 3:
        return []
    words = re.findall("[a-z]+", unicodedata.normalize("NFD", query.casefold()).encode("ascii", "ignore").decode())
    result = []
    for item in catalog(library):
        if allowed is not None and item["id"] not in allowed:
            continue
        groups = item.pop("triggers")
        if query.casefold() in item["name"] or all(any(word.startswith(tuple(group)) for word in words) for group in groups):
            del item["example"]
            result.append(item)
    return result


def detail(library: Path, key: object, *, manage: bool = False) -> JsonObject | None:
    if not isinstance(key, str) or key not in _IDS:
        return None
    item = _entry(key, key not in _disabled(library))
    if not manage and not item["enabled"]:
        raise ValueError("Esta habilidad está desactivada")
    body = _STARTERS[item["name"]][3]
    digest = hashlib.sha256((item["description"] + "\n" + body).encode()).hexdigest()
    return {"skill": item, "hash": digest, "pending": False, "files": [], "body": body}


def toggle(library: Path, key: str, expected: str, enabled: bool) -> JsonObject:
    with _lock:
        review = detail(library, key, manage=True)
        if not review or review["hash"] != expected or type(enabled) is not bool:
            raise ValueError("Revisa la habilidad inicial antes de cambiar su estado")
        disabled = _disabled(library)
        if enabled:
            disabled.discard(key)
        else:
            disabled.add(key)
        atomic_write_json(_settings(library), {"version": 1, "disabled": sorted(disabled)})
        return {"skill": _entry(key, enabled), "approved": True}
