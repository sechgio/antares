# Instrucciones para agentes

Antares: app de escritorio Windows con UI React (`frontend/`), shell Electron (`electron/`), backend Python local (`backend/`) y Supabase opcional. Los comandos están en `package.json`; `bun run ci` es la puerta local (lint, tipos, paridad IPC, budgets, trinquetes, tests) y sus mensajes de error dicen cómo cumplir cada regla mecánica; CHANGELOG, tamaño del PR y commits los comprueba `scripts/review-policy-check.js` en el PR.

## Innegociables

Solo cambian por decisión explícita del desarrollador.

- **Los datos del usuario sobreviven a cada actualización.** El updater instala sin intervención: una release que pierde datos no tiene deshacer. Un formato persistido que rompe la lectura anterior cambia en dos releases (primero leer viejo y nuevo, una release después escribir el nuevo). Un store ante un formato más nuevo falla explícito; nunca arranca vacío ni descarta lo que no reconoce. En el backend los stores JSON leen con `read_json_or` de `backend/core/json_store.py`, que guarda una copia del archivo ilegible y falla.
- **Los contratos de `shared/` y las respuestas IPC no cambian de significado** para las builds instaladas: se añaden campos opcionales o métodos, no se reinterpretan.
- **No relajes una guarda para que pase un test o un flujo:** frontera renderer–main, RLS y least privilege de Supabase, grants de recursos del agente, `approval_guard.py` y `agent-policy-engine.js`.
- **Ningún secreto** en el repo, la UI, los logs ni las exportaciones de diagnóstico.

## Alcance

- Resuelve la petición con el diff correcto más pequeño y conserva el comportamiento observable ajeno. Renombrados, refactors, formato de líneas ajenas y deuda vista de paso quedan fuera: repórtala con `archivo:línea`.
- Pregunta antes de cambiar contratos de `shared/`, IPC, esquema Canvas, migraciones o RLS, o de eliminar una API.
- El worktree puede tener cambios ajenos: no los descartes (`reset --hard`, `checkout --`) y stagea por ruta. `push:ship` y `pr-fix:ship` hacen `git add -A` si el índice está vacío.

## Verificación

- Un cambio de comportamiento trae su test. Los tests del runtime del agente toman esperas y respuestas del puente falso de `tests/helpers/agent-faux.js`. Debilitar un test de paridad, migraciones o seguridad es un riesgo en sí mismo.
- Un check silencioso no prueba nada hasta que lo ves disparar sobre un caso conocido.
- Prueba la acción reversa de cada cambio de estado y reinicia la app si toca estado persistido. Un cambio visible se verifica también en la app real (`bun run dev:app`).
- Declara lo que no pudiste verificar y dónde buscaste.
- Detén solo los PIDs que tú iniciaste: `electron.exe` y `node.exe` también son de otras apps y worktrees.
- Al atender una review, corrige solo lo que reproduces y rebate lo demás con `archivo:línea`; nunca debilites un test ni amplíes un tipo para pasar un gate.

## Reglas nuevas

Una regla nueva se escribe como tipo, test, lint o guarda con fixture positivo y negativo, no como texto aquí. Un comentario dice solo lo que el código no puede: un hecho externo, un contrato público o un invariante de seguridad.
