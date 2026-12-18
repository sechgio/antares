from __future__ import annotations

import copy
import json
import logging
import math
import re
import uuid
from typing import Any

from backend.core.exceptions import UnsupportedFormatVersionError
from backend.utils.document_schema import read_document_schema
from backend.utils.paths import resource_path
from backend.utils.timestamps import utc_now_iso


def _load_canvas_schema() -> dict[str, Any]:  # allowlist: dict[str, Any]
    return read_document_schema(resource_path("shared/canvas-schema.json"), ("layerTypes", "a4", "guideAxes"))


_SCHEMA = _load_canvas_schema()
DOCUMENT_VERSION: int = int(_SCHEMA["documentVersion"])
ALLOWED_LAYER_TYPES = frozenset(str(x) for x in _SCHEMA["layerTypes"])
ALLOWED_GUIDE_AXES = frozenset(str(x) for x in _SCHEMA["guideAxes"])
A4_WIDTH_MM = int(_SCHEMA["a4"]["widthMm"])
A4_HEIGHT_MM = int(_SCHEMA["a4"]["heightMm"])
MAX_LEGACY_MIGRATION_PAGES = 100


def _new_id() -> str:
    return str(uuid.uuid4())


def _finite_float(raw: Any) -> float:
    """``float()`` que rechaza valores no finitos.

    JSON no tiene literal para ``Infinity``/``NaN``: un flotante no finito
    serializado deja en disco un token que ningún parser estricto (Electron,
    Postgres) puede leer, es decir, el documento queda ilegible para siempre.
    Lanza ``ValueError`` para que lo absorba la rama de fallback de cada sitio.
    """
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError(f"valor no finito: {value!r}")
    return value


def _finite_int(raw: Any) -> int:
    """``int()`` que convierte ``OverflowError`` en ``ValueError``.

    ``int(float("inf"))`` lanza ``OverflowError``, que los ``except
    (TypeError, ValueError)`` de los sitios de coerción no captura.
    """
    try:
        return int(raw)
    except OverflowError as exc:
        raise ValueError(f"valor no finito: {raw!r}") from exc


def create_empty_document(*, name: str = "Sin título") -> dict[str, Any]:  # allowlist: dict[str, Any]
    doc_id = _new_id()
    page_id = _new_id()
    return {
        "version": DOCUMENT_VERSION,
        "id": doc_id,
        "name": name.strip() or "Sin título",
        "updatedAt": utc_now_iso(),
        "page": {"widthMm": A4_WIDTH_MM, "heightMm": A4_HEIGHT_MM},
        "pages": [{"id": page_id, "name": "Página 1"}],
        "settings": {},
        "guides": [],
        "styles": [],
        "layers": [
            {
                "id": _new_id(),
                "type": "frame",
                "name": "Página A4",
                "value": "",
                "locked": True,
                "pageIndex": 0,
                "cssVars": {
                    "--width": f"{A4_WIDTH_MM}mm",
                    "--height": f"{A4_HEIGHT_MM}mm",
                    "--translate-x": "0mm",
                    "--translate-y": "0mm",
                    "--background-color": "#ffffff",
                },
            }
        ],
        "fields": [],
    }


_GEOMETRY_CSS_DEFAULTS = {
    "--width": "40mm",
    "--height": "10mm",
    "--translate-x": "10mm",
    "--translate-y": "10mm",
}


def _normalize_css_vars(raw: Any, *, with_geometry_defaults: bool = True) -> dict[str, str]:
    if not isinstance(raw, dict):
        return dict(_GEOMETRY_CSS_DEFAULTS) if with_geometry_defaults else {}
    out: dict[str, str] = {}
    for key, value in raw.items():
        if isinstance(key, str) and isinstance(value, (str, int, float)):
            out[key] = str(value)
    if with_geometry_defaults:
        for key, value in _GEOMETRY_CSS_DEFAULTS.items():
            out.setdefault(key, value)
    return out


def _normalize_grid_rules(raw: Any) -> list[dict[str, int]]:
    rules: list[dict[str, int]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            rules.append(
                {
                    "whenImages": _finite_int(item.get("whenImages", 0)),
                    "cols": _finite_int(item.get("cols", 1)),
                    "rows": _finite_int(item.get("rows", 1)),
                }
            )
        except (TypeError, ValueError):
            logging.getLogger(__name__).warning("Canvas descartó una regla de distribución de imágenes inválida.")
            continue
    return rules


def _normalize_str_mapping(raw: Any) -> dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    return {
        str(k): str(v)
        for k, v in raw.items()
        if isinstance(k, str) and isinstance(v, (str, int, float))
    }


def _normalize_meta(raw: Any) -> dict[str, Any] | None:  # allowlist: dict[str, Any]
    if not isinstance(raw, dict):
        return None
    cleaned: dict[str, Any] = {}  # allowlist: dict[str, Any]
    if "key" in raw:
        cleaned["key"] = str(raw["key"])
    if "fallback" in raw:
        cleaned["fallback"] = str(raw["fallback"])
    if raw.get("side") in ("left", "right"):
        cleaned["side"] = raw["side"]
    for int_key in ("index", "cols", "rows", "imagesPerPage"):
        if int_key in raw:
            try:
                cleaned[int_key] = _finite_int(raw[int_key])
            except (TypeError, ValueError):
                cleaned[int_key] = 0
    if "gapMm" in raw:
        try:
            cleaned["gapMm"] = _finite_float(raw["gapMm"])
        except (TypeError, ValueError):
            cleaned["gapMm"] = 2.0
    for bool_key in ("showDate", "showCoords", "showFilename", "checked"):
        if bool_key in raw:
            value = raw[bool_key]
            if isinstance(value, str):
                cleaned[bool_key] = value.strip().lower() not in ("", "0", "false", "no", "off")
            else:
                cleaned[bool_key] = bool(value)
    if "rowsData" in raw and raw["rowsData"] is not None:
        rows_text = str(raw["rowsData"])
        try:
            parsed_rows = json.loads(rows_text)
        except (TypeError, ValueError):
            parsed_rows = None
        if isinstance(parsed_rows, dict) and isinstance(parsed_rows.get("cells"), list):
            cleaned["rowsData"] = rows_text
    if isinstance(raw.get("rules"), list):
        rules = _normalize_grid_rules(raw["rules"])
        if rules:
            cleaned["rules"] = rules
    if isinstance(raw.get("path"), dict):
        raw_path = raw["path"]
        if isinstance(raw_path.get("points"), list):
            cleaned_points = []
            for pt in raw_path["points"]:
                if not isinstance(pt, dict):
                    continue
                try:
                    pt_dict: dict[str, Any] = {  # allowlist: dict[str, Any]
                        "x": _finite_float(pt.get("x", 0)),
                        "y": _finite_float(pt.get("y", 0)),
                    }
                    for handle_key in ("hin", "hout"):
                        handle = pt.get(handle_key)
                        if isinstance(handle, dict):
                            pt_dict[handle_key] = {
                                "x": _finite_float(handle.get("x", 0)),
                                "y": _finite_float(handle.get("y", 0)),
                            }
                        elif handle is None and handle_key in pt:
                            pt_dict[handle_key] = None

                    cleaned_points.append(pt_dict)
                except (TypeError, ValueError):
                    logging.getLogger(__name__).warning("Canvas descartó un punto inválido del trazado.")
                    continue
            path_dict: dict[str, Any] = {"points": cleaned_points}  # allowlist: dict[str, Any]
            if "closed" in raw_path:
                path_dict["closed"] = bool(raw_path["closed"])
            cleaned["path"] = path_dict
    for track_key in ("colTracks", "rowTracks"):
        tracks = _normalize_track_list(raw.get(track_key))
        if tracks is not None:
            cleaned[track_key] = tracks
    auto_layout = _normalize_auto_layout(raw.get("autoLayout"))
    if auto_layout is not None:
        cleaned["autoLayout"] = auto_layout
    for constraint_key in ("constraintH", "constraintV"):
        constraint = _normalize_frame_constraint(raw.get(constraint_key))
        if constraint is not None:
            cleaned[constraint_key] = constraint
    instance_of = raw.get("instanceOf")
    if isinstance(instance_of, str) and instance_of.strip():
        cleaned["instanceOf"] = instance_of.strip()
    override_vars = raw.get("overrideVars")
    if isinstance(override_vars, dict):
        ov = _normalize_css_vars(override_vars, with_geometry_defaults=False)
        if ov:
            cleaned["overrideVars"] = ov
    variant = raw.get("variant")
    if isinstance(variant, str) and variant.strip():
        cleaned["variant"] = variant.strip()
    component_id = raw.get("componentId")
    if isinstance(component_id, str) and component_id.strip():
        cleaned["componentId"] = component_id.strip()
    variants_raw = raw.get("variants")
    if isinstance(variants_raw, dict):
        variants_out: dict[str, dict[str, str]] = {}
        for key, value in variants_raw.items():
            if not isinstance(key, str) or not key.strip():
                continue
            if not isinstance(value, dict):
                continue
            patch = _normalize_css_vars(value, with_geometry_defaults=False)
            if patch:
                variants_out[key.strip()] = patch
        if variants_out:
            cleaned["variants"] = variants_out
    mask_layer_id = raw.get("maskLayerId")
    if isinstance(mask_layer_id, str) and mask_layer_id.strip():
        cleaned["maskLayerId"] = mask_layer_id.strip()
    for sizing_key in ("layoutSizingMain", "layoutSizingCross"):
        if raw.get(sizing_key) in _CHILD_LAYOUT_SIZINGS:
            cleaned[sizing_key] = raw[sizing_key]
    if isinstance(raw.get("variantProps"), dict):
        vprops = {
            str(k).strip(): str(v).strip()
            for k, v in raw["variantProps"].items()
            if isinstance(k, str) and k.strip() and isinstance(v, (str, int, float))
        }
        if vprops:
            cleaned["variantProps"] = vprops
    variant_binding = _normalize_variant_binding(raw.get("variantBinding"))
    if variant_binding is not None:
        cleaned["variantBinding"] = variant_binding
    ops_out = _normalize_boolean_ops(raw.get("ops"))
    if ops_out is not None:
        cleaned["ops"] = ops_out
    return cleaned or None


_ALLOWED_BOOLEAN_OPS = frozenset({"union", "subtract", "intersect", "exclude"})
_CHILD_LAYOUT_SIZINGS = frozenset({"fixed", "hug", "fill"})


def _normalize_variant_binding(raw: Any) -> dict[str, Any] | None:  # allowlist: dict[str, Any]
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}  # allowlist: dict[str, Any]
    if isinstance(raw.get("fieldKey"), str) and raw["fieldKey"].strip():
        out["fieldKey"] = raw["fieldKey"].strip()
    if isinstance(raw.get("fallbackVariant"), str) and raw["fallbackVariant"].strip():
        out["fallbackVariant"] = raw["fallbackVariant"].strip()
    mapping = _normalize_str_mapping(raw.get("mapping"))
    if mapping:
        out["mapping"] = mapping
    if isinstance(raw.get("propBindings"), dict):
        prop_bindings: dict[str, Any] = {}  # allowlist: dict[str, Any]
        for pk, pv in raw["propBindings"].items():
            if isinstance(pk, str) and pk.strip() and isinstance(pv, dict):
                p_out: dict[str, Any] = {}  # allowlist: dict[str, Any]
                if isinstance(pv.get("fieldKey"), str) and pv["fieldKey"].strip():
                    p_out["fieldKey"] = pv["fieldKey"].strip()
                if pv.get("fallback") is not None:
                    p_out["fallback"] = str(pv["fallback"])
                p_map = _normalize_str_mapping(pv.get("mapping"))
                if p_map:
                    p_out["mapping"] = p_map
                if p_out:
                    prop_bindings[pk.strip()] = p_out
        if prop_bindings:
            out["propBindings"] = prop_bindings
    return out or None


def _normalize_boolean_ops(raw: Any) -> list[dict[str, str]] | None:
    if not isinstance(raw, list) or not raw:
        return None
    ops_out: list[dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        op = item.get("op")
        layer_id = item.get("layerId")
        if op not in _ALLOWED_BOOLEAN_OPS:
            continue
        if not isinstance(layer_id, str) or not layer_id.strip():
            continue
        ops_out.append({"op": str(op), "layerId": layer_id.strip()})
    return ops_out or None


_AUTO_LAYOUT_ALIGNS = frozenset({"start", "center", "end", "stretch"})
_FRAME_CONSTRAINTS = frozenset({"start", "end", "center", "scale"})


def _normalize_auto_layout(raw: Any) -> dict[str, Any] | None:  # allowlist: dict[str, Any]
    if not isinstance(raw, dict):
        return None
    direction = raw.get("direction")
    if direction not in ("row", "col"):
        return None
    sizing = raw.get("sizing")
    if sizing not in ("hug", "fixed"):
        return None
    align_main = raw.get("alignMain")
    align_cross = raw.get("alignCross")
    if align_main not in _AUTO_LAYOUT_ALIGNS or align_cross not in _AUTO_LAYOUT_ALIGNS:
        return None
    try:
        gap_mm = _finite_float(raw["gapMm"])
        pad_mm = _finite_float(raw["padMm"])
    except (KeyError, TypeError, ValueError):
        logging.getLogger(__name__).warning("Canvas no pudo interpretar la separación o el margen de la distribución automática.")
        return None
    if gap_mm < 0 or pad_mm < 0:
        return None
    res: dict[str, Any] = {  # allowlist: dict[str, Any]
        "direction": direction,
        "gapMm": gap_mm,
        "padMm": pad_mm,
        "alignMain": align_main,
        "alignCross": align_cross,
        "sizing": sizing,
    }
    for pad_key in ("padTopMm", "padRightMm", "padBottomMm", "padLeftMm"):
        if pad_key in raw and raw[pad_key] is not None:
            try:
                v = _finite_float(raw[pad_key])
                if v >= 0:
                    res[pad_key] = v
            except (TypeError, ValueError):
                logging.getLogger(__name__).warning("Canvas ignoró un margen lateral inválido.")
    if isinstance(raw.get("wrap"), bool):
        res["wrap"] = raw["wrap"]
    if "crossGapMm" in raw and raw["crossGapMm"] is not None:
        try:
            v = _finite_float(raw["crossGapMm"])
            if v >= 0:
                res["crossGapMm"] = v
        except (TypeError, ValueError):
            logging.getLogger(__name__).warning("Canvas ignoró una distancia de cruce inválida.")
    return res


def _normalize_frame_constraint(raw: Any) -> str | None:
    if raw in _FRAME_CONSTRAINTS:
        return str(raw)
    return None


def _normalize_track_list(raw: Any) -> list[float] | None:
    if not isinstance(raw, list) or not raw:
        return None
    tracks: list[float] = []
    for item in raw:
        try:
            value = _finite_float(item)
        except (TypeError, ValueError):
            logging.getLogger(__name__).warning("Canvas no pudo interpretar la secuencia de medidas.")
            return None
        if value <= 0:
            return None
        tracks.append(value)
    return tracks


def _normalize_layer(raw: Any) -> dict[str, Any] | None:  # allowlist: dict[str, Any]
    if not isinstance(raw, dict):
        return None
    layer_type = str(raw.get("type", "text"))
    if layer_type not in ALLOWED_LAYER_TYPES:
        return None
    layer: dict[str, Any] = {  # allowlist: dict[str, Any]
        "id": str(raw.get("id") or _new_id()),
        "type": layer_type,
        "name": str(raw.get("name") or layer_type).strip() or layer_type,
        "value": "" if raw.get("value") is None else str(raw.get("value")),
        "locked": bool(raw.get("locked", False)),
        "cssVars": _normalize_css_vars(raw.get("cssVars")),
    }
    if raw.get("parentId"):
        layer["parentId"] = str(raw["parentId"])
    if "visible" in raw:
        layer["visible"] = bool(raw["visible"])
    try:
        layer["pageIndex"] = _finite_int(raw.get("pageIndex", 0))
    except (TypeError, ValueError):
        layer["pageIndex"] = 0
    meta = _normalize_meta(raw.get("meta"))
    if meta:
        layer["meta"] = meta
    for key in ("fillStyleId", "textStyleId", "effectStyleId"):
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            layer[key] = val.strip()
    return layer


def _normalize_fields(raw: Any) -> list[dict[str, str]]:
    if not isinstance(raw, list):
        return []
    fields: list[dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "").strip()
        if not key:
            continue
        fields.append(
            {
                "id": str(item.get("id") or _new_id()),
                "key": key,
                "label": str(item.get("label") or key).strip() or key,
            }
        )
    return fields


def _normalize_pages(raw: Any) -> list[dict[str, str]]:
    if not isinstance(raw, list) or not raw:
        return [{"id": _new_id(), "name": "Página 1"}]
    pages: list[dict[str, str]] = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            continue
        pages.append(
            {
                "id": str(item.get("id") or _new_id()),
                "name": str(item.get("name") or f"Página {index + 1}").strip() or f"Página {index + 1}",
            }
        )
    return pages or [{"id": _new_id(), "name": "Página 1"}]


def _images_per_page(settings: Any) -> int | None:
    if "imagesPerPage" not in settings:
        return None
    try:
        return max(1, _finite_int(settings["imagesPerPage"]))
    except (TypeError, ValueError):
        logging.getLogger(__name__).warning("Canvas ignoró una cantidad de imágenes por página inválida.")
        return None


def _normalize_settings(raw: Any) -> dict[str, Any]:  # allowlist: dict[str, Any]
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}  # allowlist: dict[str, Any]
    if (count := _images_per_page(raw)) is not None:
        out["imagesPerPage"] = count
    if "showRulers" in raw:
        out["showRulers"] = bool(raw["showRulers"])
    if "snapToGrid" in raw:
        out["snapToGrid"] = bool(raw["snapToGrid"])
    if "gridSizeMm" in raw:
        try:
            size = _finite_float(raw["gridSizeMm"])
            if size > 0:
                out["gridSizeMm"] = size
        except (TypeError, ValueError):
            logging.getLogger(__name__).warning("Canvas ignoró el tamaño de cuadrícula inválido.")
    if "pageMarginMm" in raw:
        try:
            margin = _finite_float(raw["pageMarginMm"])
            if margin >= 0:
                out["pageMarginMm"] = margin
        except (TypeError, ValueError):
            logging.getLogger(__name__).warning("Canvas ignoró el margen de página inválido.")
    if isinstance(raw.get("gridRules"), list):
        rules = _normalize_grid_rules(raw["gridRules"])
        if rules:
            out["gridRules"] = rules
    return out


_STYLE_KINDS = frozenset({"color", "text", "effect"})


def _normalize_styles(raw: Any) -> list[dict[str, Any]]:  # allowlist: dict[str, Any]
    if not isinstance(raw, list):
        return []
    styles: list[dict[str, Any]] = []  # allowlist: dict[str, Any]
    for item in raw:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "")
        if kind not in _STYLE_KINDS:
            continue
        style_id = str(item.get("id") or "").strip() or _new_id()
        name = str(item.get("name") or kind).strip() or kind
        css = _normalize_css_vars(item.get("cssVars"), with_geometry_defaults=False)
        styles.append({"id": style_id, "name": name, "kind": kind, "cssVars": css})
    return styles


def _normalize_guides(raw: Any, last_page: int) -> list[dict[str, Any]]:  # allowlist: dict[str, Any]
    if not isinstance(raw, list):
        return []
    guides: list[dict[str, Any]] = []  # allowlist: dict[str, Any]
    for item in raw:
        if not isinstance(item, dict):
            continue
        axis = item.get("axis")
        if axis not in ALLOWED_GUIDE_AXES:
            continue
        pos_raw = item.get("posMm", 0)
        if isinstance(pos_raw, bool) or not isinstance(pos_raw, (int, float, str)):
            continue
        try:
            pos_mm = _finite_float(pos_raw)
        except (TypeError, ValueError):
            logging.getLogger(__name__).warning("Canvas descartó una guía con posición inválida.")
            continue
        guide_id = str(item.get("id") or "").strip() or _new_id()
        page_raw = item.get("pageIndex", 0)
        if isinstance(page_raw, bool):
            page_index = 0
        else:
            try:
                page_index = _finite_int(page_raw)
            except (TypeError, ValueError):
                page_index = 0
        page_index = max(0, min(page_index, last_page))
        guides.append({"id": guide_id, "axis": axis, "posMm": pos_mm, "pageIndex": page_index})
    return guides


def normalize_document(raw: Any) -> dict[str, Any]:  # allowlist: dict[str, Any]
    if not isinstance(raw, dict):
        return create_empty_document()

    version_raw = raw.get("version")
    if (
        isinstance(version_raw, (int, float))
        and not isinstance(version_raw, bool)
        and version_raw > DOCUMENT_VERSION
    ):
        raise UnsupportedFormatVersionError(
            f"El documento Canvas usa el formato v{int(version_raw)}, más reciente que v{DOCUMENT_VERSION}; actualiza Antares para abrirlo"
        )

    page_raw: Any = raw.get("page")
    if not isinstance(page_raw, dict):
        page_raw = {}
    try:
        width_mm = _finite_int(page_raw.get("widthMm", A4_WIDTH_MM))
    except (TypeError, ValueError):
        width_mm = A4_WIDTH_MM
    try:
        height_mm = _finite_int(page_raw.get("heightMm", A4_HEIGHT_MM))
    except (TypeError, ValueError):
        height_mm = A4_HEIGHT_MM

    layers_in = raw.get("layers")
    layers: list[dict[str, Any]] = []  # allowlist: dict[str, Any]
    if isinstance(layers_in, list):
        for item in layers_in:
            layer = _normalize_layer(item)
            if layer is not None:
                layers.append(layer)
    if not layers:
        layers = create_empty_document()["layers"]

    updated_raw = raw.get("updatedAt")
    updated_at = updated_raw.strip() if isinstance(updated_raw, str) else ""

    raw_pages = raw.get("pages")
    pages = _normalize_pages(raw_pages)
    is_legacy_no_pages = not isinstance(raw_pages, list) or len(raw_pages) == 0
    if is_legacy_no_pages:
        try:
            max_idx = max(layer["pageIndex"] for layer in layers)
        except (TypeError, ValueError):
            max_idx = 0
        max_idx = min(max_idx, MAX_LEGACY_MIGRATION_PAGES - 1)
        if max_idx >= len(pages):
            for i in range(len(pages), max_idx + 1):
                pages.append({"id": _new_id(), "name": f"Página {i + 1}"})
    last_page = len(pages) - 1
    layers = [
        {**layer, "pageIndex": min(max(0, layer["pageIndex"]), last_page)} for layer in layers
    ]

    valid_ids = {layer["id"] for layer in layers}
    for layer in layers:
        parent = layer.get("parentId")
        if parent and (parent not in valid_ids or parent == layer["id"]):
            layer.pop("parentId", None)

    parent_of = {layer["id"]: layer.get("parentId") for layer in layers}
    visited: set[str] = set()
    cycle_nodes: set[str] = set()
    for layer in layers:
        if layer["id"] in visited:
            continue
        if not layer.get("parentId"):
            visited.add(layer["id"])
            continue
        path: list[str] = []
        path_index: dict[str, int] = {}
        cursor = layer["id"]
        while cursor and cursor in parent_of and cursor not in visited:
            repeated_at = path_index.get(cursor)
            if repeated_at is not None:
                cycle_node = path[repeated_at]
                cycle_nodes.add(cycle_node)
                parent_of[cycle_node] = None
                break
            path_index[cursor] = len(path)
            path.append(cursor)
            cursor = parent_of.get(cursor)
        visited.update(path)
    for layer in layers:
        if layer["id"] in cycle_nodes:
            layer.pop("parentId", None)

    for layer in layers:
        meta = layer.get("meta")
        if not isinstance(meta, dict):
            continue
        ops = meta.get("ops")
        if not isinstance(ops, list):
            continue
        kept = [
            entry
            for entry in ops
            if isinstance(entry, dict)
            and entry.get("layerId") != layer["id"]
            and entry.get("layerId") in valid_ids
        ]
        if len(kept) != len(ops):
            if kept:
                meta["ops"] = kept
            else:
                meta.pop("ops", None)

    return {
        "version": DOCUMENT_VERSION,
        "id": str(raw.get("id") or _new_id()),
        "name": str(raw.get("name") or "Sin título").strip() or "Sin título",
        "updatedAt": updated_at or utc_now_iso(),
        "page": {"widthMm": max(1, width_mm), "heightMm": max(1, height_mm)},
        "pages": pages,
        "settings": _normalize_settings(raw.get("settings")),
        "guides": _normalize_guides(raw.get("guides"), last_page),
        "styles": _normalize_styles(raw.get("styles")),
        "layers": layers,
        "fields": _normalize_fields(raw.get("fields")),
    }


def next_copy_name(name: str, existing_names: set[str] | None = None) -> str:
    taken = existing_names or set()
    raw = (name or "").strip() or "Sin título"
    base = re.sub(r"(?: \(copia(?: \d+)?\))+$", "", raw).strip() or raw
    candidate = f"{base} (copia)"
    n = 2
    while candidate in taken:
        candidate = f"{base} (copia {n})"
        n += 1
    return candidate


def duplicate_document(
    source: dict[str, Any],  # allowlist: dict[str, Any]
    *,
    name: str | None = None,
    existing_names: set[str] | None = None,
) -> dict[str, Any]:  # allowlist: dict[str, Any]
    doc = normalize_document(copy.deepcopy(source))
    doc["id"] = _new_id()
    doc["updatedAt"] = utc_now_iso()
    if name is not None and str(name).strip():
        doc["name"] = str(name).strip()
    else:
        doc["name"] = next_copy_name(doc["name"], existing_names)
    id_map: dict[str, str] = {}
    for layer in doc["layers"]:
        new_id = _new_id()
        id_map[layer["id"]] = new_id
        layer["id"] = new_id
    for layer in doc["layers"]:
        parent = layer.get("parentId")
        if parent:
            if parent in id_map:
                layer["parentId"] = id_map[parent]
            else:
                layer.pop("parentId", None)
        meta = layer.get("meta")
        if isinstance(meta, dict):
            for key in ("instanceOf", "componentId", "maskLayerId"):
                val = meta.get(key)
                if isinstance(val, str) and val in id_map:
                    meta[key] = id_map[val]
            ops = meta.get("ops")
            if isinstance(ops, list):
                for entry in ops:
                    if not isinstance(entry, dict):
                        continue
                    lid = entry.get("layerId")
                    if isinstance(lid, str) and lid in id_map:
                        entry["layerId"] = id_map[lid]
    for field in doc["fields"]:
        field["id"] = _new_id()
    for page in doc.get("pages") or []:
        page["id"] = _new_id()
    return doc
