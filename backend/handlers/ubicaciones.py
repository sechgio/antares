from __future__ import annotations

import contextlib
import json
import logging
import os
import tempfile
import time
import urllib
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from backend.core.exceptions import ValidationError
from backend.core.observability import bind_context, log_event
from backend.core.ubicaciones import cache as _ubic_cache
from backend.core.ubicaciones import client as _ubic_client
from backend.core.ubicaciones import composer as _ubic_composer
from backend.core.ubicaciones import consolidator as _ubic_consolidator
from backend.core.ubicaciones import geocode as _ubic_geocode
from backend.core.ubicaciones.batch import (
    MAX_BATCH_ROWS,
    BatchRow,
    attach_consolidated,
    batch_action,
    batch_revision,
    batch_rows,
    check_file_revision,
    empty_export_result,
    make_row,
    omitted_row_count,
    open_pdf,
    process_batch_rows,
    record_render,
    review_batch,
    row_selector,
)
from backend.core.ubicaciones.cache import (
    _cache_lock,
    _compose_and_cache_preview,
    _composed_preview_key,
    _get_cached_map_screenshot,
    _load_excel_data,
    _manual_preview_ctx,
    _map_cache_key,
    _map_screenshot_cache,
    _map_screenshot_working_cache,
    _preview_composed_cache,
    _spawn_prefetch,
    _sync_excel_context,
)
from backend.core.ubicaciones.client import (
    _MAX_MAP_ZOOM,
    _MAX_RENDER_WORKERS,
    _MIN_MAP_ZOOM,
    _coerce_coord,
    _is_na,
)
from backend.core.ubicaciones.composer import (
    _extract_row_data,
    _unique_pdf_filename,
    generar_imagen_ubicacion,
)
from backend.core.ubicaciones.consolidator import (
    _save_consolidated_writer,
    append_page_to_writer,
    close_consolidated_writer,
    create_consolidated_writer,
)
from backend.handlers.common import with_locale
from backend.utils.secondary_errors import report_secondary_failure

logger = logging.getLogger(__name__)


def _export_legacy_ubicaciones_surface() -> None:
    module_globals = globals()
    module_globals.setdefault("urllib", urllib)
    for submodule in (_ubic_cache, _ubic_client, _ubic_composer, _ubic_consolidator):
        for name in submodule.__all__:
            module_globals.setdefault(name, getattr(submodule, name))


_export_legacy_ubicaciones_surface()


def _map_opts_from_payload(payload: dict) -> dict[str, Any]:  # allowlist: dict[str, Any]
    zoom = payload.get("zoom")
    if zoom is not None and (
        isinstance(zoom, bool)
        or not isinstance(zoom, int)
        or not _MIN_MAP_ZOOM <= zoom <= _MAX_MAP_ZOOM
    ):
        raise ValueError(f"El zoom debe ser un entero entre {_MIN_MAP_ZOOM} y {_MAX_MAP_ZOOM}.")
    return {
        "provider": payload.get("provider"),
        "zoom": zoom,
        "api_key": payload.get("api_key"),
    }


def _manual_datos(manual_data: dict) -> dict[str, Any]:  # allowlist: dict[str, Any]
    return {
        "cod_componente": str(manual_data.get("cod_componente", "")).strip(),
        "direccion": str(manual_data.get("direccion", "")).strip(),
        "localidad": str(manual_data.get("localidad", "")).strip(),
        "distrito": str(manual_data.get("distrito", "")).strip(),
        "lat": _coerce_coord(manual_data.get("lat"), limit=90),
        "lon": _coerce_coord(manual_data.get("lon"), limit=180),
    }


def _geocode_opts_from_payload(payload: dict) -> tuple[bool, str | None]:
    enabled = payload.get("geocode") is True
    raw_country = payload.get("geocodeCountry")
    country = _ubic_geocode.normalize_country(raw_country)
    if enabled and raw_country and country is None:
        raise ValueError("El país debe ser un código ISO de dos letras, por ejemplo 'pe'.")
    return enabled, country


def _has_address_columns(col_dir: Any, col_loc: Any, col_dist: Any) -> bool:
    return bool(col_dir or col_loc or col_dist)


def _try_geocode(datos: dict, *, enabled: bool, country: str | None) -> tuple[float, float] | None:
    if not enabled:
        return None
    query = _ubic_geocode.build_geocode_query(
        datos.get("direccion"), datos.get("localidad"), datos.get("distrito")
    )
    if not query:
        return None
    return _ubic_geocode.geocode_address(
        query, country=country, require_street=bool(str(datos.get("direccion", "")).strip()),
    )


def _geocode_failure(datos: dict) -> dict[str, str]:
    query = _ubic_geocode.build_geocode_query(
        datos.get("direccion"), datos.get("localidad"), datos.get("distrito")
    )
    return {
        "cod_componente": str(datos.get("cod_componente", "")),
        "motivo": "not_found" if query else "missing_address",
    }


def _preview_coordinate_error(
    datos: dict, *, geocode_enabled: bool, details: dict[str, int] | None,
) -> ValueError | ValidationError:
    message = "La fila no tiene coordenadas validas."
    if geocode_enabled:
        if _geocode_failure(datos)["motivo"] == "missing_address":
            message = "La fila no tiene coordenadas ni una dirección para geocodificar."
        else:
            message = "No se pudo geocodificar la dirección; revise la dirección o la conexión."
    return ValidationError(message, details=details) if details is not None else ValueError(message)


@with_locale
def handle_preview_ubicacion(payload: dict) -> dict[str, Any]:  # allowlist: dict[str, Any]
    excel_path = payload.get("excelPath")
    manual_data = payload.get("manualData")
    formato = payload.get("formato", "vertical")
    row_index = payload.get("rowIndex", 0)
    recompose_only = bool(payload.get("recomposeOnly", False))
    map_opts = _map_opts_from_payload(payload)
    custom_styles = payload.get("customStyles") or None
    geocode_enabled, geocode_country = _geocode_opts_from_payload(payload)
    row_details = None

    if not excel_path and not manual_data:
        raise ValueError("Falta la ruta del Excel o datos manuales.")

    if manual_data:
        datos = _manual_datos(manual_data)
        total_filas = 1
        row_index = 0
    else:
        if not isinstance(excel_path, str) or not excel_path:
            raise ValueError("Falta la ruta del Excel o datos manuales.")
        df, (col_cod, col_dir, col_loc, col_dist, col_lat, col_lon) = _load_excel_data(excel_path)
        total_filas = len(df)
        row_details = {"total_filas": total_filas}

        if (col_lat is None or col_lon is None) and not (
            geocode_enabled and _has_address_columns(col_dir, col_loc, col_dist)
        ):
            raise ValueError("El Excel debe tener columnas 'latitud' y 'longitud'.")

        if not 0 <= row_index < total_filas:
            raise ValidationError("No hay mas filas para previsualizar.", details=row_details)

        row = df.record(row_index)
        datos = _extract_row_data(row, row_index, col_cod, col_dir, col_loc, col_dist, col_lat, col_lon)
        excel_ctx = _sync_excel_context(excel_path)

    lat = _coerce_coord(datos["lat"], limit=90)
    lon = _coerce_coord(datos["lon"], limit=180)
    if lat is None or lon is None:
        geocoded = _try_geocode(datos, enabled=geocode_enabled, country=geocode_country)
        if geocoded is not None:
            lat, lon = geocoded
            datos["_geocoded_by"] = "nominatim"
    if lat is None or lon is None:
        raise _preview_coordinate_error(datos, geocode_enabled=geocode_enabled, details=row_details)
    datos["lat"] = lat
    datos["lon"] = lon

    preview_ctx: tuple[Any, ...] = _manual_preview_ctx(datos) if manual_data else excel_ctx
    if datos.get("_geocoded_by") == "nominatim":
        preview_ctx = (*preview_ctx, "nominatim", geocode_country, lat, lon)
    styles_hash = json.dumps(custom_styles, sort_keys=True) if custom_styles else ""
    composed_key = _composed_preview_key(preview_ctx, row_index, formato, styles_hash, map_opts)

    cached_preview = _preview_composed_cache.get(composed_key)
    if cached_preview is not None:
        cached_path = str(cached_preview.get("image_path") or "")
        if cached_path and Path(cached_path).is_file():
            return cached_preview
        with _cache_lock:
            _preview_composed_cache.pop(composed_key, None)

    if recompose_only:
        map_key = _map_cache_key(lat, lon, formato, preview=True, map_opts=map_opts)
        cached_map = _map_screenshot_cache.get(map_key) or _map_screenshot_working_cache.get(map_key)
        if cached_map is not None:
            data = _compose_and_cache_preview(
                preview_ctx,
                row_index,
                formato,
                datos,
                cached_map,
                total_filas,
                custom_styles=custom_styles,
                map_opts=map_opts,
            )
            return data

    screenshot_bytes = _get_cached_map_screenshot(lat, lon, formato, preview=True, map_opts=map_opts)
    data = _compose_and_cache_preview(
        preview_ctx,
        row_index,
        formato,
        datos,
        screenshot_bytes,
        total_filas,
        custom_styles=custom_styles,
        map_opts=map_opts,
    )

    _spawn_prefetch(
        preview_ctx,
        row_index,
        formato,
        datos,
        lat,
        lon,
        total_filas,
        custom_styles=custom_styles,
        map_opts=map_opts,
    )
    return data


def _read_batch_workbook(excel_path: str, geocode_enabled: bool, *, track: bool) -> tuple[list[dict], list[BatchRow], list[str]]:
    df, cols = _load_excel_data(excel_path)
    if track and len(df) > MAX_BATCH_ROWS:
        raise ValidationError(f"El lote admite hasta {MAX_BATCH_ROWS} filas. Divide el Excel en lotes menores.")
    _, col_dir, col_loc, col_dist, col_lat, col_lon = cols
    if (col_lat is None or col_lon is None) and not (
        geocode_enabled and _has_address_columns(col_dir, col_loc, col_dist)
    ):
        raise ValueError("El Excel debe tener columnas 'latitud' y 'longitud'.")
    records: list[dict] = []
    receipts: list[BatchRow] = []
    for index, row in df.records():
        datos = _extract_row_data(row, index, *cols)
        records.append(datos)
        if track:
            receipts.append(make_row(df.sheet_name, index, datos, "ready"))
    return records, receipts, [str(col).strip().casefold()[:128] for col in df.source_columns[:256]] if track else []


def _collect_results(
    valid_rows: list[dict], results: Iterator[tuple[bool, str | None]], receipts: list[BatchRow],
    output_dir: str, consolidado: bool, consolidated_writer: Any,
) -> tuple[int, int]:
    generados = 0
    fallidos = 0
    for row_data, (ok, page_path) in zip(valid_rows, results, strict=True):
        if not ok:
            record_render(row_data, receipts, False, None)
            fallidos += 1
            continue
        if consolidado and page_path is not None:
            try:
                append_page_to_writer(consolidated_writer, page_path)
            except Exception:
                logger.exception("Error agregando página al PDF consolidado; se omite")
                log_event(
                    logger,
                    logging.ERROR,
                    "ubicaciones.page_append_failed",
                    outcome="failed",
                    message="Error agregando página al PDF consolidado; se omite",
                )
                record_render(row_data, receipts, False, None)
                fallidos += 1
            else:
                generados += 1
                record_render(row_data, receipts, True, None, generados)
            finally:
                with report_secondary_failure("No se pudo retirar una página temporal de la exportación."):
                    os.remove(page_path)
        else:
            generados += 1
            if receipts and not consolidado:
                record_render(row_data, receipts, True, Path(output_dir, row_data["_out_filename"]))
    return generados, fallidos


@with_locale
def handle_generar_ubicaciones(payload: dict) -> dict[str, Any]:  # allowlist: dict[str, Any]
    excel_path = payload.get("excelPath")
    manual_data = payload.get("manualData")
    output_dir = payload.get("outputDir") or ""
    formato = payload.get("formato", "vertical")
    consolidado = payload.get("consolidado", False)
    map_opts = _map_opts_from_payload(payload)
    custom_styles = payload.get("customStyles") or None
    geocode_enabled, geocode_country = _geocode_opts_from_payload(payload)

    batch = batch_action(payload)
    if batch and batch["action"] == "open":
        return open_pdf(output_dir, batch.get("pdfReceipt"))
    review_only = bool(batch and batch["action"] == "review")
    if (not output_dir and not review_only) or (not excel_path and not manual_data):
        raise ValueError("Faltan rutas de entrada/salida o datos manuales.")
    if batch and (manual_data or (consolidado and batch["action"] == "retry")):
        raise ValidationError("La revisión requiere un Excel; reintentar filas requiere PDFs individuales.")
    if not batch:
        os.makedirs(output_dir, exist_ok=True)

    valid_rows: list[dict] = []
    total_filas = 1
    geocodificados = 0
    geocode_failures: list[dict[str, str]] = []
    receipts: list[BatchRow] = []
    selected: set[int] | None = None

    if manual_data:
        datos = _manual_datos(manual_data)
        if _is_na(datos["lat"]) or _is_na(datos["lon"]):
            geocoded = _try_geocode(datos, enabled=geocode_enabled, country=geocode_country)
            if geocoded is not None:
                datos["lat"], datos["lon"] = geocoded
                datos["_geocoded_by"] = "nominatim"
                geocodificados += 1
            elif geocode_enabled:
                geocode_failures.append(_geocode_failure(datos))
        if not _is_na(datos["lat"]) and not _is_na(datos["lon"]):
            valid_rows.append(datos)
    else:
        if not isinstance(excel_path, str) or not excel_path:
            raise ValueError("Faltan rutas de entrada/salida o datos manuales.")
        revision = batch_revision(excel_path, batch) if batch else ""
        records, receipts, headers = _read_batch_workbook(excel_path, geocode_enabled, track=bool(batch))
        if review_only:
            return review_batch(records, receipts, geocode_enabled, revision, headers)
        if batch:
            check_file_revision(excel_path, revision)
            selected = row_selector(batch, receipts)
        total_filas = len(records) if selected is None else len(selected)
        valid_rows, geocodificados, geocode_failures = process_batch_rows(
            records, receipts, selected, geocode_enabled, geocode_country, _try_geocode, _geocode_failure,
        )

    omitted_rows = omitted_row_count(total_filas, len(valid_rows))
    if not valid_rows:
        return empty_export_result(output_dir, consolidado, omitted_rows, geocode_enabled, geocode_failures, receipts, selected)

    if batch:
        os.makedirs(output_dir, exist_ok=True)
    if not consolidado:
        used_stems = {entry.stem.casefold(): 1 for entry in Path(output_dir).iterdir() if entry.suffix.lower() == ".pdf"}
        for row_data in valid_rows:
            row_data["_out_filename"] = _unique_pdf_filename(row_data["cod_componente"], used_stems)

    consolidated_writer: Any | None = None
    consolidated_temp_dir: str | None = None
    if consolidado:
        consolidated_writer = create_consolidated_writer()

    def _render_one(d: dict) -> tuple[bool, str | None]:
        log_event(logger, logging.INFO, "ubicaciones.item_start", message=f"Procesando {d['cod_componente']} en {d['lat']}, {d['lon']}")
        t0 = time.perf_counter()
        ok = False
        try:
            if not consolidado:
                out_path = os.path.join(output_dir, d["_out_filename"])
                generar_imagen_ubicacion(d, out_path, formato, map_opts=map_opts, custom_styles=custom_styles, overwrite=False)
                ok = True
                return (True, None)
            if consolidated_temp_dir is None:
                raise RuntimeError("No se pudo crear el directorio temporal del PDF consolidado.")
            fd, tmp_name = tempfile.mkstemp(
                suffix=".pdf",
                prefix="antares_page_",
                dir=consolidated_temp_dir,
            )
            os.close(fd)
            try:
                generar_imagen_ubicacion(d, tmp_name, formato, map_opts=map_opts, custom_styles=custom_styles)
                ok = True
                return (True, tmp_name)
            except Exception:
                with report_secondary_failure("No se pudo limpiar el archivo temporal de la exportación."):
                    os.remove(tmp_name)
                raise
        except Exception:
            logger.exception("Error renderizando ubicación %s; se omite", d["cod_componente"])
            log_event(
                logger,
                logging.ERROR,
                "ubicaciones.render_failed",
                outcome="failed",
                message=f"Error renderizando ubicación {d['cod_componente']}; se omite",
            )
            return (False, None)
        finally:
            elapsed_ms = round((time.perf_counter() - t0) * 1000)
            log_event(
                logger,
                logging.INFO if ok else logging.WARNING,
                "ubicaciones.item_complete",
                outcome="success" if ok else "failed",
                duration_ms=elapsed_ms,
                message=f"Ubicacion {d['cod_componente']} {'renderizada' if ok else 'falló'}",
            )

    temp_ctx = (
        tempfile.TemporaryDirectory(prefix="antares-ubicaciones-")
        if consolidado
        else contextlib.nullcontext()
    )
    with temp_ctx as managed_temp_dir:
        consolidated_temp_dir = managed_temp_dir
        max_workers = max(1, min(_MAX_RENDER_WORKERS, len(valid_rows)))
        with ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="ubic-render") as ex:
            results = ex.map(bind_context(_render_one), valid_rows)
            generados, fallidos = _collect_results(
                valid_rows, results, receipts, output_dir, consolidado, consolidated_writer,
            )

    consolidated_path: str | None = None
    if consolidado and consolidated_writer is not None:
        try:
            if generados:
                consolidated_path = _save_consolidated_writer(consolidated_writer, output_dir, overwrite=batch is None)
                log_event(
                    logger,
                    logging.INFO,
                    "ubicaciones.consolidated_generated",
                    outcome="success",
                    count=generados,
                    message=f"PDF consolidado generado: {consolidated_path} ({generados} paginas)",
                )
        finally:
            close_consolidated_writer(consolidated_writer)

    attach_consolidated(receipts, consolidated_path)
    result = {
        "generados": generados,
        "fallidos": fallidos,
        "outputDir": output_dir,
        "consolidado": consolidado,
        "consolidatedPath": consolidated_path,
        **omitted_rows,
    }
    if selected is not None:
        result["batchRows"] = batch_rows([row for row in receipts if row.row in selected])
    if geocode_enabled:
        result["geocodificados"] = geocodificados
        result["geocodeFailures"] = geocode_failures
    return result


HANDLERS: dict[str, Any] = {  # allowlist: dict[str, Any]
    "generar_ubicaciones": handle_generar_ubicaciones,
    "preview_ubicacion": handle_preview_ubicacion,
}
