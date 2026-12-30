import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules, collect_data_files

block_cipher = None

backend_dir = Path(sys._getframe().f_code.co_filename).parent.resolve()
project_dir = backend_dir.parent

_excluded_pillow = {'PIL.ImageMath', 'PIL._imagingmath'}
_hidden = [
    'backend.utils.validators',
    'backend.utils.paths',
    'backend.ipc_protocol',
    'backend.version',
]
_hidden += collect_submodules('backend.handlers')
_hidden += collect_submodules('backend.core')

def _runtime_submodules(pkg: str) -> list[str]:
    return [
        m
        for m in collect_submodules(pkg)
        if m not in _excluded_pillow
        if '.tests' not in m and '.testing' not in m and not m.endswith('.conftest')
    ]


for _pkg in ('openpyxl', 'weasyprint', 'PIL', 'lxml', 'pypdf',
             'jinja2', 'jsonschema', 'docx', 'pymupdf'):
    _hidden += _runtime_submodules(_pkg)

try:
    _hidden += _runtime_submodules('psutil')
except Exception:
    _hidden.append('psutil')

_hidden += [
    'ssl',
    'urllib.request',
    'urllib.error',
    'urllib.parse',
    'http.client',
    'http.server',
    'email.mime.text',
    'email.mime.multipart',
    'ctypes',
    'ctypes.wintypes',
]

_ssl_binaries = []
_ssl_dir = Path(sys.base_prefix) / 'DLLs'
for _name in ('_ssl.pyd', '_hashlib.pyd', 'libssl-3.dll', 'libcrypto-3.dll',
              'libssl-1_1.dll', 'libcrypto-1_1.dll'):
    _candidate = _ssl_dir / _name
    if _candidate.exists():
        _ssl_binaries.append((str(_candidate), '.'))

_datas = [
    (str(backend_dir / 'templates'), 'backend/templates'),
    (str(backend_dir / 'core' / 'presets.json'), 'backend/core'),
    (str(project_dir / 'assets' / 'ubicaciones'), 'assets/ubicaciones'),
    (str(project_dir / 'shared' / 'default-theme.json'), 'shared'),
    (str(project_dir / 'shared' / 'ipc-method-catalog.json'), 'shared'),
    (str(project_dir / 'shared' / 'agent-modules.json'), 'shared'),
    (str(project_dir / 'shared' / 'agent-tool-output.json'), 'shared'),
    (str(project_dir / 'shared' / 'agent-response.json'), 'shared'),
    (str(project_dir / 'shared' / 'agent-plan.json'), 'shared'),
    (str(project_dir / 'shared' / 'canvas-schema.json'), 'shared'),
    (str(project_dir / 'shared' / 'design-schema.json'), 'shared'),
    (str(project_dir / 'shared' / 'connections-catalog.json'), 'shared'),
    (str(project_dir / 'shared' / 'ai-providers-catalog.json'), 'shared'),
]
_datas += collect_data_files('weasyprint')

a = Analysis(
    [str(backend_dir / 'main.py')],
    pathex=[str(backend_dir), str(project_dir)],
    binaries=_ssl_binaries,
    datas=_datas,
    hiddenimports=_hidden,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        *_excluded_pillow,
        'scipy',
        'numba',
        'llvmlite',
        'numpy',
        'pandas',
        'matplotlib',
        'notebook',
        'IPython',
        'jupyterlab',
        'tornado',
        'sqlalchemy',
        'pydoc',
        'doctest',
        'unittest',
        'pdb',
        'pytest',
        'pygments',
        'py',
        'pydantic',
        'rich',
        'anyio',
        'dns',
        'lxml.objectify',
        'pip',
        'tkinter',
        'test',
        'tests',
        'playwright',
        'torch',
        'torchvision',
        'torchaudio',
        'tensorflow',
        'tensorboard',
        'keras',
        'cv2',
        'sklearn',
        'scikit-learn',
        'sympy',
        'transformers',
        'onnx',
        'onnxruntime',
        'jax',
        'jaxlib',
        'pkg_resources',
        'setuptools',
        '_distutils_hack',
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)
for name, source, _kind in [*a.pure, *a.binaries, *a.datas]:
    if name in _excluded_pillow or Path(source).name.split('.')[0] in ('ImageMath', '_imagingmath'):
        raise RuntimeError(f'CVE-2026-137940: módulo prohibido en el paquete: {name}')
pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='AntaresBackend',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    name='AntaresBackend',
)
