from __future__ import annotations

import csv
import io
import re
import unicodedata
from collections.abc import Callable, Mapping
from typing import Any

from openpyxl import load_workbook

from backend.utils.text_decoding import decode_csv_bytes

ReportRow = dict[str, Any]  # allowlist: tabular imports accept heterogeneous spreadsheet values
NormalizeValue = Callable[[str], str]


def normalize_tabular_header(value: str, *, strip_quotes: bool) -> str:
    if not value:
        return ""
    text = str(value).strip().lower().replace("\ufeff", "")
    text = unicodedata.normalize("NFKD", text)
    text = "".join(character for character in text if not unicodedata.combining(character))
    text = re.sub(r"\b(de|del|la|el)\b", "", text)
    separators = r'''[\s_\.:\-°/()"']+''' if strip_quotes else r"[\s_\.:\-°/()]+"
    return re.sub(separators, "", text)


def normalize_tabular_key(
    value: str,
    column_mapping: Mapping[str, str],
    normalize_header: NormalizeValue,
) -> str:
    mapped = column_mapping.get(normalize_header(value))
    if mapped:
        return mapped
    text = str(value or "").strip().lower().replace("\ufeff", "")
    text = unicodedata.normalize("NFKD", text)
    text = "".join(character for character in text if not unicodedata.combining(character))
    return re.sub(r"[^a-z0-9]+", "_", text).strip("_")


def _xlsx_row_dict(columns: list[tuple[int, str]], values: tuple[Any, ...]) -> ReportRow:
    return {key: values[index] for index, key in columns}


def _has_xlsx_data(row: ReportRow) -> bool:
    return any(value is not None and (not isinstance(value, str) or value.strip()) for value in row.values())


def _valid_report_rows(
    rows: list[ReportRow], known_columns: set[str], counts: dict[str, int] | None,
) -> list[ReportRow]:
    valid = [
        row for row in rows
        if any(value is not None and str(value).strip() for key, value in row.items() if key in known_columns)
    ]
    if counts is not None:
        counts.update(valid=len(valid), discarded=len(rows) - len(valid))
    elif not rows:
        raise ValueError("El archivo esta vacio o no tiene datos validos")
    elif not valid:
        raise ValueError("El archivo no contiene datos en columnas reconocidas")
    return valid


def import_reports(
    filename: str,
    content: bytes,
    *,
    parse_csv: Callable[[bytes], list[ReportRow]],
    parse_xlsx: Callable[[bytes], list[ReportRow]],
    transform_row: Callable[[ReportRow, int], ReportRow],
    to_int: Callable[[Any, int], int],
    known_columns: set[str],
    counts: dict[str, int] | None = None,
) -> list[ReportRow]:
    lower_name = filename.lower()
    if lower_name.endswith(".csv"):
        rows = parse_csv(content)
    elif lower_name.endswith((".xlsx", ".xls")):
        rows = parse_xlsx(content)
    else:
        msg = "Formato no soportado. Use archivos .csv o .xlsx"
        raise ValueError(msg)
    rows = _valid_report_rows(rows, known_columns, counts)

    reports: list[ReportRow] = []
    used_numbers: set[int] = set()
    next_report_number = 1

    for row in rows:
        explicit_number = to_int(row.get("informe_id"), 0)
        if explicit_number > 0 and explicit_number not in used_numbers:
            report_number = explicit_number
        else:
            while next_report_number in used_numbers:
                next_report_number += 1
            report_number = next_report_number

        used_numbers.add(report_number)
        next_report_number = max(next_report_number, report_number) + 1
        reports.append(transform_row({**row, "informe_id": report_number}, report_number))

    return reports


def parse_csv_rows(
    content: bytes,
    *,
    column_mapping: Mapping[str, str],
    normalize_key: NormalizeValue,
) -> list[ReportRow]:
    text = decode_csv_bytes(content)

    def normalize_row(row: dict[str | None, Any]) -> ReportRow:
        return {normalize_key(key): value for key, value in row.items() if key is not None}

    def read_rows(delimiter: str) -> list[ReportRow]:
        reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
        parsed_rows: list[ReportRow] = []
        for row in reader:
            normalized = normalize_row(row)
            if any(str(value or "").strip() for value in normalized.values()):
                parsed_rows.append(normalized)
        return parsed_rows

    mapped_targets = set(column_mapping.values())
    candidates: dict[str, tuple[int, bool]] = {}
    for delimiter in (";", ",", "\t"):
        reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
        header_keys = {normalize_key(key) for key in reader.fieldnames or []}
        mapped_column_count = sum(key in mapped_targets for key in header_keys if key)
        has_rows = False
        for row in reader:
            normalized = normalize_row(row)
            if any(str(value or "").strip() for value in normalized.values()):
                has_rows = True
                break
        candidates[delimiter] = (mapped_column_count, has_rows)

    best_column_count = max(score for score, _ in candidates.values())
    if best_column_count >= 1:
        for preferred_delimiter in (";", "\t", ","):
            score, has_rows = candidates[preferred_delimiter]
            if score == best_column_count and has_rows:
                return read_rows(preferred_delimiter)

    fallback_delimiter = next(
        (delimiter for delimiter in (";", ",", "\t") if candidates[delimiter][1]),
        None,
    )
    return read_rows(fallback_delimiter) if fallback_delimiter else []


def parse_xlsx_rows(
    content: bytes,
    *,
    column_mapping: Mapping[str, str],
    normalize_header: NormalizeValue,
    normalize_key: NormalizeValue,
) -> list[ReportRow]:
    try:
        workbook = load_workbook(io.BytesIO(content), data_only=True, read_only=True)
    except Exception as err:
        msg = f"Error al abrir el archivo Excel: {err}"
        raise ValueError(msg) from err

    try:
        selected_sheet = None
        selected_header_index = -1
        selected_columns: list[tuple[int, str]] = []
        best_sheet_score = -1

        for worksheet in workbook.worksheets:
            worksheet.reset_dimensions()
            worksheet_headers = list(worksheet.iter_rows(min_row=1, max_row=10, values_only=True))
            if not worksheet_headers:
                continue

            header_index = -1
            best_score = -1
            for index, values in enumerate(worksheet_headers):
                non_empty = [value for value in values if value is not None and str(value).strip() != ""]
                if not non_empty:
                    continue
                score = sum(normalize_header(str(value)) in column_mapping for value in non_empty)
                if score > best_score:
                    best_score = score
                    header_index = index

            if header_index == -1 or best_score <= 0:
                for index, values in enumerate(worksheet_headers):
                    if any(value is not None and str(value).strip() != "" for value in values):
                        header_index = index
                        break

            if header_index == -1:
                continue

            columns = [
                (index, key)
                for index, header in enumerate(worksheet_headers[header_index])
                if (key := normalize_key(str(header or "")))
            ]
            if not columns:
                continue
            first_data_row = header_index + 2
            has_rows = any(
                _has_xlsx_data(_xlsx_row_dict(columns, values))
                for values in worksheet.iter_rows(
                    min_row=first_data_row,
                    max_col=columns[-1][0] + 1,
                    values_only=True,
                )
            )

            if has_rows and best_score > best_sheet_score:
                selected_sheet = worksheet
                selected_header_index = header_index
                selected_columns = columns
                best_sheet_score = best_score

        if selected_sheet is None:
            return []

        rows: list[ReportRow] = []
        for values in selected_sheet.iter_rows(
            min_row=selected_header_index + 2,
            max_col=selected_columns[-1][0] + 1,
            values_only=True,
        ):
            row = _xlsx_row_dict(selected_columns, values)
            if _has_xlsx_data(row):
                rows.append(row)

        return rows
    finally:
        workbook.close()
