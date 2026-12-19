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

### Benchmarks locales de agentes

- `bun run bench:agent:memory`: compara memoria en frío, en caliente y reutilizada en la misma ronda. Reporta p50/p95 de preparación, recuperación, lecturas SQL, llamadas al backend y tokens estimados.
- `bun run bench:agent:db`: verifica el orden de la búsqueda persistente y mide búsqueda y escritura con 10 000 mensajes sintéticos. Falla si supera los presupuestos del script.

Ambos usan datos temporales, sin credenciales ni llamadas a proveedores. Para comparar ramas, usa el mismo equipo y las mismas versiones de Node y Python. No forman parte del CI obligatorio.

### Conciliación de Excel

Compara la lectura secuencial y la conciliación directa con los mismos libros sintéticos y la misma petición.

```powershell
node scripts/agent-eval.js --electron --mock --tasks excel_conciliacion_secuencial,excel_conciliacion
```

El piloto usa `faux-1`, autoriza las rutas de prueba y adjunta los archivos mediante `agent_attach` sin abrir el selector nativo. Lee los valores guardados de las fórmulas, entrega JSON y comprueba que los originales conservan sus bytes. La ruta secuencial retira `reconcile` del esquema de `file_read` y falla la comprobación `sequential_route` si el agente lo usa.

Repite el par de identificadores en `--tasks` para alternar las rutas. La primera ejecución arranca con el backend en frío. En `summary.by_task`, las medianas de tiempo y rondas corresponden a las entregas correctas. Los tokens sin caché y el costo incluyen los intentos fallidos y se dividen entre las entregas correctas. La ejecución simulada no mide la latencia ni el costo de un proveedor real. Para medirlos, el flujo manual de CI con `agent_eval_real` repite el par cinco veces con OpenAI y publica el informe con la etiqueta `excel-rutas`. Esta comparación no aísla el efecto de la caché entre sesiones.

### Verificación de rutinas

- `tests/test-agent-scheduler.js` comprueba la pausa persistida en SQLite, la reanudación, el rechazo de identificadores desactualizados, la retirada de una corrida en espera y la detención seguida de otro mensaje en el mismo chat. `ScheduledTasksPanel.test.tsx` verifica los controles y el aviso sobre cambios ya iniciados. Cada herramienta informa del resultado de sus efectos externos.
- `tests/test_agent_field_reports.py` usa PDF sintéticos y permisos reales. Cubre informes válidos, campos ausentes, archivos dañados o sin texto, cambios de autorización y revocación. Compara los bytes de los originales. `FieldReportRoutine.test.tsx` prueba el ensayo, la confirmación, la activación y la desactivación con IPC simulado.
- `tests/test-agent-field-reports.js` usa SQLite, el vigilante real y un lector simulado. Comprueba que el inventario inicial excluye la muestra y que, al reabrir, se procesa una sola vez el PDF recibido con la app cerrada. El vigilante compara tamaño y fecha de modificación cada 1,5 segundos y detecta bloqueos exclusivos de Windows. Esta prueba no simula una copia lenta.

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

## Revisión móvil antes del APK

Con el frontend ejecutándose en Vite local (`cd frontend && bun run dev --mode test`),
usa `node scripts/check-mobile-layout.cjs` con `playwright-core` disponible en
Node y `CHROMIUM_PATH` apuntando a Chromium. La prueba navega por el renderer real
a 320, 390 y 430 px y compara con escritorio. `MOBILE_OUT` guarda el JSON y las
capturas; `MOBILE_WIDTHS=390,568 MOBILE_DARK=1` comprueba modo oscuro y paisaje.
Para probar Espacios con datos sintéticos, arranca Vite con
`VITE_SUPABASE_URL=https://mobile-fixture.test VITE_SUPABASE_ANON_KEY=fixture`
y ejecuta la prueba con `MOBILE_SIGNED_IN=1`. No uses una cuenta real.

La prueba simula IPC. El empaquetador existente sigue siendo de escritorio:
el renderer depende de `window.electronAPI` y del backend local. Antes de
generar un APK se necesita un host Android y un puente compatible para
probar arranque, archivos, permisos, almacenamiento, teclado, botón Atrás,
vista previa y exportación en el dispositivo. Esta prueba no valida esos flujos nativos.
