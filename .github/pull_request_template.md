## What / Why

<!-- Qué cambia y por qué, en 2-4 líneas. Enlaza el issue/PR relacionado si existe. -->

## Screenshots

<!-- Obligatorio si toca UI: arrastra aquí capturas o un GIF corto (claro/oscuro si aplica). Si no hay cambios visibles, borra esta sección. -->

| Antes | Después |
| --- | --- |
|  |  |

## Risk

- [ ] IPC (`backend/ipc_protocol.py` / `electron/backend-spawner.js`)
- [ ] Base de datos o migraciones
- [ ] Concurrencia (locks, scheduler, prefetch)
- [ ] Empaquetado / PyInstaller
- [ ] Ninguna de las anteriores

## Verification

- [ ] `bun run ci` pasa en local y probé la ruta negativa
- [ ] Revisé mi diff completo; sin `any` / `# type: ignore` / `eslint-disable` sin justificar
- [ ] Agregué la nota de cambios que corresponde. Para un PR normal que toca algo más que documentación interna o pruebas aisladas, usé un archivo como `changelog.d/fixed-mi-cambio.md` con una línea `- Descripción del cambio`. Para un PR de versión, el bump reúne las notas en `CHANGELOG.md`.
- [ ] Actualicé los docs o ADR si aplica

> Revisión: `blocking:` · `suggestion:` · `nit:` · `question:` · `praise:`
