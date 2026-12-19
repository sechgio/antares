# 0008. Persistencia y alcance de la memoria del agente

Fecha 2026-12-18 · Implementada

## Decisión

Conservar [`memory.json` como fuente de verdad](../../backend/core/agent/memory.py)
y [SQLite como índice reconstruible](../../backend/core/agent/memory_index.py).
Resolver qué recuerdos puede consultar o modificar el agente antes de
ordenarlos por relevancia. Aplicar ese alcance también al buscar por
identificador, actualizar por título y organizar la memoria.

## Experimentos en la revisión `6940e067`

Ejecuté los siguientes casos con `MemoryStore` en directorios temporales,
con datos sintéticos y los embeddings desactivados. Las observaciones
corresponden al backend previo a las correcciones.

1. **Archivo truncado.** Abrí un archivo que solo contenía `{"items":`.
   La lista de recuerdos apareció vacía. Al llamar a `context` con un
   perfil nuevo, la escritura del vínculo reemplazó el archivo. Python
   permite distinguir un [archivo ausente de un error de permisos](https://docs.python.org/3/library/exceptions.html#FileNotFoundError)
   y señala el [JSON inválido](https://docs.python.org/3/library/json.html#json.JSONDecodeError).
   Solo la ausencia justifica empezar vacío. Ante un formato incompatible
   o ilegible, comprobar que se informe el error y se conserven los bytes.
2. **Dos expedientes del mismo perfil.** Guardé un hecho en `north` y otro
   en `south`. Con `work_session_ids=["north"]`, el contexto y la búsqueda
   solo devolvieron el primero. La [vista de organización](../../backend/core/agent/memory_governance.py)
   devolvió ambos. Pude retirar el segundo mediante `forget` y leer su
   contenido mediante `explain` con el mismo identificador. Comprobar que
   las herramientas del agente respeten los [vínculos del expediente](../../electron/agent-work-context.js)
   y que una referencia previa al olvido deje de revelar el texto.
3. **Corrección por título.** En un almacén nuevo guardé «Informe» en
   `south` y luego un hecho del mismo título desde `north`, restringido a
   `["north"]`. Obtuve el mismo identificador y la versión 2. Verificar que
   el contenido y la versión del otro expediente sobrevivan a una escritura
   homónima y a un intento explícito de reemplazo mediante `supersedes`.

## Qué cambia en la recuperación

[Lost in the Middle](https://arxiv.org/abs/2307.03172) encontró que la posición
de la evidencia afectaba las respuestas en tareas de recuperación. En Antares
el problema aparecía incluso antes de consultar al modelo. Ocho preferencias
generales podían agotar el cupo y excluir el único hecho pertinente a una
pregunta larga. La selección ahora reserva la prioridad de las reglas,
trabajos activos y datos fijados. Entre los demás recuerdos, una coincidencia
con la consulta precede a las preferencias generales. Se conserva la selección
por diversidad y el mismo presupuesto. Un alias corto desconocido devuelve una
lista vacía. Una consulta vacía sigue enumerando los recuerdos autorizados.

## Captura y correcciones

La [captura automática](../../electron/agent-memory-jobs.js) comprueba la
oración que contiene cada cita. Por ejemplo, extraer «uso plantillas verdes»
de «No uso plantillas verdes» invertiría el significado. La comprobación
reconoce negaciones explícitas y signos de pregunta. No interpreta ironía
ni resuelve contradicciones arbitrarias.

Si el modelo falla, el chat queda pendiente. Hay un reintento a los cinco
minutos y después se espera otro turno. El límite de reintentos vive en el
proceso. La última marca procesada con éxito se guarda en disco por chat.
Una respuesta que llega con una marca anterior o idéntica se descarta.
La consolidación vuelve a comprobar la disponibilidad de los diarios antes
de aplicar el lote. Los identificadores solos no detectan una edición del
diario mientras el modelo prepara su respuesta.

## Verificación

Las [pruebas de integridad](../../tests/test_agent_memory_integrity.py)
reproducen los fallos anteriores, una escritura fallida, las restricciones
de lectura compartida y el descarte de capturas atrasadas. La
[prueba de tareas](../../tests/test-agent-tasks.js) simula una respuesta
inválida y verifica qué citas llegan al almacén en el reintento.

[LongMemEval](https://arxiv.org/abs/2410.10813) evalúa por separado la
actualización del conocimiento y la capacidad de abstenerse. En Antares
conviene medir tanto la selección del backend como el
[texto que Electron entrega al modelo](../../electron/agent-memory-context.js).
Guardar un dato, corregirlo, revertirlo y retirarlo. Reabrir el almacén
entre pasos y repetir con otro perfil y en incógnito. Comparar el identificador
y la versión esperados con las [referencias consultadas](../../tests/test_agent_memory_consulted.py).
Registrar por separado cada aparición de texto retirado y cada omisión
de un dato vigente. Para medir la continuidad entre conversaciones se pueden
usar secuencias con cambios de hechos a lo largo de varias sesiones como
las de [LoCoMo](https://arxiv.org/abs/2402.17753). Estas pruebas locales
no miden la respuesta del modelo ni reproducen esos benchmarks.

## Límite del olvido

[`memory_forget`](../../backend/core/agent/memory_governance.py) cambia el estado
del recuerdo y conserva sus versiones. Incluso al eliminar filas del índice,
[SQLite documenta](https://www.sqlite.org/fts5.html#the_secure_delete_configuration_option)
que FTS5 puede conservar entradas hasta una fusión. Su opción `secure-delete`
es adicional a `PRAGMA secure_delete` y puede afectar la compatibilidad con
versiones anteriores a 3.42.0. Excluir un dato de la recuperación del agente
no garantiza el borrado físico de todas sus copias.
