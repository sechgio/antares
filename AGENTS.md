# Instrucciones para agentes

Antares: app de escritorio Windows con UI React (`frontend/`), shell Electron (`electron/`), backend Python local (`backend/`) y Supabase opcional. Los comandos están en `package.json`; `bun run ci` es la puerta completa y sus mensajes de error dicen cómo cumplir cada regla mecánica (CHANGELOG, tamaño del PR, Markdown, commits, paridad IPC, budgets, trinquetes).

## Innegociables

Solo cambian por decisión explícita del desarrollador.

- **Los datos del usuario sobreviven a cada actualización.** El updater instala sin intervención: una release que pierde datos no tiene deshacer. Un formato persistido que rompe la lectura anterior cambia en dos releases (primero leer viejo y nuevo, una release después escribir el nuevo). Un store ante un formato más nuevo falla explícito; nunca arranca vacío ni descarta lo que no reconoce.
- **Los contratos de `shared/` y las respuestas IPC no cambian de significado** para las builds instaladas: se añaden campos opcionales o métodos, no se reinterpretan.
- **No relajes una guarda para que pase un test o un flujo:** frontera renderer–main, RLS y least privilege de Supabase, grants de recursos del agente, `approval_guard.py` y `agent-policy-engine.js`.
- Nunca te tragues errores ni recurras a datos simulados para fingir que una función funciona. Que falle de forma visible.
- **Ningún secreto** en el repo, la UI, los logs ni las exportaciones de diagnóstico.

## Alcance

- Prioriza la experiencia de escritorio en Windows al diseñar y verificar la interfaz. Comprueba primero las interacciones con ratón y teclado en una ventana de escritorio y después en ventanas estrechas.
- Resuelve la petición con el diff correcto más pequeño y conserva el comportamiento observable ajeno. Renombrados, refactors, formato de líneas ajenas y deuda vista de paso quedan fuera: repórtala con `archivo:línea`.
- Pregunta antes de cambiar contratos de `shared/`, IPC, esquema Canvas, migraciones o RLS, o de eliminar una API.
- El worktree puede tener cambios ajenos: no los descartes (`reset --hard`, `checkout --`) y stagea por ruta. `push:ship` y `pr-fix:ship` hacen `git add -A` si el índice está vacío.

- Si el PR cambia código o documentación pública, añade o actualiza una nota en `CHANGELOG.md`, bajo `[Unreleased]` y en su categoría. No crees fragmentos separados.

## Verificación

- Un cambio de comportamiento trae su test. Debilitar un test de paridad, migraciones o seguridad es un riesgo en sí mismo.
- Un check silencioso no prueba nada hasta que lo ves disparar sobre un caso conocido.
- Prueba la acción reversa de cada cambio de estado y reinicia la app si toca estado persistido. Un cambio visible se verifica también en la app real (`bun run dev:app`).
- Declara lo que no pudiste verificar y dónde buscaste.
- Detén solo los PIDs que tú iniciaste: `electron.exe` y `node.exe` también son de otras apps y worktrees.
- Al atender una review, corrige solo lo que reproduces y rebate lo demás con `archivo:línea`; nunca debilites un test ni amplíes un tipo para pasar un gate.

## Reglas nuevas

Una regla nueva se escribe como tipo, test, lint o guarda con fixture positivo y negativo, no como texto aquí. Un comentario dice solo lo que el código no puede: un hecho externo, un contrato público o un invariante de seguridad.
