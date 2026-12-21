# 0009. Cómo verificar y acelerar el uso de computadora en Antares

20 de diciembre de 2026 · Investigación y aplicación en Antares

## Resultado de la evaluación

En la [última comparación del navegador](#búsqueda-con-modelos-reales), la versión
nueva resolvió 6 de 6 encargos frente a 4 de 6 y entregó 1,77× más resultados
correctos por hora. Un intento de la referencia consumió 14 rondas. Sin ese par
el factor baja a 1,24×. Es un piloto de una sola tarea, con tiempos variables.

Tras [optimizar las rondas y el contexto](#optimización-de-las-rondas-y-del-contexto),
la misma búsqueda requirió un 28 % menos de solicitudes al modelo y un 67,6 % menos
de tokens totales. Ambas versiones acertaron las seis veces. La velocidad de entrega
fue 1,24× la de la referencia inmediata en esa muestra. No se ha demostrado 100×
para encargos completos.

En la [primera comparación con Gemini](#comparación-de-modelos-reales), las dos versiones
resolvieron 6 de 6 búsquedas en la etapa de anticipación. La variante tardó un 25 % más.
La [búsqueda local con 10 000 botones](#búsqueda-en-una-página-sin-etiquetas-html)
sí se aceleró 31,4×. La mejora local no se tradujo en una aceleración general.

## Prioridades del diagnóstico inicial

**Hacer que el agente pueda demostrar qué cambió, en qué ventana y sobre qué control.** Después,
reutilizar ese control para las comprobaciones siguientes. Antes de los cambios se podía perder
el resultado al resumirlo, atribuir la aprobación a otra ventana o volver a recorrer cientos de controles para
comprobar uno solo.

| Orden | Inversión propuesta | Beneficio que comprobar | Señal para detener el despliegue |
| --- | --- | --- | --- |
| 1 | Proteger destino y foco antes de enviar entrada | Evitar actuar en otro control tras una aprobación, cambio de foco o reconstrucción de la página | Una entrada al destino equivocado o sensible |
| 2 | Separar permiso, efecto y prueba del resultado | Menos éxitos falsos, repeticiones y avisos de verificación injustificados | Una operación incierta repetida o una prueba de otra ventana aceptada |
| 3 | Conservar el resultado útil de la lectura | Encontrar el campo en interfaces grandes y distinguir ausencia de lectura incompleta | Pérdida de controles, tokens o avisos al resumir |
| 4 | Releer solo el control conocido y esperar por condición | Comprobaciones locales más rápidas y menos rondas de modelo | Reutilizar una referencia obsoleta, perder cancelación o degradar el éxito final |
| 5 | Comparar rutas completas en tareas reales | Más encargos correctos por hora y menor coste por entrega | Ganancia que desaparece al incluir fallos, aprobaciones y correcciones |

La oportunidad de **100×** existe en la relectura de un control conocido. No tenemos una medición
que demuestre ese factor para encargos completos. La primera lectura, el modelo, la aprobación y
la comprobación de lo guardado siguen costando tiempo. Por ejemplo, si una operación ocupase el
90 % del turno y se acelerase 2 000 veces, el turno mejoraría como máximo
`1 / (0,10 + 0,90 / 2000) ≈ 9,96×`. La proporción real en Antares queda por medir.

## Qué se investigó

Base [8e13c2bc](https://github.com/sechgio/antares/tree/8e13c2bcef874b0c05d636aafb89f14b2bb7c44b)
con cambios locales previos. Windows 11 Home build 26200, Node 24.12.0, Python 3.14.7,
[cua-driver 0.34.0](../../cua-driver/manifest.json) con SHA-256 comprobado. Los experimentos
usaron formularios WinForms temporales propios, sin capturas, credenciales ni llamadas a un
proveedor de IA. Las simulaciones de navegador y entrada se distinguen de esas mediciones.

- El [PR 279](https://github.com/sechgio/antares/pull/279) introdujo CUA en segundo plano y
  referencias web ligadas al documento. El [PR 394](https://github.com/sechgio/antares/pull/394)
  ya aceleró la lectura UI Automation (UIA), la revalidación y los lotes de teclado de Python.
  Sus cifras son históricas y corresponden a otras ventanas.
- El [prompt](../../electron/agent-prompts.js#L150-L155) ya prefiere operaciones específicas
  autorizadas. Para web usa [el motor elegido](../../electron/agent-browser-tools.js#L171-L185),
  integrado o [externo](../../electron/agent-browser-engines.js#L8-L37). Para aplicaciones Windows prefiere
  `cua_*`, que [Electron ejecuta](../../electron/agent-native-tools.js#L412-L425) mediante el
  binario. Las llamadas [`desktop_*`](../../backend/core/agent/agent_tools.py#L99-L100) van a
  [computer_desktop.py](../../backend/core/agent/computer_desktop.py#L211-L249). Comparten
  funciones con el [driver interno](../../backend/core/computer_use/driver.py#L520-L551),
  pero no pasan por su `perform_action`. Optimizar solo ese método dejaría fuera esas dos rutas.
- Las [capturas de escritorio](../../electron/agent-tool-execution.js#L61) se
  [excluyen del envío al proveedor](../../electron/agent-tool-execution.js#L460-L463).
  El [texto de observación](../../backend/core/agent/computer_desktop.py#L275-L290) aún habla
  de una captura adjunta. Corregir esa indicación y mantener las imágenes locales.
  No se debe basar un clic en una imagen que el modelo no ha visto.

## Experimentos en Windows

### 1. Un campo conocido frente a toda la ventana

Formulario de 1 100 × 450, un campo de texto y 180 botones. En un mismo proceso Python,
el worker COM de Antares recorrió 188 entradas visibles y retuvo el objeto UIA del campo.
Se comprobó la identidad del proceso dueño de la ventana. Se cronometró cada llamada al
worker con `perf_counter`. Tras una muestra inicial por variante, se alternó el orden y se
tomaron cuatro medidas por variante. Los tiempos incluyen esperas del worker.

| Método | Tiempos en ms | Mediana en ms |
| --- | --- | ---: |
| Árbol completo con propiedades cacheadas | 3061,69 · 3772,43 · 3631,55 · 4071,48 | 3701,99 |
| Buscar nombre exacto con `FindAllBuildCache` y exigir una coincidencia | 2981,61 · 2857,46 · 3155,08 · 2895,08 | 2938,35 |
| Actualizar el objeto retenido con `BuildUpdatedCache` | 1,56 · 1,69 · 2,34 · 2,05 | 1,87 |

La razón entre medianas fue **~1 980×** para releer el campo. Una búsqueda exacta siguió
siendo costosa. La técnica rápida ya existe en [`_resolve_element`](../../backend/core/computer_use/driver.py#L520-L542).
La prueba usó las mismas primitivas de lectura, sin ejecutar acciones ni medir IPC.
En otra corrida, cambiar el texto y volver al original dio 20/20 lecturas correctas en
cada estado. Destruir y recrear el campo con el mismo nombre produjo un error COM
al consultar la referencia previa. La nueva lectura encontró otro identificador.

Repetí la prueba del apéndice tres veces, con seis muestras por método tras el primer
recorrido en cada ejecución. Los factores se calculan antes de redondear los tiempos.

| Réplica | Mediana del recorrido | Mediana de la relectura | Razón entre medianas |
| --- | ---: | ---: | ---: |
| Primera | 2 945,77 ms | 2,20 ms | 1 340× |
| Segunda | 3 889,52 ms | 2,41 ms | 1 612× |
| Tercera | 3 267,16 ms | 2,08 ms | 1 573× |

En cada réplica se verificaron el cambio y su reversión en las 40 lecturas. Reemplazar el
campo invalidó la referencia y localizar el nuevo requirió entre 2,63 y 3,77 s.

**Límite de aplicación.** Un primer recorrido de 3,7 s y nueve relecturas de 1,87 ms costarían
unos 3,72 s frente a 37 s para diez recorridos, cerca de 10× en ese ejemplo calculado.
Un token de CUA no es un objeto COM de Python. No intercambiar identificadores entre motores.
Para CUA habría que validar soporte equivalente dentro del controlador. Para Python, empezar
por verificaciones locales de solo lectura en el mismo worker y descartar la referencia si
cambia la sesión, el proceso, la ventana, la estructura relevante o los permisos.
[Microsoft describe la actualización de caché](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement-buildupdatedcache)
y advierte que [los identificadores pueden reutilizarse](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement-getruntimeid).

### 2. El plazo de CUA en ventanas grandes

Partiendo de la [prueba real](../../tests/test-agent-cua-real.js#L22-L96), añadí los 180
botones del apéndice, esperé 500 ms tras localizar la ventana por título aleatorio y PID,
y pedí `query="Campo"`, `include_screenshot=false`. El texto accesible era «Campo de prueba».
El criterio de éxito fue devolver un elemento Edit con token para ese campo.

| Variante | Encontrado | Duración de las llamadas en ms |
| --- | ---: | --- |
| 300 elementos, plazo predeterminado | 0/3 | 1694 · 1579 · 1569 |
| 25 elementos, mismo plazo | 0/3 | 1667 · 1715 · 1607 |
| Segunda serie, 300 elementos, 1 000 ms explícitos | 0/3 | 1583 · 1616 · 1596 |
| Segunda serie, 300 elementos, 5 000 ms experimentales | 2/3 | 4691 · 3305 · 5582 |

Se alternaron topes 300/25/25/300/300/25 y luego plazos 1/5/5/1/1/5 segundos.
La segunda serie usó un adaptador de prueba en memoria que permitió enviar el plazo al
mismo binario. El [catálogo de Antares](../../electron/agent-cua-tools.json#L50-L84)
no expone ese parámetro. Cada fallo devolvió cero elementos y `truncation_reason=timeout`.
Las dos lecturas útiles devolvieron 1 de 186 elementos. En otra ejecución sobre la misma
ventana el recorrido Python encontró el campo y el último botón en 7/7 y CUA agotó el
plazo predeterminado en 3/3. Las representaciones y los filtros de visibilidad difieren.

**Explicación comprobada en la versión fijada.** El [plazo de recorrido](https://github.com/trycua/cua/blob/cua-driver-rs-v0.34.0/libs/cua-driver/rust/crates/cua-driver-core/src/tool_schema.rs#L107-L124)
es 1 000 ms. [El controlador para Windows añade 500 ms de margen](https://github.com/trycua/cua/blob/cua-driver-rs-v0.34.0/libs/cua-driver/rust/crates/platform-windows/src/tools/impl_.rs#L1153-L1154)
y [aplica el filtro de resultados después del recorrido](https://github.com/trycua/cua/blob/cua-driver-rs-v0.34.0/libs/cua-driver/rust/crates/platform-windows/src/tools/impl_.rs#L1385-L1554).
Los [60 s de Electron](../../electron/agent-cua.js#L11-L15) corresponden al transporte.
El [adaptador](../../electron/agent-cua.js#L305-L320) fija 300 elementos cuando el modelo
omite el tope, aunque el catálogo describe los 5 000 del binario.

**Decisión propuesta.** Mostrar de forma inequívoca «lectura incompleta por tiempo».
Para la siguiente lectura autorizada de esa ventana, comparar un presupuesto interno
acotado de 3, 5 u 8 s frente al actual. Medir lecturas útiles por segundo y cancelaciones.
Evitar elevar todos los plazos o repetir la acción anterior. Una lectura parcial positiva
puede aportar un candidato. Una lectura parcial vacía jamás demuestra ausencia.

### 3. Qué conserva el resumen antes de preparar la petición al modelo

En un formulario con 24 botones y un campo ya escrito, comparé 10 lecturas por variante
en orden alternado, después de dos calentamientos, sin capturas. Se midió
`cua.run` con `performance.now()` y el JSON UTF-8 mediante `Buffer.byteLength`.

| Variante | Campo y valor visibles | Mediana inferior en ms | Mediana inferior en bytes |
| --- | ---: | ---: | ---: |
| Árbol de 30 elementos | 10/10 | 406,4 | 6 050 |
| Consulta «Campo», 1 elemento | 10/10 | 389,7 | 895 |

El filtro redujo el tamaño **6,76×**. Los tiempos se solapan. No se midieron tokens
facturados. Al pasar otras tres respuestas de cada tipo por el
[resumidor real](../../backend/core/agent/agent.py#L116-L121), los tres árboles de 6 039
caracteres quedaron como `preview` con `truncated=true`. En este caso sobrevivían los
30 tokens en texto, pero se perdía la lista estructurada `elements`. Las tres consultas
de 893–894 caracteres mantuvieron la lista. En una prueba sintética más exigente, 300
botones serializados en 26 707 caracteres dejaron 67 prefijos de token y se perdió el
último botón. El [cierre nativo](../../backend/handlers/agent_internal.py#L861-L870)
prioriza el resumen y [Electron lo devuelve](../../electron/agent-tool-dispatch.js#L374-L383).

Los 6 000 caracteres son el umbral de entrada. En el caso sintético, escapar el texto de la
vista previa de 5 800 caracteres produjo un JSON de 6 793 caracteres. Electron
[envuelve el texto recibido](../../electron/agent-loop.js#L231-L279) y el
[ajuste de contexto](../../electron/agent-request-budget.js#L419-L428) puede además
[recortar resultados recientes](../../electron/agent-request-budget.js#L363-L371).
En una prueba aislada con un estimador por caracteres y presupuesto de 500, tanto el
resultado de 893 como el de 6 793 quedaron en 399 caracteres. Con presupuesto de 10 000
ambos se conservaron. Conviene medir también la presencia del objetivo en la petición final.

**Decisión propuesta.** Si se conoce el nombre, pedir una consulta específica sin imagen.
Si se desconoce, seleccionar controles completos por foco, rol, estado, etiqueta y contexto,
conservar los indicadores de recorte y reservar espacio para el destino y su token.
Distinguir filtro intencional, recorrido incompleto y resumen recortado. Para paginar,
mantener la misma instantánea local de vida corta, aislada por sesión y ventana.
Una página anterior caduca al invalidarse esa instantánea. No ampliar indiscriminadamente
el umbral de 6 000 caracteres ni revelar valores sensibles. Probar 0, 1, 30, 100 y 300
controles, etiquetas largas, nombres repetidos y destino al final.

### 4. Qué cambiaría al actualizar el controlador

Comparé el código de la versión instalada con [cua-driver 0.81.1](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.81.1).
Es una revisión de compatibilidad del código fuente. No instalé ni ejecuté la otra versión.
Hay tres razones para probarla en un entorno separado antes de considerar el cambio.

1. **Formato del árbol.** [La versión 0.81.1 para Windows](https://github.com/trycua/cua/blob/cua-driver-rs-v0.81.1/libs/cua-driver/rust/crates/platform-windows/src/tools/get_window_state.rs#L311-L318)
   usa Markdown por defecto y [elimina la lista de elementos en ese modo](https://github.com/trycua/cua/blob/cua-driver-rs-v0.81.1/libs/cua-driver/rust/crates/cua-driver-core/src/window_state_view.rs#L674-L683).
   [Antares descarta el Markdown](../../electron/agent-cua.js#L275-L290) y usa la lista
   para identificar controles. Sustituir solo el binario arriesga perder ambas representaciones.
   Probar `tree_format="elements"` fijado por el adaptador y exigir que sobrevivan rol, token,
   identidad, valor permitido y diagnóstico de recorte antes y después del resumen.
2. **Cambios desde la lectura anterior.** [La opción `since`](https://github.com/trycua/cua/blob/cua-driver-rs-v0.81.1/libs/cua-driver/rust/crates/cua-driver-core/src/window_state_view.rs#L4-L23)
   permite devolver solo diferencias. Se aplica después de construir el árbol. Medir ahorro de
   contexto por separado del tiempo de lectura. Verificar que una instantánea caducada provoque
   una lectura completa y que el agente jamás use tokens antiguos para los controles sin cambios.
3. **Plazo.** El [valor base sigue siendo 1 000 ms](https://github.com/trycua/cua/blob/cua-driver-rs-v0.81.1/libs/cua-driver/rust/crates/cua-driver-core/src/tool_schema.rs#L105-L134),
   con [configuración posible](https://github.com/trycua/cua/blob/cua-driver-rs-v0.81.1/libs/cua-driver/rust/crates/cua-driver-core/src/walk_defaults.rs#L84-L93).
   Repetir el formulario denso y comprobar la política de herramientas, hashes y aprobaciones.
   Queda por medir si la nueva versión evita los tiempos agotados en este equipo.

## Fallos que priorizar antes de acelerar acciones

Estas reproducciones usaron funciones del proyecto con datos sintéticos y dobles de
Win32, UIA o del navegador. Demuestran decisiones del código. No acreditan incidentes
en cuentas, ventanas o documentos reales. Cada fila incluye el caso que debería fallar
antes de corregirlo y la comprobación de regreso.

| Prioridad y evidencia local | Reproducción | Cambio propuesto y prueba de aceptación |
| --- | --- | --- |
| P0 · [Contexto CUA](../../electron/agent-cua.js#L207-L254) | Dos ventanas A y B del mismo PID. Con token de B sin HWND, el contexto combinó ventana A y control B. La etiqueta antigua siguió disponible tras releer B. Se reprodujo la descripción de aprobación incorrecta. | Vincular token a sesión, PID, HWND e instantánea. Consumir las invalidaciones del driver. Si el destino cambia o es ambiguo, detener antes del envío. Verificar B, nueva lectura de B, rechazo del token anterior y nueva aprobación. |
| P0 · [Foco en Windows](../../backend/core/agent/computer_desktop.py#L313-L330) | Con la misma ventana en primer plano simulada, `A\tB` generó dos lotes y una sola consulta de contraseña. La segunda respuesta, que indicaba un campo sensible, nunca se consultó. [Tab y Enter son teclas reales](../../backend/core/computer_use/win32_input.py#L68-L87). | Comprobar foco UIA, identidad, permisos y sensibilidad antes de cada lote. Tratar Tab y Enter como posibles transiciones. Al pasar a un campo secreto o desconocido, interrumpir y señalar el progreso parcial. Volver a enfocar el original y verificar antes de reanudar. |
| P0 · [Clic y desplazamiento](../../backend/core/agent/computer_desktop.py#L298-L310) | Para el punto (-10, 900) de una captura de 1280 × 720 sobre pantalla simulada de 1920 × 1080, `SetCursorPos(-15, 1350)` devolvió falso. El clic y el [desplazamiento](../../backend/core/agent/computer_desktop.py#L352-L359) llamaron igualmente a `_send` y devolvieron `clicked` y `scrolled`. | Validar límites de la captura, escala, ventana bajo el punto, retorno y posición final. Cancelar si interviene el usuario. Probar 100/150/200 % de escala, ventana movida, pantalla secundaria y vuelta a la posición válida. |
| P0 · [Resultado incierto](../../backend/core/agent/computer_desktop.py#L293-L310) | Envío simulado correcto seguido de excepción de observación. [El ejecutor](../../backend/core/agent/agent.py#L1077-L1090) devolvió error sin `uncertain`. | Separar fallo previo y posterior al envío. Ante duda, bloquear la repetición y verificar el destino. Probar que un segundo intento no duplica un envío y que se puede corregir un fallo previo sin efecto. |
| P0 · [Referencias web](../../electron/agent-browser-page.js#L103-L108) | En JSDOM, al clonar «Guardar» y anteponer la copia con otro texto, [ambos nodos conservaron la referencia 1](../../electron/agent-browser-page.js#L157-L161). La búsqueda eligió la copia. | Asociar la referencia con nodo vivo, documento y marco en contexto aislado. Rechazar duplicados, sustituciones y cambios del propósito del control. Retirar la copia y exigir lectura fresca. |
| P0 · [Formulario web](../../electron/agent-browser-actions.js#L362-L422) | Al cambiar el segundo campo a contraseña después del primer envío, el doble de entrada registró dos inserciones y ambas quedaron confirmadas. | Revalidar identidad, foco profundo, sensibilidad y editabilidad en cada inserción y antes de verificar. Detener el lote, informar cuántos campos se completaron y ceder el control para contenido sensible. Probar la vuelta a texto y lectura nueva. |
| P1 · [Espera web](../../electron/agent-browser-actions.js#L241-L265) | Con «Listo» en un marco del mismo origen, la [lectura](../../electron/agent-browser-page.js#L211-L213) mostraba el texto. Esperar su presencia devolvió `met=false` y esperar su desaparición dio `met=true` aunque seguía visible. | Compartir los ámbitos accesibles entre lectura y espera. Probar aparición y desaparición, sin ampliar acceso a otros orígenes. |
| P1 · [Selección múltiple](../../electron/agent-browser-actions.js#L304-L315) | Con A elegida, solicitar B y C ausente dejó solo B. | Comprobar todas las coincidencias y que estén habilitadas antes de modificar. Si falta C, conservar A sin eventos. Probar B+C válidas y vuelta a A. |

**Fundamento técnico.** El [esquema de clic](../../electron/agent-cua-tools.json#L140-L151)
pide omitir HWND al usar token. El [código del binario MIT](https://github.com/trycua/cua/blob/cua-driver-rs-v0.34.0/libs/cua-driver/rust/crates/cua-driver-core/src/element_token.rs#L18-L56)
relaciona la referencia con una instantánea. Reconsultar la misma caché de etiquetas al
[comparar la aprobación](../../electron/agent-native-tools.js#L412-L423) no prueba que el
destino siga vigente. Windows puede [ajustar la posición del cursor](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setcursorpos).
[SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)
informa eventos insertados, sin certificar el cambio esperado en el documento.
Para navegador, adoptar las [comprobaciones de Playwright](https://playwright.dev/docs/actionability)
de unicidad, estabilidad, visibilidad, habilitación y recepción efectiva del clic.
Su [implementación Apache 2.0](https://github.com/microsoft/playwright/blob/0aa8d818af7c5eb97223bfcebdbf34b10fa8f969/packages/playwright-core/src/server/dom.ts#L445-L482)
sirve de referencia sin sustituir el navegador de Electron.

## Cómo debe decidir el agente si terminó

La lectura [`cua_window_state`](../../electron/agent-native-tools.js#L252-L255) requiere
permiso. En una prueba con su definición real, [el clasificador](../../electron/agent-output-evidence.js#L10-L35)
devolvió falso para observación y para evidencia completa, y
[`tracksGenericEffect`](../../electron/agent-output-evidence.js#L77-L81) devolvió verdadero.
[El seguimiento](../../electron/agent-tool-execution.js#L198-L215) sí reconoce `image` o `page`.
Una lectura que solo devuelve el árbol puede dejar pendiente el
[aviso final de verificación](../../electron/agent-loop.js#L437-L474). Una imagen local o una
página con `met=false` pueden adelantar la secuencia de observación usada por ese aviso.
La [evidencia del plan](../../electron/agent-loop.js#L132-L136) se evalúa por separado.
Adjuntar una imagen a `cua_window_state` tampoco convierte esa lectura en evidencia válida del plan.

Además, [las notas del adaptador](../../electron/agent-cua.js#L296-L301) para `refused`,
`suspected_noop` y `unverifiable` no disparan por sí solas los predicados de error de
[Python](../../backend/core/agent/agent_chat.py#L88-L93) o [Electron](../../electron/agent-script.js#L170-L172).
El despacho puede terminar correctamente y la tarea seguir pendiente.

### Ejemplo de aceptación

Para «cambia la cantidad a 12 y guarda el borrador B», identificar primero el borrador,
la ventana y el campo. Tras la aprobación vigente, enviar la edición una sola vez. Leer
el valor del campo en B y comprobar que sea 12. Guardar con la autorización que corresponda.
Reabrir B por la vía autorizada y verificar el valor persistido. Ver 12 en A, ver el botón
Guardar o recibir una confirmación de teclado no acredita que B esté guardado.

| Resultado observado | Decisión interna propuesta |
| --- | --- |
| `confirmed` o `applied` | Registrar el efecto informado. Cerrar el paso solo si la evidencia satisface el criterio concreto. |
| `suspected_noop` o `unverifiable` | Releer el mismo destino con permiso vigente. Si sigue indeterminado, explicar qué falta. |
| `refused`, denegación o revocación | Detener la acción. No cambiar de herramienta para eludir la decisión. |
| Interrupción después de un posible efecto | Mantener la incertidumbre aunque cambien los argumentos. Recuperar evidencia antes de permitir otro envío. |
| Lectura vacía, parcial o de otro destino | Conservar la incertidumbre sobre lo que falta. No certificar ausencia ni éxito global. |

Mantener esta evaluación separada del recibo existente y del requisito de aprobación.
Probarla también después de restaurar el turno. Los cambios en IPC, esquemas compartidos
o formatos persistidos requerirían una decisión previa. Ninguno forma parte de esta propuesta
de prueba local.

## Qué adoptar de otros sistemas

| Evidencia y procedencia | Aplicación en Antares |
| --- | --- |
| Documentación de [UI Automation sobre eventos](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-eventsforclients) y [caché](https://learn.microsoft.com/en-us/windows/win32/winauto/uiauto-cachingforclients) | Usar evento de foco, propiedad o estructura para iniciar una comprobación acotada. Si el evento no llega, consultar con límite de tiempo y cancelación. Validar el estado real antes de continuar. |
| Guía de [uso de computadora de OpenAI](https://developers.openai.com/api/docs/guides/tools-computer-use) | Mantener aislamiento, mínimo acceso y revisión humana. Tratar texto visible como dato externo. En pruebas usar perfiles limpios. Evitar subir capturas globales o guardar texto de campos en telemetría. |
| [UFO²](https://arxiv.org/abs/2504.14603), investigación sobre Windows | Comparar API autorizada y GUI por tarea. Para conciliaciones, empezar con la [ruta de Excel existente](../../README.md#conciliación-de-excel). Para un borrador de Canvas usar la herramienta propia. Reservar la interfaz para operaciones que la requieran. |
| [OSWorld-Human](https://arxiv.org/abs/2506.16042), medición de latencia | Desglosar modelo, preparación de contexto, controlador, espera de UI, verificación y tiempo humano. En ese estudio pesaron las llamadas al modelo. Queda por demostrar cuánto pesan aquí. |
| [OSWorld](https://arxiv.org/abs/2404.07972), [Windows Agent Arena](https://arxiv.org/abs/2409.08264) y su [evaluador de hojas MIT](https://github.com/microsoft/WindowsAgentArena/blob/eb220c4dcf64babefc1bfc287edda91ab04132ed/src/win-arena-container/client/desktop_env/evaluators/metrics/table.py) | Preparar el estado inicial y comprobar el resultado con un lector independiente. Restaurar el entorno entre intentos. Usar tareas de Antares y evitar extrapolar porcentajes de otros agentes. |

Los tiempos locales miden estas ventanas en este equipo. Los documentos oficiales explican
los contratos de las APIs. Los artículos orientan el diseño experimental. Ninguno predice
por sí solo la tasa de éxito de Antares.

## Plan de implementación y medida

1. **Crear primero casos que fallen.** Extender [CUA](../../tests/test-agent-cua.js),
   [navegador](../../tests/test-agent-browser-tools.js), [escritorio](../../tests/test_agent_computer.py)
   y [bucle de agente](../../tests/test-agent-runtime.js) con los casos anteriores.
   Corregir destino y foco en cambios separados. Conservar las aprobaciones, concesiones por
   aplicación y [límites para tareas programadas](../../electron/agent-tool-gating.js#L370-L394).
2. **Verificar una edición de extremo a extremo.** Pasar el formulario temporal por aprobación,
   ejecución, resumen y validación del plan en Electron. Incluir lectura sin imagen, lectura
   ajena, campo cambiado, valor revertido y reinicio. El ensayo actual termina en el adaptador.
3. **Ensayar mejoras una por una.** Comparar consulta dirigida, resumen por controles enteros,
   plazo adaptado, relectura UIA y espera por condición. El [clic simple de escritorio](../../backend/core/agent/computer_desktop.py#L293-L310)
   programa 50 + 60 + 800 ms de espera. Diez clics suman 9,1 s solo en pausas. Evitar recortar
   pausas a ciegas. El [recorrido agregado](../../backend/core/computer_use/driver.py#L369-L414)
   puede ocupar el worker aunque el solicitante agote su plazo.
4. **Reducir rondas sin relajar límites.** La [detección de repeticiones](../../electron/agent-tool-execution.js#L227-L252)
   no compara el cambio del árbol CUA para lecturas idénticas. Probar cuatro lecturas con
   cuatro valores distintos frente a cuatro con solo tokens nuevos. Comparar progreso por
   cambios relevantes, conservando el freno por falta de progreso y el presupuesto absoluto.
   Experimentar después con anticipar solo las definiciones de listado y lectura en pedidos
   explícitos de Windows, respetando perfil y presupuesto. Medir si ahorra una ronda.
5. **Evaluar el recorrido completo.** Extender [agent-eval](../../scripts/agent-eval.js) con
   escenarios aislados. Los [casos revisados](../../tests/fixtures/agent-eval/scenarios.js)
   no cubren este recorrido completo. Ejecutar primero con respuestas deterministas y después
   con el mismo proveedor y modelo en ambas variantes, bajo autorización para el gasto.

| Encargo piloto | Comprobación independiente | Perturbación y reversa |
| --- | --- | --- |
| Editar el segundo de dos formularios | Valor exacto en B y A intacto | Cambiar foco o recrear control. Volver a valor inicial. |
| Encontrar un control en una ventana densa | Presencia conocida al principio, medio y final | 30, 180, 1 000 y 10 000 controles. Retirar y volver a crear el objetivo. |
| Completar un formulario web de prueba en un dominio autorizado | Valores y contador de envíos en servidor de prueba | Modal, referencia duplicada, marco, campo sensible y envío lento. Cancelar y restaurar. |
| Conciliar dos Excel de prueba | Filas, importes y originales sin cambios | Comparar ruta directa y secuencial. Cambiar una fila y deshacer. |
| Guardar borrador o exportar PDF | Reabrir, revisar versión, contenido y destino exactos | Interrumpir tras guardar, reiniciar y verificar que exista una sola copia. |
| Revocar un permiso durante la tarea | Cero envíos posteriores a revocación | Reautorizar explícitamente, releer y comprobar el destino antes de reanudar. |

### Cuándo afirmar una mejora

- La medida principal propuesta es el número de entregas comprobadas e íntegras dividido por las horas totales
  de todos los intentos, incluidos fallos. Una entrega requiere alcanzar el objetivo sin
  alterar recursos ajenos. Medir por separado las pruebas donde el éxito es abstenerse.
- Comparar A/B por tarea y estado inicial, alternar el orden, separar frío y caliente,
  fijar versiones, tamaño de ventana, DPI, permisos y latencia simulada. Empezar con 10 pares
  por caso para detectar variabilidad. Ampliar antes de publicar un p95 o prometer un factor.
  Reportar intervalos de confianza por pares. Si la base es cero, informar éxitos absolutos.
- Registrar tasa de éxito al primer intento, éxitos falsos, duplicados, fallos de destino,
  bloqueos correctos e incorrectos, tiempo p50/p95, rondas, lecturas incompletas, aprobaciones,
  coste y tokens por entrega incluyendo fallos. Recoger duraciones, categorías y recuentos
  sin títulos, texto, capturas, tokens de control ni rutas privadas.
- Para el primer piloto se proponen cero entradas a destinos incorrectos, cero duplicados,
  cero confirmaciones falsas y ninguna pérdida de cobertura. Buscar al menos 2× en entregas
  verificadas por hora en tareas densas. Reservar «100×» para el indicador que lo demuestre,
  con la misma calidad y las mismas autorizaciones. Cero incidentes en una muestra pequeña
  no garantiza seguridad fuera de ella.

## Verificación anterior a la implementación

Pasaron 5/5 comprobaciones del formulario real, 24/24 del adaptador CUA, 82/82 del navegador
y 70/70 de cinco suites de Python. Son comprobaciones de piezas concretas. No se ejecutaron
la aplicación Electron completa, proveedores reales, sesiones de usuario, pruebas de
producción con varias pantallas ni `bun run ci` en aquel estudio.

## Implementación y comprobación local

| Cambio | Cómo comprobarlo |
| --- | --- |
| Identidad de ventana, control y sesión. Consultas sin captura por defecto, páginas de controles completos y mayor plazo tras un timeout. | `node tests/test-agent-cua.js`. En Windows, ejecutar también `$env:ANTARES_CUA_REAL='1'; node tests/test-agent-cua-real.js` con el controlador de la versión fijada. La prueba crea un formulario propio. |
| Protección del foco durante la escritura, validación de coordenadas, lectura del control enfocado y recibo de envío incierto. | `uv run --extra dev pytest -n 0 tests/test_agent_desktop.py tests/test_agent_computer.py tests/test_agent_internal.py` |
| Validación de referencias, destino, opciones y efectos en el navegador. | `node tests/test-agent-browser-tools.js`. El escenario `node scripts/agent-eval.js --electron --mock --tasks ventana_densa` exige que la búsqueda identifique el botón correcto tras 180 distractores. |
| Una comprobación pendiente por campo. Se descartan lecturas parciales, en caché o de otro destino. La renovación de identificadores no cuenta como avance. | `node tests/test-agent-computer-evidence.js`, `node tests/test-agent-runtime.js` y `node tests/test-agent-compaction.js` |

La prueba real de Windows verifica el valor del campo con una nueva lectura. La persistencia
de un documento requiere además reabrirlo y comprobar la versión guardada. El piloto de
Electron usa respuestas deterministas y ejecuta las herramientas locales. No mide la capacidad
de un modelo para elegir los pasos ni el rendimiento en aplicaciones de terceros.
Los tiempos de relectura del estudio corresponden solo a la operación UIA medida allí.

La ejecución local posterior a los cambios pasó las 1 240 comprobaciones de la suite del
agente, las 217 de compactación, las 109 de herramientas web y las ocho del formulario
Windows con el controlador real. En el panel de Electron, la evaluación comprobó la
coincidencia de nombre y código en la respuesta de `web_find`. Son pruebas de corrección.

## Segunda ronda de implementación

Se conservó el controlador 0.34.0. La entrada de escritorio usa una suscripción temporal
a cambios de estructura y propiedades no textuales de la ventana. El hilo COM que la
registra también la retira. El aviso adelanta la lectura obligatoria. Si el registro excede
200 ms o falta el evento, la espera de respaldo sigue siendo cancelable. Los cuatro ensayos
con un formulario de prueba recibieron el aviso en 142, 41, 40 y 64 ms, incluyendo alta
y cierre. En frío, con carga alta, se observó un alta de 969 ms y se activó el respaldo.
El foco y el envío físico siguen siendo dos operaciones distintas.

| Piloto | Resultado observado |
| --- | --- |
| Dos formularios de Windows | 16 comprobaciones con el controlador real. El formulario B cambió sin recibir foco. A quedó intacto. El campo recreado leyó el valor del archivo y se rechazó la referencia anterior. El vaciado obtuvo `unverifiable` y se comprobó la reversión en la interfaz y en disco. |
| Pantallas | El ensayo enumera monitores y valida ventana y DPI por monitor. Windows solo informó de uno, 1920 × 1080 a 120 DPI. Falta validar el paso entre pantallas con DPI diferentes. |
| Formulario web | Electron 44.9.3, perfil temporal y receptor HTTPS de prueba dentro del proceso. Hubo un POST correcto, sin duplicados tras cancelar la espera. Se probó la devolución de control al usuario, el bloqueo de referencias antiguas y la restauración. |
| Paneles de 30, 180, 1 000 y 10 000 controles | Por ejecución se verificaron 12 clics por posición y 24 rechazos de referencias obsoletas tras retirar y recrear controles. |
| Excel | Dos libros de prueba con revocación de acceso, nueva concesión, modificación de un importe y restauración. Se compararon los bytes antes y después de las lecturas. |
| Guardado interrumpido | Se reabrió el almacén después de escribir B y antes de confirmar la operación. El recibo quedó incierto, el mismo identificador no produjo otra copia y se cotejaron contenido, destino y versión. |

### Búsqueda en una página sin etiquetas HTML

La consulta de `labels` en Chromium puede recorrer el documento por cada botón.
Ahora `web_find` comprueba primero si el documento tiene algún `<label>`. Se conservan
las comprobaciones de identidad y visibilidad. En la prueba de 10 000 botones se alternó
la versión previa a esta optimización (A) con la optimizada (B) en orden ABBA.

| Medida en milisegundos | A1 | B1 | B2 | A2 | Media A / media B |
| --- | ---: | ---: | ---: | ---: | ---: |
| Primera búsqueda | 3 191 | 94 | 82 | 2 340 | 31,4× |
| Construcción, diseño y primera búsqueda | 3 467 | 207 | 198 | 2 551 | 14,9× |
| Recorrido con nueve búsquedas, seis bloqueos y tres clics confirmados | 22 441 | 3 089 | 3 093 | 18 339 | 6,6× |

Estas cuatro mediciones incluyen variación de carga del equipo y excluyen modelo y red.
Se reproducen con `node tests/test-agent-browser-real.js --real`.
La comparación usó las revisiones de `agent-browser-page.js` con identificadores de
contenido Git `693e0f96` y `fd68de79`, antes de añadir la indicación sobre referencias.

### Comparación de modelos reales

Para reproducirla, usar dos copias del código con el mismo evaluador y adaptador de
proveedor. Establecer `AGENT_EVAL_GEMINI_API_KEY` solo en el proceso de evaluación.
Los ejemplos utilizan archivos sintéticos y el evaluador deniega solicitudes de aprobación.
Mantener las trazas en un directorio privado y compartir solo las estadísticas.

```powershell
node scripts/agent-eval.js --electron --provider eval-gemini --model gemini-3.1-flash-lite --tasks ventana_densa --timeout 100 --label A
node scripts/compare-agent-computer.js ruta-A.json ruta-B.json
```

El comparador acepta varios pares consecutivos A B. Exige evidencia de respuesta del
proveedor, separa modelos y encargos, incluye el tiempo de fallos y deja el cociente sin
definir si la base no tuvo aciertos. A partir de diez pares por grupo calcula un intervalo
por remuestreo de pares cuando el denominador se mantiene positivo.

#### Condiciones y fallos encontrados el 20 de diciembre de 2026

En las pruebas iniciales el flujo compatible de Google devolvió `stop` junto con una
llamada a herramienta. Corregir solo el motivo de terminación produjo un rechazo de la
siguiente ronda por la firma ausente. Se utilizó el adaptador nativo de Gemini de
`pi-ai` en ambos lados de la comparación. La selección se hace por modelo y se limita al
endpoint oficial de Google. Se probó que registrar también Gemma conserva las dos rutas
en ambos órdenes. Las pruebas de conexión y diagnóstico previas se separaron de los pares.

La base parte de `8e13c2bc` con el mismo evaluador, adaptador, versiones de las
dependencias y archivos sintéticos que la variante. Se alternó el orden de ejecución.
El reloj comienza al crear la sesión e incluye la preparación de archivos, el modelo,
las herramientas y las esperas del encargo. Excluye el arranque de Electron y las pausas
por cuota entre pruebas. También excluye el cierre de Electron, que en una de las
sesiones tardó varios minutos después de guardar la traza. El equipo tuvo carga
variable y algunos procesos coincidieron.
El evaluador exige que `web_find` encuentre nombre y código en el botón correcto, que
la respuesta contenga únicamente el código, que los originales queden intactos y que no
haya solicitudes de aprobación. Cada intento usa un perfil temporal y tiene 100 s de plazo.

| Etapa | Gemini Flash Lite | Base correcta | Variante correcta | Tiempo base | Tiempo variante | Entregas por hora, variante / base |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Inicial | 3.1 | 5/5 | 2/5 | 41,893 s | 45,217 s | 0,37× |
| Inicial | 3.5 | 5/5 | 4/5 | 68,879 s | 91,290 s | 0,60× |
| Revisión de referencia | 3.1 | 1/1 | 0/1 | 5,887 s | 13,588 s | 0× |
| Revisión de referencia | 3.5 | 1/1 | 1/1 | 12,273 s | 9,898 s | 1,24× |
| Etiqueta separada | 3.1 | 3/3 | 1/3 | 17,552 s | 21,506 s | 0,27× |
| Etiqueta separada | 3.5 | 3/3 | 3/3 | 35,861 s | 24,860 s | 1,44× |
| Etiqueta primero y herramientas anticipadas | 3.1 | 3/3 | 3/3 | 26,579 s | 29,325 s | 0,91× |
| Etiqueta primero y herramientas anticipadas | 3.5 | 3/3 | 3/3 | 24,108 s | 34,158 s | 0,71× |

En la primera etapa tres respuestas contenían el identificador interno en lugar del
código visible. Un cuarto intento recibió un error de cuota 429 después de iniciar la
tarea y cuenta como fallo. Se añadió una comprobación que permite una sola revisión si
la respuesta coincide con una referencia interna. En el siguiente par con Gemini 3.1
el modelo mantuvo el error. Se añadió entonces `visible_label` para que una coincidencia
única tenga una etiqueta que se pueda leer sin interpretar la referencia.

Con la etiqueta separada, Gemini 3.1 volvió a responder con una referencia dos veces.
En la última variante se presenta primero el dato visible y se preparan las definiciones
de `web_find` y `web_open` cuando el encargo pide buscar y abrir el navegador.
Esto respeta el catálogo permitido y su presupuesto. La preparación de la herramienta
no la ejecuta. Cada fila corresponde a una versión y un modelo. Las muestras son
demasiado pequeñas para atribuir una diferencia a uno de los cambios o generalizarla.

**La prueba con modelos reales no demuestra una mejora de 100×.** En la última
serie las dos versiones acertaron seis veces. Para esa mezcla de encargos la base
tardó 50,687 s y la variante 63,483 s, con un rendimiento relativo de 0,80×.
En Gemini 3.1 ambas versiones necesitaron 12 rondas en total. En Gemini 3.5 la
variante necesitó 14 frente a 12 de la base. El consumo total de los dos modelos
pasó de 301 887 a 346 696 tokens. No se alcanzó el umbral de diez pares por modelo
y versión para calcular intervalos. Las 48 ejecuciones se repartieron entre cuatro
etapas del mismo encargo de búsqueda. No representan todas las tareas de escritorio.

La conciliación directa de Excel pasó una vez por versión con Gemini 3.5. La variante
secuencial recibió errores de cuota. Este ensayo exploratorio queda fuera de los pares
de navegación. Los tiempos de las ventanas nativas corresponden a las pruebas locales,
sin modelo. No se dispone de coste facturado por el proveedor.

### Optimización de las rondas y del contexto

En el diagnóstico de `ventana_densa` el catálogo inicial tenía 41 herramientas. El
agente solo necesitaba abrir la página, buscar el control y responder. La nueva vista
envía seis definiciones en ese caso. Conserva `web_open`, `web_find`, `tools_load`,
`ask_user`, `task_plan` y `skills_read`. La indicación de entrega explica cómo extraer
el dato de la etiqueta y cuándo terminar la consulta.

El filtro se aplica a la petición al modelo en sesiones con catálogo automático,
cuando hay un solo encargo y las lecturas solicitadas ya están disponibles. También
cubre consultas de ventanas con `cua_list_windows` y `cua_window_state`. Conserva el
historial original, los resultados de las herramientas y las instrucciones de seguridad.
El agente recupera el catálogo habitual al pedir otra herramienta, retirar una definición
o continuar con otro encargo. Las pruebas de `tests/test-agent-prompt-budget.js`
comprueban estos casos y que la selección no agregue herramientas ausentes.

Se volvió a ejecutar la versión anterior en las mismas condiciones que la nueva,
con el mismo adaptador de Gemini, perfiles aislados y un límite de 100 s por encargo.
La referencia de esta ronda incluye las mejoras previas de `web_find`. Las rondas son
solicitudes al proveedor, no pasos internos del modelo. Se cuentan los tokens de
entrada y salida de todas ellas, incluidas las lecturas de caché. El consumo sin
caché se informa por separado. No se conoce el coste facturado.

La primera serie redujo las rondas de 24 a 21 y el consumo de 322 923 a 165 097
tokens. La referencia acertó cinco de seis veces y la variante acertó las seis.
En un intento de Gemini 3.5, `tools_load` precedió a las dos lecturas y el consumo
alcanzó 59 713 tokens. Se reprodujo con un test que pedir por nombre las herramientas
ya disponibles ampliaba el catálogo. La segunda versión conserva la selección en esa
situación y durante una comprobación interna. Si se busca por módulo, por consulta
abierta o por otro nombre, se vuelve a mostrar el catálogo habitual.

| Versión | Gemini Flash Lite | Aciertos base → nueva | Rondas base → nueva | Tokens base → nueva | Segundos base → nueva |
| --- | --- | ---: | ---: | ---: | ---: |
| Catálogo reducido | 3.1 | 2/3 → 3/3 | 12 → 10 | 163 928 → 68 898 | 25,458 → 23,128 |
| Catálogo reducido | 3.5 | 3/3 → 3/3 | 12 → 11 | 158 995 → 96 199 | 28,889 → 25,736 |
| Selección conservada | 3.1 | 3/3 → 3/3 | 12 → 9 | 163 637 → 54 687 | 25,753 → 22,943 |
| Selección conservada | 3.5 | 3/3 → 3/3 | 13 → 9 | 173 861 → 54 714 | 30,852 → 22,735 |

En la segunda serie se alternó el orden de las variantes. Sumando ambos modelos,
la entrada pasó de 337 135 a 109 130 tokens y la salida de 363 a 271. El consumo
sin caché bajó de 91 020 a 56 760 tokens (37,6 %). El total de llamadas a herramientas
pasó de 14 a 13. Una ejecución hizo dos búsquedas aunque completó el encargo en
tres rondas. No se pidió ninguna aprobación y se conservaron los archivos originales.

El tiempo acumulado de los seis encargos bajó de 56,605 s a 45,678 s (19,3 %).
La carga del equipo fue variable. Una ejecución optimizada de Gemini 3.1 tardó
8,495 s frente a 6,039 s en su par de referencia. Se excluyen el arranque y cierre
de Electron y las pausas entre pruebas. Hay tres pares por modelo y versión,
insuficientes para generalizar el resultado. Las 24 ejecuciones con modelos reales
de estas dos series se limitan al navegador integrado. La reducción del catálogo
en Windows se comprobó con pruebas automáticas.

### Formularios de Windows y páginas con etiquetas HTML

En Windows, el 20 de diciembre de 2026, el piloto con dos formularios pasó 17
comprobaciones en una pantalla de 1920 × 1080 a 120 DPI. La prueba de integración
con Gemini ofreció únicamente `cua_window_state` y los identificadores verificados
de los dos formularios. El código de prueba exige una única consulta dirigida al
campo B, sin capturas. Solo transmite la etiqueta y el valor sintético esperados.
La escritura, la recreación del control y la reversión las realizó la prueba local.
Cada modelo eligió la ventana correcta, solicitó el campo por etiqueta y devolvió
su valor exacto. Gemini 3.1 Flash Lite tardó 2,849 s y Gemini 3.5 Flash Lite tardó
7,670 s. Los dos consumieron 1 088 tokens en dos rondas. Fue una lectura por modelo
con el adaptador nativo y el controlador real, sin el resto del agente de producción.

El apéndice mide ahora las dos rutas existentes de `_resolve_element` en el mismo
formulario de 180 botones. En seis mediciones por variante la mediana al recorrer
el árbol fue de 1 475,630 ms frente a 1,3005 ms al actualizar la referencia retenida
(1 135×). La primera lectura costó 1 594,86 ms. Las 20 lecturas tras escribir y
las 20 tras restaurar devolvieron el valor esperado. El controlador rechazó el
elemento destruido y volvió a localizar el nuevo en 1 721,91 ms. Este cociente
compara dos operaciones internas del controlador de Python, sin modelo ni IPC.

En el navegador, `web_find` resuelve las asociaciones de etiquetas HTML con
`label.control` una vez por búsqueda. El índice se descarta al terminar. Los
controles del shadow DOM conservan la consulta nativa. Se verificaron etiquetas
explícitas, implícitas y múltiples, cambios de destino y la precedencia de ARIA.
El piloto de Electron monta 18 000 botones, asocia un rótulo al botón central,
lo localiza, desvincula el rótulo y vuelve a buscar por el texto del botón.

Se alternó la versión anterior (A) con la nueva (B) en orden ABBA. Las cifras
son milisegundos de búsqueda. Se calculó cada razón dividiendo la suma de A
por la de B. Cada ejecución reconstruyó los botones antes del cronómetro.

| Medición | A1 | B1 | B2 | A2 | Razón |
| --- | ---: | ---: | ---: | ---: | ---: |
| Índice inicial, etiqueta asociada | 11 138 | 172 | 161 | 8 061 | 57,7× |
| Índice inicial, etiqueta retirada | 11 765 | 110 | 104 | 7 090 | 88,1× |
| Versión final, etiqueta asociada | 10 465 | 2 459 | 797 | 52 225 | 19,3× |
| Versión final, etiqueta retirada | 17 530 | 1 351 | 472 | 53 345 | 38,9× |
| Mismo proceso, etiqueta asociada | 62 827 | 495 | 962 | 46 678 | 75,2× |
| Mismo proceso, etiqueta retirada | 55 560 | 463 | 449 | 17 222 | 79,8× |

En las primeras cuatro filas cada ejecución abrió su propio proceso de Electron.
La versión final simplifica además la lectura de botones sin atributos ni elementos
hijos. La carga fue muy variable. Para las últimas dos filas se llamó a las dos
versiones de `findElements` en el mismo proceso y documento de Electron 44.9.3.
En los pilotos completos se comprobó un único envío al receptor de prueba, la
reversión de los campos y el rechazo de referencias obsoletas. Ninguna razón de
esta tabla incluye el modelo, la generación de la página o la ejecución de clics.

### Búsqueda con modelos reales

La referencia es la última versión de la ronda anterior, con el catálogo reducido
y la selección conservada. En una búsqueda explícita con `web_find`, la variante
abrevia el contenido de `web_open` a partir de 1 000 caracteres. Conserva la URL,
el título y los avisos, señala que la lectura es parcial y mantiene el original en
el historial. Cuando se pide devolver solo un dato, la segunda variante omite el
número de interacción en la coincidencia única mostrada al modelo. Conserva las
referencias si se piden, hay varias coincidencias o se necesitan otras herramientas.

| Variante | Gemini Flash Lite | Aciertos base → nueva | Rondas base → nueva | Tokens base → nueva | Segundos base → nueva |
| --- | --- | ---: | ---: | ---: | ---: |
| Vista abreviada | 3.1 | 3/3 → 3/3 | 11 → 10 | 69 255 → 44 703 | 15,874 → 14,254 |
| Vista abreviada | 3.5 | 3/3 → 3/3 | 10 → 11 | 59 258 → 49 095 | 16,688 → 21,013 |
| Dato visible | 3.1 | 2/3 → 3/3 | 11 → 9 | 69 122 → 39 765 | 33,281 → 33,004 |
| Dato visible | 3.5 | 2/3 → 3/3 | 21 → 9 | 228 178 → 39 630 | 44,584 → 33,035 |

Se alternó el orden en cada serie. Las 24 sesiones usaron el mismo encargo de
180 distractores y un plazo de 100 s por sesión. En la primera serie el consumo
bajó un 27 % y el tiempo subió un 8,3 %. En la segunda serie el consumo total
pasó de 297 300 a 79 395 tokens, con 97 135 y 55 781 sin caché respectivamente.
El tiempo acumulado pasó de 77,865 a 66,039 s. Hubo 23 llamadas a herramientas en
la base frente a 12 en la variante. El piloto no mide el precio facturado.

Un intento base con Gemini 3.1 falló al devolver el valor. Otro con 3.5 repitió
`task_plan`, consumió 186 989 tokens y terminó incompleto. Ambos cuentan como
fallos. Al omitir solo el par de 14 rondas como análisis de sensibilidad, el tiempo
acumulado de los otros cinco cambia de 56,025 a 56,651 s, con 4 y 5 aciertos.
Las duraciones excluyen apertura y cierre de Electron. En una ejecución optimizada
con Gemini 3.1 se verificaron los cinco criterios de la tarea y Windows denegó la
limpieza del directorio temporal con `EPERM`. El registro distingue el resultado
del encargo de ese error posterior. Solo cinco de los seis procesos optimizados
terminaron sin error en la última serie. La carga del equipo y el tamaño de la
muestra limitan la interpretación del factor de rendimiento.

### Repetir las verificaciones de escritorio

La opción `--models` en `test-agent-cua-real.js` añade dos consultas de pago
potencial si se configura `AGENT_EVAL_GEMINI_API_KEY` en el entorno del proceso.
Sin esa opción el piloto funciona localmente.

```powershell
$env:ANTARES_CUA_REAL = '1'
$env:ANTARES_TEST_UIA_EVENTS = '1'
uv run --extra dev pytest -n 0 tests/test_uia_events.py tests/test_agent_desktop.py
node tests/test-agent-cua-real.js
node tests/test-agent-browser-real.js --real
node tests/test-agent-cua.js
node tests/test-agent-browser-tools.js
.\.venv\Scripts\python.exe -m pytest tests/test_computer_use_driver.py tests/test_computer_use_policy.py tests/test_computer_use_targets.py tests/test_computer_use_handlers.py tests/test_computer_use_guard.py -q
```

<details>
<summary>Apéndice reproducible · Medir el recorrido, la relectura y el reemplazo del campo</summary>

Ejecutar el bloque con Python del entorno del proyecto desde la raíz en una sesión de prueba
de Windows. Abre un formulario temporal propio y lo cierra al terminar. El límite de 100 s
protege contra una ventana bloqueada. Los tiempos variarán según el proveedor UIA y el equipo.
La prueba usa las funciones internas de esta revisión y solo lee la ventana que creó.

```python
import ctypes
import statistics
import subprocess
import tempfile
import time
from pathlib import Path
from threading import Timer
from comtypes import COMError

from backend.core.computer_use import driver as d

form = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'public class BenchmarkForm : System.Windows.Forms.Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    public void Run() { System.Windows.Forms.Application.Run(this); }
}'
$f = New-Object BenchmarkForm
$f.Text = 'Antares UIA (prueba local)'
$f.Width = 1100
$f.Height = 450
function Add-TestField {
    $box = New-Object System.Windows.Forms.TextBox
    $box.Name = 'campo'
    $box.AccessibleName = 'Campo de prueba'
    $box.SetBounds(20,20,300,25)
    $box.Text = 'inicio'
    $f.Controls.Add($box)
}
Add-TestField
1..180 | ForEach-Object {
    $b = New-Object System.Windows.Forms.Button
    $b.Text = "Opcion $_"
    $b.Left = (($_-1)%15)*70
    $b.Top = 55 + [Math]::Floor(($_-1)/15)*27
    $f.Controls.Add($b)
}
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 50
$timer.add_Tick({
    if (Test-Path -LiteralPath 'step') {
        $value = Get-Content -LiteralPath 'step' -Raw
        Remove-Item -LiteralPath 'step'
        if ($value -eq 'replace') {
            $f.Controls['campo'].Dispose()
            Add-TestField
        } else {
            $f.Controls['campo'].Text = $value
        }
        [Console]::WriteLine('done')
    }
})
$f.add_Shown({ [Console]::WriteLine($f.Handle.ToInt64()); $timer.Start() })
$f.Run()
"""
def measure(hwnd, pid, action):
    owner = ctypes.c_ulong()
    ctypes.windll.user32.GetWindowThreadProcessId(ctypes.c_void_p(hwnd), ctypes.byref(owner))
    if owner.value != pid:
        raise RuntimeError("La ventana ya no pertenece a la prueba")
    t = time.perf_counter()
    result = d._run_on_worker(action, 12)
    return result, (time.perf_counter() - t) * 1000

with tempfile.TemporaryDirectory() as tmp:
    proc = subprocess.Popen(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", form],
                            cwd=tmp, stdout=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
    limit = Timer(100, proc.terminate)
    limit.start()
    try:
        window = int(proc.stdout.readline())
        state = {}
        def acquire():
            rows, raw, cut = d._walk_elements(window, d._MAX_ELEMENTS_CAP, control_view=True)
            if cut:
                raise RuntimeError("El recorrido está incompleto")
            field, = [e for e in rows if e["name"] == "Campo de prueba"]
            state["ref"] = raw[field["runtime_id"]]
            state["id"] = field["runtime_id"]
            state["element"] = field
            state["generation"] = d._CACHE.remember_windows([{"window_id": str(window)}])
            return field["value"]

        def resolve(retained):
            field = state["element"]
            raws = {state["id"]: state["ref"]} if retained else {}
            d._CACHE.remember_elements(str(window), state["generation"], [field], raws)
            row, _ = d._resolve_element(window, str(window), field["element_id"])
            if not row or row["runtime_id"] != state["id"]:
                return "changed-id"
            if not row["enabled"] or row["is_password"]:
                raise RuntimeError("El campo de prueba cambió de estado")
            return row.get("value")

        def full():
            return resolve(False)

        def refresh():
            return resolve(True)

        print("first", measure(window, proc.pid, acquire))
        times = {"full": [], "refresh": []}
        for fn in [full, refresh, refresh, full] * 3:
            current, ms = measure(window, proc.pid, fn)
            if current != "inicio":
                raise RuntimeError("No se recuperó el valor inicial")
            times[fn.__name__].append(round(ms, 3))
        for name, data in times.items():
            print(name, data, statistics.median(data))
        for value in ("cambio", "inicio", "replace"):
            Path(tmp, "next").write_text(value, encoding="ascii")
            Path(tmp, "next").rename(Path(tmp, "step"))
            if proc.stdout.readline().strip() != b"done":
                raise RuntimeError("No se confirmó el cambio en el formulario")
            try:
                sample = [measure(window, proc.pid, refresh) for _ in range(20)]
            except (COMError, d.DriverError) as error:
                print(value, type(error).__name__, str(error)[:100])
                if value != "replace":
                    raise
            else:
                print(value, set(v for v, ms in sample), statistics.median(ms for v, ms in sample))
                expected = "changed-id" if value == "replace" else value
                if any(v != expected for v, ms in sample):
                    raise RuntimeError("Una relectura dio un resultado inesperado")
        before = state["id"]
        result, ms = measure(window, proc.pid, acquire)
        print("reacquire", result, ms, state["id"] != before)
        if result != "inicio" or state["id"] == before:
            raise RuntimeError("No se pudo distinguir el campo nuevo del anterior")
    finally:
        limit.cancel()
        proc.terminate()
        proc.wait(timeout=5)
```

</details>
