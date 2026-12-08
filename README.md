# Antares

Aplicación de escritorio para Windows: procesamiento de imágenes y video, renombrado masivo desde Excel, generación y sellado de PDF (WeasyPrint), un editor canvas *local-first* sincronizado con Supabase y un agente con [skills](https://agentskills.io/specification).

**Stack**: Electron 44 · React 19 + TypeScript + Vite · Python 3.11+ (JSON-RPC sobre stdio) · SQLite + Supabase.

## Requisitos

Windows 10/11 (64 bits), Node.js 22.19+, Bun 1.4.4 y Python 3.11+.

## Configuración

```powershell
Copy-Item frontend/.env.example frontend/.env.local   # completa VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY
bun install --frozen-lockfile
bun install --frozen-lockfile --cwd frontend
python -m pip install uv==0.11.19
uv sync --locked --extra dev
```

No subas `.env.local` ni llaves. Google OAuth para AutoIMG es opcional (ver `.env.example` de la raíz).

## Comandos

```powershell
bun run dev        # Vite + Electron + backend con recarga en caliente
bun run test       # Node, Python y Vitest
bun run ci         # comprobación completa antes de un PR
bun run build:win  # instalador (requiere: uv sync --locked --extra dev --extra build)
```

## Estructura

```text
electron/   Proceso principal, IPC y ventanas
frontend/   Interfaz React
backend/    Servicio Python: core/, handlers/ y templates/
formatos/   Plantillas PDF incluidas
supabase/   Migraciones
scripts/    Build y releases
tests/      Pruebas
```

## Documentación

[AGENTS.md](AGENTS.md) · [CODING_STANDARDS.md](CODING_STANDARDS.md) · [CONTEXT.md](CONTEXT.md) · [CHANGELOG.md](CHANGELOG.md)

© Antares. Proyecto privado y confidencial.
