import ctypes
import json
import os
import sys
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.utils.cell import range_boundaries

from backend.core.agent import computer_files, documents


class Editor:
    def __init__(self):
        from ctypes import wintypes

        self.ui = ctypes.WinDLL("user32", use_last_error=True)
        self.ui.CreateWindowExW.restype = wintypes.HWND
        self.ui.CreateWindowExW.argtypes = [
            wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID,
        ]
        self.ui.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
        self.ui.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        self.ui.DestroyWindow.argtypes = [wintypes.HWND]
        self.handle = self.ui.CreateWindowExW(0, "EDIT", "", 0x80000000, 0, 0, 300, 40, None, None, None, None)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())

    def read(self):
        text = ctypes.create_unicode_buffer(256)
        self.ui.GetWindowTextW(self.handle, text, len(text))
        return text.value

    def set(self, text):
        if not self.ui.SetWindowTextW(self.handle, text):
            raise ctypes.WinError(ctypes.get_last_error())


def local_value(value):
    if isinstance(value, str) and value.startswith("="):
        return value.replace("SUM(", "SUMA(").replace(",", ";")
    return value


def spreadsheet(root, name, args):
    path = root / "Ventas.xlsx"
    if name == "seed_excel":
        book = Workbook()
        sheet = book.active
        sheet.title = "Ventas"
        for value in ("Importe", 15, 27, None):
            sheet.append([value])
        book.save(path)
        return {}
    sheet = load_workbook(path)["Ventas"]
    if name == "check_excel":
        return [sheet[cell].value for cell in ("A1", "A2", "A3", "A4")]
    if (args.get("item_id"), args.get("worksheet")) != (path.name, sheet.title):
        raise ValueError("Se esperaba la hoja Ventas del libro Ventas.xlsx")
    address = args["range"]
    result = {"item_id": path.name, "address": f"{sheet.title}!{address}"}
    if name == "excel_update_range":
        if address != "A4":
            raise ValueError("Solo se permite escribir en A4")
        formula = args["values"][0][0]
        if not isinstance(formula, str) or len(formula) > 80:
            raise ValueError("Fórmula no válida")
        sheet["A4"] = formula.replace("SUMA(", "SUM(").replace(";", ",")
        sheet.parent.save(path)
    else:
        left, first, right, last = range_boundaries(address)
        if left != 1 or right != 1 or first is None or last is None or not 1 <= first <= last <= 4:
            raise ValueError("Rango fuera de A1:A4")
        result["values"] = [[local_value(sheet.cell(row, 1).value)] for row in range(first, last + 1)]
    return result


def execute(item):
    root = Path(item["root"])
    name, args = item["name"], item.get("args", {})
    if name in {"seed_excel", "check_excel", "excel_read_range", "excel_update_range"}:
        return spreadsheet(root, name, args)
    if name == "file_read":
        return documents.read_file({"path": str(root / "valorizacion-014.pdf")}, {}, root)
    if name in {"fs_list", "fs_read", "fs_write"}:
        return computer_files.run(name, args, {}, root)
    if name == "seed_desktop":
        editor = Editor()
        editors.append(editor)
        return {"pid": os.getpid(), "window_id": editor.handle}
    editor = editors[-1]
    if name == "check_desktop":
        return editor.read()
    target = {"pid": os.getpid(), "window_id": editor.handle}
    if not all(args.get(field) == value for field, value in target.items()):
        raise ValueError("Ventana incorrecta")
    if name == "cua_set_value" and args.get("element_token") == "codigo":
        editor.set(args["value"])
        return {**target, "target_role": "edit", "target_label": "Código"}
    if name == "cua_window_state":
        return {**target, "elements": [{"element_token": "codigo", "role": "edit", "label": "Código", "value": editor.read()}]}
    raise ValueError("Control no disponible")


editors = []
try:
    for line in sys.stdin:
        request = json.loads(line)
        try:
            print(json.dumps({"id": request["id"], "result": execute(request)}))
        except Exception as error:
            print(json.dumps({"id": request["id"], "error": str(error)}))
finally:
    for window in editors:
        window.ui.DestroyWindow(window.handle)
