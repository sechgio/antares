import json
import re
import subprocess
from pathlib import Path

from backend.core.design.canvas_document import frame_document
from backend.handlers.formatos import _MAX_PREVIEW_WIDTH
from backend.utils.validators import sanitizar_nombre

ROOT = Path(__file__).resolve().parents[1]


def test_mapping_preview_uses_backend_width_limit() -> None:
    panel = ROOT / "frontend/src/components/formatos/MappingPreviewPanel.tsx"
    limit = re.search(r"\bconst MAX_RENDER_WIDTH\s*=\s*([\d_]+)\b", panel.read_text(encoding="utf-8"))
    assert limit and int(limit[1]) == _MAX_PREVIEW_WIDTH


def test_editor_and_backend_build_the_same_frame() -> None:
    fragment = '<base href="/"><style>:host{color:red}</style><script>x()</script><p>Hola</p>'
    actual = subprocess.check_output(
        [
            "node", "--input-type=module", "-e",
            "import {frameDocument} from './frontend/src/components/design/canvas/canvasFrame.ts';"
            "process.stdout.write(frameDocument(process.argv[1]));",
            fragment,
        ],
        cwd=ROOT,
        encoding="utf-8",
    )
    assert actual == frame_document(fragment)


def test_pdf_destination_uses_backend_filename_rules() -> None:
    names = ["CON.pdf", " .copia  final.pdf ", "a<b>?c|d.pdf", "LPT9.PDF", "área.pdf"]
    actual = subprocess.check_output(
        [
            "node", "-e",
            "const {pdfDestination} = require('./electron/python-pdf-output');"
            "const names = process.argv.slice(1).map(name => require('node:path').basename(pdfDestination(name)));"
            "process.stdout.write(JSON.stringify(names));",
            *names,
        ],
        cwd=ROOT,
        encoding="utf-8",
    )
    assert json.loads(actual) == [sanitizar_nombre(name) for name in names]
