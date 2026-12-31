# Changelog

Todas las versiones notables de Antares se documentan aquí.

Formato basado en [Keep a Changelog](https://keepachangelog.com/),
y este proyecto sigue [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Puedes elegir el alcance de memoria por conversación y revisar los recuerdos consultados desde «Memoria usada» en cada respuesta. Memoria muestra los orígenes y los cambios, permite restaurar versiones o borrar un recuerdo definitivamente y avisa si detecta credenciales en el chat.

- Si activas la consolidación nocturna, Antares muestra cada semana cuántos recuerdos aprendió o actualizó, cuántas propuestas hizo y cuántas descartó. El aviso abre Cambios de memoria.

- `bun run eval:agent:memory` compara escenarios locales con memoria vacía, entrenada y habilidades revisadas. Guarda un informe por ejecución y permite compararlo con el de otra versión.

- Las habilidades guardan cada aprobación con su origen y evidencia. Desde el historial puedes revisar una versión anterior y aprobar su restauración. Antares compara el éxito tras tres usos por versión, muestra correcciones y tokens medios, y propone revisar errores recurrentes.

- En los ajustes de Memoria puedes activar la búsqueda semántica con un proveedor local o remoto. El agente busca en recuerdos y chats autorizados, reconoce fechas y trabajos anteriores, y muestra citas con fecha local y resúmenes de sesión disponibles.

- Puedes ajustar el umbral de compactación de cada conversación y ver cuántos tokens se ahorraron. El agente limita el contexto añadido por turno, reutiliza la memoria estable y conserva las correcciones y preferencias al resumir.

- El agente registra en el diario qué falló o qué corregiste y revisa los criterios de entrega. En Memoria puedes confirmar o descartar lecciones respaldadas por tus palabras o por operaciones verificadas. La consolidación nocturna destaca las que se repiten en varias tareas.

- Memoria muestra las consolidaciones, sus evidencias y las acciones que se pueden revertir. Permite decidir entre datos contradictorios, fusionar duplicados y archivar recuerdos para liberar espacio. Los hechos y preferencias inferidos renuevan su vigencia con el uso.

- El chat distingue las correcciones del encargo de las preferencias duraderas. Puedes guardarlas para próximas conversaciones, rechazar la propuesta o deshacer el cambio. Antares también sugiere revisar habilidades y procedimientos tras dos correcciones iguales y pide confirmar los formatos repetidos en tres entregas.

- Memoria distingue episodios, conocimientos y procedimientos. El agente consulta un índice breve, busca los detalles cuando los necesita y conserva resúmenes de sesión en el diario. Puedes filtrar por capa, revisar la evidencia y clasificar entidades como organizaciones, proyectos, clientes, lugares, herramientas u otros.

- Puedes probar habilidades sin enviar el mensaje, revisar sus instrucciones y aprobar cambios de versión. Antares incluye seis habilidades desactivables, avisa al importar instrucciones para otras aplicaciones o solicitudes de permisos y comprueba los formatos de entrega compatibles.
- El editor de agentes ofrece una plantilla opcional de seis secciones que puedes adaptar en las indicaciones.

- En el chat puedes ramificar una conversación desde un mensaje, editar y reenviar tras revisar las acciones realizadas, consultar un chat lateral de solo lectura y citar texto de respuestas, tablas y vistas previas.

- El agente muestra qué cambiará, qué regla pide confirmación y qué queda pendiente. Puedes excluir archivos, indicar una alternativa al rechazar, revisar mensajes y revocar permisos de 15 minutos.

- Antares reúne las dudas pendientes en una tarjeta, recuerda las respuestas del chat y permite omitir preguntas. Puedes activar una espera de 30 segundos para continuar con el formato, orden o presentación propuestos.

- El chat permite filtrar y exportar tablas, descargar gráficos, comparar versiones y editar documentos Markdown. La vista previa de Excel identifica las fórmulas pendientes de cálculo. El panel lateral reúne el plan, los archivos y los cambios del turno.

- Puedes compactar el contexto desde el menú del chat o el indicador de uso. El agente conserva los pendientes, el formato y las restricciones del encargo, busca herramientas por sinónimos en español e inglés y recupera resultados largos por partes.

- Los planes admiten criterios, restricciones y cambios por paso. Antares verifica los resultados, conserva avances si falta una fuente y distingue entre detener ahora o al terminar el paso. Puedes pedir una simulación sin cambios y corregir la entrega durante la ejecución.
- Antares adapta las respuestas y los avances al idioma de la conversación. Puedes ajustar la extensión y el trato, valorar respuestas en este equipo y guardar una preferencia solo si la aceptas. Los procedimientos conservan las fórmulas y el código dentro de cada paso.
- Evalúa siete tareas con `bun run eval:agent`, compara tiempo, costo y aciertos con otra versión y guarda casos de fallo con tu autorización. Una regresión bloquea la publicación.
- Encuentra comandos, skills, adjuntos y contactos desde el compositor. Revisa la tarjeta final, los entregables y el costo por sesión, configura topes de gasto y comparte flujos revisados desde la galería.
- Programa rutinas desde el chat en hora de Lima, por archivo, condición o webhook firmado. «Pendiente de ti» reúne preguntas, aprobaciones y resultados que necesitan revisión. Windows avisa al surgir una decisión.

- La memoria local genera notas Markdown por tema. Puedes buscar recuerdos por origen, comparar versiones y restaurarlas. Las tareas repetidas y verificadas pueden generar una propuesta de skill para revisar.
- Puedes revisar las skills y los permisos de un agente propuesto en el chat antes de guardarlo. El editor permite autorizar carpetas y definir pasos de inicio y cierre.
- El asistente personal se conserva al actualizar. Puedes configurar agentes con instrucciones de hasta 16 000 caracteres, elegir su modelo y usar plantillas de oficina, investigación web, organización de archivos, redacción y análisis de datos.

- El chat guarda el resultado de cada turno con herramientas y señala qué falta verificar. Puedes corregir el encargo mientras avanza o dejar otro para después.
- El agente puede procesar lotes con Python aislado y las herramientas de lectura que hayas habilitado.
- Al pasar el cursor o enfocar un enlace del agente, la vista previa aparece en 120 ms y se amplía al cargar el contenido. Al retirar el cursor, se desvanece suavemente y vuelve a mostrarse si regresas.

### Changed

- La CI de Windows distribuye las pruebas de Electron y Python según su duración, reduce esperas en las pruebas de perfiles y de progreso y avisa cuando un comando supera su presupuesto mientras sigue en ejecución.

- Agent carga el lector de borradores de Gmail al revisarlos y ahorra memoria al abrir el chat.

- Canvas separa el contenido de cada tipo de capa del cálculo de estilos durante el desplazamiento y el arrastre.
- El flujo de PDF del agente prepara los datos de cada plantilla por separado y reutiliza las imágenes ya validadas en los informes v2.
- El historial del agente agrupa archivos y paneles por turno sin copiar la lista completa por cada elemento añadido.
- Canvas calcula las capas bajo el cursor en la página activa sin recorrer todo el documento por cada coincidencia.

- Antares activa Pi Durable 1.12.0 para las conversaciones y tareas existentes. Antes de migrarlas, guarda una copia local de la base de datos de Agent.
- En Memoria, «Consolidaciones» permite filtrar las decisiones pendientes y comparar el dato guardado con la propuesta. «Cambios» muestra las versiones en orden cronológico inverso y permite buscar por título o autor.

- «Pendiente de ti» muestra el total de avisos y reúne las acciones en una lista más compacta. El acceso a todas las tareas queda visible al desplazarte.

- En el panel derecho, el selector de Memoria destaca el modo activo, explica cada opción y se abre sin desplazarse. Pulsa el icono contiguo para buscar, filtrar y editar recuerdos. El panel se abre y se cierra con una transición breve, mantiene su altura mientras carga y respeta la preferencia de movimiento reducido.

- La barra lateral muestra los bots arriba y agrupa «Flujos» y «Pendiente de ti» en una sola fila al pie de la lista. «Entregables» y «Productividad» siguen disponibles con los comandos `/entregables` y `/productividad` del chat.

- En Contexto, el umbral de compactación se muestra una sola vez junto a su origen. Pulsa el lápiz para editarlo, Intro para guardar o Escape para cancelar.

- La vista Normal del chat oculta el historial de herramientas. En Detallado puedes revisar los pasos y su duración.

- En el chat, un solo botón alterna entre Enviar y Detener. Si escribes durante una respuesta, puedes enviar otra indicación o detener el turno desde «+» sin perder el borrador.

- El aviso genérico de verificación pendiente se consulta en «Pendiente de ti» y deja de repetirse en el chat. Las solicitudes de aprobación y los avisos con pasos concretos siguen visibles.

- En el menú «+» del chat, Modelo, Permisos, Razonamiento y Contexto se abren a la derecha cuando hay espacio. Puedes abrirlos con la flecha derecha y volver con Escape. El desglose y los ajustes de compactación se consultan desde Contexto.

### Fixed

- La evaluación de memoria vuelve a encontrar las habilidades cuando Windows usa una ruta abreviada para la carpeta temporal.

- Actualizamos `js-yaml`, `ws` y `tar` para corregir cuatro alertas de seguridad de gravedad alta en la aplicación y las herramientas de empaquetado.

- Canvas libera las vistas previas de las plantillas al cerrar el explorador con el buscador enfocado.

- «Acceso completo» ejecuta los scripts de solo lectura sin pedir aprobación. Si una acción necesita confirmación individual, Antares la bloquea, explica el motivo y continúa con el resto del encargo.

- El navegador del agente conserva su ancho al abrirlo desde el chat y mantiene visible la barra de direcciones.

- Canvas vuelve a indicar que estás viendo el documento al guardar y descarta errores de presencia de documentos cerrados.
- Radio limita la memoria que ocupan las búsquedas de emisoras y los perfiles de artistas durante sesiones largas.
- Radio recuerda las 32 emisoras usadas más recientemente que necesitan reproducirse sin el analizador de audio.
- Radio reutiliza el analizador de audio para reducir el consumo de memoria al cambiar de emisora o reanudar la reproducción.
- El agente permite consultar por partes las salidas muy grandes sin conservar todo el texto en la memoria de Electron.
- Las páginas, imágenes y PDF ya guardados siguen disponibles si falla el registro de su historial de versiones.
- Al restaurar una versión, Antares conserva los archivos ajenos y revierte los reemplazos si falla otro archivo o el guardado del catálogo.
- Las ediciones simultáneas de una página se guardan en el historial en el mismo orden que en el catálogo.
- Las vistas previas de escritura y revisión de habilidades muestran y cuentan las líneas que comienzan con dos signos más o menos.
- El empaquetado de Windows prepara y verifica el controlador de automatización, su licencia y el manifiesto antes de generar los instaladores.
- Canvas vuelve a mostrar a los colaboradores cuando el servicio de presencia añade una referencia de conexión.
- Abrir el origen de un entregable tiene prioridad sobre la precarga de mensajes. Se respeta el último destino elegido.
- El tema y la caché de ubicaciones conservan los archivos de formatos incompatibles. La caché descarta coordenadas fuera de rango.
- La radio ignora búsquedas canceladas y oculta el enlace del artista anterior mientras resuelve el perfil actual.
- Las llamadas del agente muestran el resultado confirmado antes que el progreso en vivo y conservan los estados de interrupción al revisar el historial.
- El agente distingue los documentos parciales, las entregas inciertas y los reintentos al comprobar el resultado de un turno.
- El editor de entregables avisa si falta el historial y comprueba los datos necesarios para restaurar o guardar una revisión.
- Las confirmaciones del agente agrupan el riesgo, los datos de la acción y las opciones disponibles según el tipo de solicitud.
- La respuesta a un encargo conserva el borrador durante la espera y lo limpia al enviarlo en ambas vistas.
- El chat ofrece guardar las preferencias explícitas de respuesta solo con confirmación y fuera de conversaciones privadas.
- Canvas comprueba que la versión del esquema coincide con la que puede leer antes de abrir o crear documentos.
- Canvas mantiene las etiquetas propias de fotos, logos y cuadrículas sin mostrar títulos sobre las formas.
- Canvas procesa una sola vez cada solicitud de apertura del agente y deja de escuchar al cerrar la vista.
- La preparación de PDF consolidados comprueba las filas y las imágenes por separado antes de aplicar la plantilla.
- La galería comprueba todas las habilidades y rutinas antes de importar. Si el guardado falla, indica qué habilidades se crearon para poder reintentar.
- Consultar los archivos de una conversación evita recorrer los despachos y reutiliza los metadatos de cada borrador dentro de la consulta.
- Al cambiar de conversación, una respuesta tardía de Memoria ya no oculta ni bloquea las propuestas del chat abierto.
- Si falla el historial al restaurar un borrador, se conserva la versión anterior para que puedas reintentar la restauración.
- Guardar o rechazar una preferencia conserva la decisión si falla la retirada de la propuesta. Reintentar no duplica el recuerdo.
- La revisión de habilidades distingue la apertura de detalles de la confirmación protegida y permite reintentar si esta falla.
- Al cerrar Antares mientras se reanuda una rutina, el índice de conversaciones se cierra después de los turnos pendientes y libera su archivo SQLite en Windows.
- En Windows, al editar una habilidad en una ruta larga, Antares puede guardar la revisión anterior aunque el nombre temporal completo supere el límite de la ruta.
- La confirmación para copiar un flujo aparece dentro de la galería y permite cancelar sin perder la revisión ni cambiar el portapapeles.
- El agente vuelve a cargar el catálogo de herramientas con las nuevas opciones de revisión de habilidades, preguntas y recuperación de errores. Se conserva la comprobación de permisos antes de ejecutar cada acción aprobada.
- Al rellenar plantillas de texto, el agente puede distinguir si el archivo termina con un salto de línea. La evaluación de Excel admite consultar las celdas de origen y la de PDF comprueba los importes aunque sus etiquetas estén en negrita.
- La vista previa de enlaces del agente respeta el tamaño de texto configurado en la aplicación.
- En «Acceso completo», el agente ejecuta comandos de PowerShell en primer y segundo plano sin pedir confirmación en cada paso. Se siguen aplicando las reglas explícitas de la conversación.
- En «Aprobar por mí» y «Acceso completo», el agente puede consultar el catálogo de herramientas, esperar tareas locales y leer el estado y la salida de comandos ya autorizados sin volver a pedir permiso. También puede contar archivos y recorrer carpetas grandes sin usar PowerShell.
- Al detener al agente, el chat ya no muestra el aviso de «Turno detenido por el usuario», incluso en conversaciones anteriores.
- Las confirmaciones del agente, PowerShell, Chrome, MCP y otras operaciones sensibles aparecen dentro de Antares, sin abrir ventanas de Windows. Las revisiones de envíos al agente se muestran en su propia sección.
- Al revisar una habilidad pendiente, puedes aprobarla con un solo clic en «Aprobar habilidad». El diálogo centrado mantiene los botones visibles mientras lees los cambios.
- La regla de preguntar antes de modificar archivos ya no interrumpe al agente al listar, buscar o leer dentro de las ubicaciones autorizadas. Si falta memoria, Antares reintenta una vez la consulta del proveedor o del estado de una aprobación.
- El agente ya no pide aprobación por defecto para buscar o leer skills locales. Se mantienen las reglas explícitas y la confirmación para crear una skill.

## [0.12.2] — 2026-12-29

### Added

- En Complementos → Habilidades puedes revisar, editar y aprobar o descartar procedimientos sugeridos a partir de resultados verificados. Las correcciones generan propuestas de actualización sin cambiar la versión activa.
- El agente puede incluir tarjetas interactivas en el mismo mensaje, debajo del texto, para explorar datos y ajustar cálculos sin conexión. Puedes ampliarlas desde el encabezado, recorrer los controles con Tab y volver al chat con Escape sin perder los ajustes. Los controles conservan el último valor incluso al moverlos rápidamente. Puedes restablecerlos, guardar una copia en Entregables y confirmar qué datos compartes.
- El agente agrupa mensajes consecutivos, incorpora aclaraciones sin perder el trabajo y se detiene ante una petición urgente. Puede continuar una respuesta cortada sin repetir herramientas. Antes de avisar al coordinador comprueba los archivos, las filas y columnas solicitadas e indica qué criterios requieren revisión manual.
- En Permisos puedes elegir por herramienta, módulo o conector si el agente debe permitir, revisar, preguntar o bloquear, y restablecer la regla heredada. El terminal, los mensajes, las acciones en apps y los demás casos protegidos requieren aprobación individual. El plan interno y el registro de resultados de una rutina respetan tus reglas explícitas.
- El agente resume en segundo plano a partir del 60 % de la ventana y conserva las condiciones y preguntas abiertas en un Libro de Estado. Los expedientes distinguen las opciones exploradas de las decisiones aprobadas.
- El agente puede recuperar mensajes anteriores al resumen del chat y leer los turnos vecinos. Los delegados reciben la petición y las condiciones del expediente y devuelven un resumen con evidencia y acceso al detalle.
- Al pulsar el nombre de un archivo HTML en el chat, Antares lo abre en el navegador integrado. Si la misma versión sigue abierta en esa conversación, recupera la pestaña con sus cambios.

### Changed

- Se separó la lógica de búsqueda, consolidación de memoria y controles del chat para simplificar su mantenimiento.
- La consolidación de memoria calcula el espacio que ocupan los procedimientos a partir de la misma lista de procedimientos activos del perfil que recibe el agente.
- El agente resume el chat al 60 % de la ventana de trabajo y conserva el 7 % más reciente. OpenAI, Azure OpenAI y OpenRouter reciben una clave de caché estable por sesión cuando la caché está activa.
- La barra de Bots alinea cada historial con el nombre del bot y muestra los mensajes sin marcas de negrita ni direcciones de enlaces. El contador de hilos sin leer aparece junto al avatar y los tres puntos ocupan el lugar de la hora al pasar el cursor o usar el teclado.
- El indicador del chat se actualiza con lo que el agente descubre durante el encargo. Conserva el objetivo al pasar de buscar archivos a leerlos y da prioridad a las esperas que requieren tu atención.
- Los selectores de Modelo, Permisos y Razonamiento se abren sin desplazar el menú «+» ni cubrir el campo de mensaje. Si falta espacio debajo de la fila, aprovechan el espacio lateral disponible. La sección compacta de Contexto muestra los tokens, la caché, el último turno, los costes y las compactaciones.
- El menú de permisos del chat muestra una línea por opción. Las explicaciones se consultan al pasar el cursor o con un lector de pantalla.
- El selector de modelo pasa al menú «+» para dejar más espacio al mensaje. Comparte el ancho y el estilo del selector de permisos. El menú «+» se muestra sin borde ni sombra exterior.
- El agente lee adjuntos en paralelo con referencias breves del mensaje actual y comprueba los permisos sobre la ruta completa. Los listados simples omiten tamaños y fechas en la consulta al modelo. Puede iniciar el plan de un informe mientras lee un archivo conocido y abrir el único documento del formato pedido en la raíz sin listar antes la carpeta. Los subagentes pueden listar carpetas y leer textos en paralelo. Las operaciones que requieren aprobación siguen en serie.

### Fixed

- En Informes Técnicos, las listas largas permiten desplazarse sin recortar el número, el C.S., el código de infraestructura ni el estado de cada informe.
- El agente distingue el consumo de una respuesta continuada del espacio que ocupa en el chat. Al aprobar una habilidad, un error de escritura conserva la versión anterior y permite reintentar la revisión.
- El agente descarta controles de otras ventanas o de lecturas caducadas y evita marcar como correctas las acciones rechazadas o sin efecto comprobado. Al observar el escritorio, solo indica coordenadas si las recibió.
- La verificación de Windows ejecuta las pruebas de compatibilidad con los SDK de OpenAI y Anthropic, el mapa de Lima y los eventos de accesibilidad. También comprueba que WeasyPrint puede usar HarfBuzz Subset al generar PDF.
- Al ampliar una página y volver al chat se conserva el punto de lectura. Los paneles se abren sin zoom y el navegador integrado espera a que el HTML esté listo antes de mostrar la pestaña.
- El borde del campo de mensaje se mantiene estable al abrir y cerrar los selectores de Modelo, Permisos y Razonamiento.
- Los resúmenes de cuatro tarjetas se muestran en una fila en las páginas y paneles del chat. Al reducir el ancho, se distribuyen en dos filas de dos o en una columna.
- Las páginas del chat tienen un solo botón para ampliar la vista. Si el contenido se recorta, aparece «Ver todo» al pie. Si cabe completo, se mantiene el icono superior.
- En paneles estrechos, el texto de ayuda del chat se mantiene en una línea y el campo vacío ya no muestra una barra de desplazamiento.
- En el Generador de Reportes y en Canvas, «Imprimir» permite revisar el PDF y elegir impresora, páginas, copias, orientación y márgenes. El diálogo ofrece los tamaños de papel, colores, caras, bordes de giro y calidades de impresión que admite el controlador de Windows para la configuración elegida. La vista previa adapta el documento a la hoja y muestra cuántas hojas se usarán. El PDF se procesa por franjas a la resolución elegida, incluso por encima de 300 ppp.

## [0.12.1] — 2026-12-29

### Added

- Las respuestas de los paneles y la opción de omitirlos quedan listas para reintentar si se interrumpe el envío. Cada decisión se entrega una sola vez al chat que creó el panel.
- Los agentes recuperan el estado de un envío por su identificador. Si se pierde la confirmación o se reinicia Antares, los mensajes ya admitidos se reconcilian sin volver a enviarlos.

### Changed

- Antares incorpora compatibilidad con las bases de conversaciones y tareas de Pi Durable 1.12.0. Esta versión sigue guardando en el formato anterior las bases que todavía lo usan.

- Las pruebas de deshacer comprueban que se respeten los cambios externos tras reiniciar. Se consolidaron casos repetidos de sincronización de Canvas, actividad del agente, caché de la API, validación IPC y conversión de imágenes.
- Se consolidaron pruebas repetidas de Canvas, navegación, autenticación, perfiles del agente, telemetría IPC y registro de turnos. Las pruebas de exportación verifican la posición de las imágenes en PDF CMYK y la presencia del logo en cada panel de Word.
- Las pruebas de fichas e informes comprueban byte a byte que se conservan el JSON dañado y su copia de seguridad.
- Las pruebas de MCP distinguen el exceso de tamaño, la cola de mensajes llena y el tiempo de espera. Las de Canvas comprueban los bloqueos de escritura y borrado por separado, y las de volanteo verifican que el PDF incluya la imagen de la vista previa.
- Se consolidaron pruebas duplicadas de conversión, color, PDF, telemetría, Canvas, AutoImg, ubicaciones, almacenamiento, informes y navegación. Las exportaciones de volanteo verifican los cuadrantes tanto en DOCX como en el HTML enviado al conversor PDF. Las pruebas de Canvas comprueban los tiempos de guardado del historial y del documento en una misma edición. La verificación de publicaciones comprueba por separado la preparación de los trabajos de validación y compilación.
- Se consolidaron pruebas de configuración, escritura de archivos, hojas de cálculo, catálogos y memoria del agente. Las pruebas de manifiestos ahora comprueban el rechazo de versiones incompletas y módulos desconocidos con archivos que contienen esos errores. Las pruebas de Formatos verifican con un PDF válido que los nombres con rutas relativas se guardan dentro del directorio de subidas.
- Se consolidaron pruebas del historial, la cola de trabajos, la impresión, los avisos de corte y las fichas técnicas. Las pruebas de exportación CMYK verifican la orientación del texto, el centrado y el recorte de imágenes en el PDF generado. Las pruebas de Python detectan páginas de historial solapadas y comprueban el límite de mensajes IPC en bytes UTF-8. También verifican las consultas por lotes con un límite de 999 parámetros en SQLite y los módulos y catálogos que PyInstaller incluye en el backend.
- Formatos y Sellador comparten el cálculo de coordenadas y porcentajes sobre las páginas PDF. Se retiraron utilidades sin uso y se consolidaron pruebas de arranque, reportes, renombrado, autenticación, agente y Canvas. Las dos vías de escritura de AutoIMG comparten el manejo del resultado y los informes V2 usan el mismo flujo de guardado de PDF.
- Las vistas, los editores y los procesos de exportación reutilizan los tipos de sus modelos para mantener sincronizados los campos de entrada y salida.
- La selección de pruebas de CI descarga solo el clasificador en los PR y omite esa descarga al ejecutar todas las pruebas fuera de un PR.
- Las solicitudes para escribir o editar archivos se pueden aprobar con un clic en el chat desde una tarjeta que Electron vincula a la acción pendiente.
- La confirmación para escribir o editar archivos se alinea con la columna del chat y toma su ancho.

- Cada grupo de pruebas de la interfaz en GitHub Actions usa dos hilos. Las pruebas estáticas y las ejecuciones locales conservan un solo hilo.
- Desde Permisos puedes permitir la escritura y edición en ubicaciones autorizadas para un chat o volver a pedir aprobación. La tarjeta distingue entre permitir una vez y guardar la regla.
- El menú **+** del compositor se abre al instante y agrupa los adjuntos, la carpeta, los permisos, el razonamiento y el uso de contexto. Las citas, la skill activa y los adjuntos se muestran junto al borrador.
- El selector de razonamiento se despliega dentro de las opciones del mensaje. Muestra el modelo completo, los extremos de la escala y un botón para restablecer el nivel.

- CI distribuye las pruebas de Electron y del backend entre varios equipos Windows y conserva un informe por grupo del backend.
- Las galerías del chat se alinean con el texto del bot y muestran las miniaturas completas, respetando su proporción.
- El visor de imágenes tiene flechas laterales y miniaturas para recorrer las fotos que aparecen juntas en el chat.

- El selector de plantillas de agentes tiene el mismo ancho que Configuración, agrupa las plantillas por categoría y mantiene la vista previa a mano mientras recorres el catálogo.
- El campo para escribir a los bots reserva más ancho para el texto, ajusta sus márgenes y muestra el nombre corto del modelo junto al botón de enviar.
- El selector junto a Enviar muestra más del nombre del modelo en escritorio. Su menú se alinea con el botón y permite leer los nombres completos y borrar la búsqueda.

- Los permisos de PowerShell aparecen en un aviso compacto. Al pulsar «Revisar» se abre el comando con sus advertencias y opciones de aprobación.
- El chat compacto actualiza un solo resumen de lecturas y cambios mientras el bot trabaja. Si la compactación de emergencia puede haber perdido contexto, aparece un aviso desplegable.
- Los agentes responden de forma más breve por defecto, respetan el detalle pedido y citan recuerdos cuando sustentan la respuesta o cuando se les pide el origen.
- Los chats de bots distinguen mejor tus mensajes de las respuestas y muestran el botón de copiar cuando el bot termina de responder.
- En encargos de varias etapas, los agentes anuncian el primer paso y comunican los hitos. Si el modelo sigue trabajando sin enviar un avance, la vista Normal resume las acciones completadas.
- Los mensajes consecutivos se muestran más juntos. El chat indica la hora al empezar un día o al retomar la conversación después de 30 minutos.
- El historial de bots da más espacio entre intercambios y adapta los márgenes al ancho del panel.
- Tus mensajes y las respuestas de los bots se pueden copiar desde el menú de tres puntos o con clic derecho. El chat confirma la copia.
- La flecha junto al mensaje permite responder con una cita que puedes quitar antes de enviarla.
- Los cuadros de diálogo y el aviso de error de la interfaz se muestran sin sombra exterior.
- Las consultas simultáneas al catálogo de herramientas del agente comparten una comprobación de revisión con el backend.
- El registro local de los agentes distingue cuándo el backend confirma la recepción de una herramienta y cuándo entrega el resultado. Las dos mediciones se relacionan sin guardar el comando ni su salida.
- Los comandos de PowerShell devuelven el resultado en cuanto sale el proceso, sin esperar al intervalo de comprobación de plazos.

- Las comprobaciones previas al empaquetado de Windows se ejecutan en paralelo sobre la misma revisión de la versión.

### Fixed

- «Quitar la carpeta de trabajo» revoca el acceso de esa conversación y devuelve al agente a sus borradores.
- Las respuestas del agente se alinean al inicio de la conversación. Los mensajes y adjuntos del usuario comparten el borde opuesto. Las acciones quedan junto a cada burbuja o debajo en paneles estrechos.
- El campo para escribir comparte los bordes de la conversación y tiene esquinas más redondeadas.
- Si un enlace del chat necesita una copia local, puedes elegirla desde la vista previa y volver a abrirla desde el mismo enlace mientras siga vigente la selección.
- El menú «Copiar» de los mensajes se coloca encima del campo de escritura cuando le falta espacio y muestra un foco más discreto.
- El chat compacto muestra el estado del turno y el recuento de herramientas en el mismo indicador de progreso.
- Las solicitudes simples de leer archivos o listar carpetas usan las herramientas de archivos autorizados, sin pedir permiso de PowerShell.
- Los comandos en segundo plano muestran su salida final aunque terminen antes de la primera actualización. Al expandirlos se distinguen la salida estándar, los errores y el código de salida.
- Consultar la salida de un comando en segundo plano mientras se guarda deja de producir errores de acceso en Windows.
- En desarrollo, editar un hook del agente ya no deja la vista del chat en la pantalla de error durante la recarga en caliente.
- Puedes enviar otra indicación al agente mientras el historial se actualiza después de una confirmación.
- Una indicación enviada mientras el agente redacta interrumpe el borrador anterior y se aplica junto con el contexto del encargo.
- Cuando el agente reduce el historial para ajustarse a la ventana del modelo, conserva el encargo en curso con sus adjuntos e indicaciones de seguimiento.
- El progreso de comandos y subagentes se conserva al cambiar de conversación. Cuando pides cancelar un comando, el chat muestra la cancelación en curso hasta que llega su resultado.
- La cola del agente espera a que respondas una pregunta o un panel antes de enviar el siguiente encargo. El chat conserva el texto en vivo que llega mientras carga el historial y vuelve a sincronizarse si faltan actualizaciones.
- El plan del agente queda interno. La vista Detallado mantiene contraídos los comandos y su salida hasta que los abras.
- Las confirmaciones se muestran por encima de los diálogos, incluida la de eliminar un modelo personalizado desde Configuración. Escape cierra primero la confirmación.
- El fondo de los diálogos cubre también el navegador integrado del agente.
- La verificación de releases ejecuta toda la suite de CI en Windows, con el historial de Git y las dependencias de PDF.
- El workflow de releases vuelve a empaquetar el instalador y la versión portátil de Windows sin credenciales de firma. Publica las sumas SHA-256 y los archivos del actualizador.

### Security

- Las vistas previas y los PDF filtran los recursos de HTML y CSS y conservan las referencias SVG locales.
- El agente bloquea las direcciones IPv4 de pruebas y documentación tanto en URLs como en respuestas DNS.
- Si el puerto local 17767 está ocupado, se puede elegir otro con `ANTARES_WEBHOOK_PORT` en Antares y en el cliente de webhooks.

## [0.12.0] — 2026-12-26

### Added

- Informes OT vincula las fotos de una sola carpeta con la columna ID del cuadro de detalle. Reconoce nombres como `001_1.jpg` y `001_2.jpg`, avisa si falta el ID o está repetido y usa SGIO en cuadros sin ID. Las fotos conservan su resolución en Excel, en el PDF y al ampliar la vista previa.
- Informes OT vuelve a dibujar la zona visible desde el PDF de Excel al ampliar la vista previa, también durante la exportación. Los informes conservan los estilos de texto, las viñetas y el pie de página de la plantilla. Los campos vacíos que BUSCARV devuelve como cero siguen señalados en la revisión.
- En Informes OT, usa la rueda para hacer zoom a pantalla completa y arrastra el documento para recorrerlo. En la vista normal, usa Ctrl + rueda. Pulsa el porcentaje para volver a encajar la hoja.
- Informes OT permite ampliar el documento a pantalla completa, pasar de un informe a otro con ← y → y volver con Esc sin perder la página.
- Informes OT – Máquina de balde cruza el cuadro con las fotos por SGIO, permite revisar cada OT y genera informes individuales o consolidados en XLSX y PDF con verificación por celda. El PDF y la vista previa requieren Excel para Windows.
- Informes OT muestra la primera orden al cargar el cuadro de detalle. La vista empieza en la página 1 y permite recorrer las tres hojas con la rueda del ratón o los botones superiores. Puedes buscar por OT, SGIO, NIS o dirección, marcar las filas visibles y deshacer el último movimiento de fotos.
- En Informes OT puedes exportar directamente desde el panel lateral. La vista previa en vivo muestra las tres páginas en formato A4. Sigue cada informe cuando Excel lo termina o avanza uno a uno sin detener el lote.

- Ubicaciones revisa la primera hoja del Excel e indica las incidencias por fila. Permite abrir los PDF del lote completo, explica los fallos de vista previa y reintenta solo las filas pendientes en modo individual.
- Historial busca por archivo, módulo y fecha en todas las páginas, e indica si no se completó la búsqueda.
- Desde Tareas de los Bots puedes enviar una tarea a revisión en Espacios con su estado y los siguientes pasos. El acceso a la corrida original se conserva solo en el escritorio de la cuenta que la envió. Si el vínculo guardado es ilegible, Espacios avisa y lo conserva.

- El lint detecta nuevas capturas vacías, rechazos ignorados y respuestas simuladas. `bun run lint:errors --all` enumera los candidatos por archivo y línea.

- El lint de `agent-eval` valida cada campo de tarea y prueba respuestas por dominio. El evaluador reconoce tablas de mapeo NIS y hallazgos en campos separados, y detecta cifras contradictorias y conclusiones negadas. En las rutinas acepta «la estación afectada es la Norte, fuera de servicio» y detecta recuentos invertidos.
- El lint detecta comentarios innecesarios y admite las restricciones externas identificadas con `@external(origen)`, las licencias y las directivas de herramientas.
- Cada Bot cuenta los hilos con nuevas respuestas y los muestra en «Solo no leídos». Puedes leerlos por separado o marcar el grupo de hilos como leído desde el menú del Bot.
- En Memoria puedes usar las secciones de Bots como equipos locales para dar o revocar acceso a hechos y preferencias. Los permisos se guardan solo para los Bots seleccionados.
- En Memoria del agente puedes buscar por texto, Bot, alias, fecha o tareas pendientes y combinar la búsqueda con el tipo de recuerdo.
- En Opciones de Bots, «Solo no leídos» muestra los Bots y chats marcados, conserva el Bot activo y permite volver a la lista completa.
- Los modelos personalizados pueden usar la API OpenAI Responses (`/v1/responses`), tanto en el chat como en los subagentes y el diseño. El formulario muestra el endpoint completo y elige el formato junto al proveedor. El selector de modelos muestra solo los modelos configurados, uno por línea.
- Las rutinas por evento admiten muestras de solo lectura. Los procedimientos verificados pueden exportarse como plantillas inactivas, sin datos de ensayo ni permisos; el Bot importado requiere su propia prueba.
- Los agentes pueden revisar componentes específicos de un tablero o prototipo sin regenerar los demás ni sobrescribir el original.
- Canvas: el lienzo es infinito. Dibujar, seleccionar con recuadro, lazo, curvar y cortar funcionan también fuera de la hoja.
- Servidores MCP: un diálogo propio permite añadirlos pegando su configuración. En el chat, escribir `@conector` lo muestra como chip con su icono.
- Las menciones a Bots y conectores se ven como píldoras con avatar y nombre, también en el mensaje enviado, en lugar del identificador `@bot:…`.
- Un Bot puede dirigirse a otro por su nombre al consultar, escribir, leer o detener una delegación, y retomar la última conversación con ese Bot conservando su historial. Mientras colaboran, el chat muestra «Consultando a {Bot}» en vez de «Consultando con otro agente».
- Un Bot puede marcarse como «Bot principal»: aparece primero en la barra lateral y reparte el trabajo entre tus otros Bots. Solo puede haber uno.
- En la ficha de cada Bot puedes permitir que otros Bots lean su conversación más reciente. Está desactivado por defecto y nunca incluye conversaciones que pasaron por incógnito.
- Una rutina puede encadenarse a un resultado nuevo o esperar a que verifiques una corrida concreta. El historial indica qué corridas quedan por verificar.
- La plantilla «Revisor de informes de campo» vigila los PDF de una carpeta autorizada después de que confirmes un ensayo. Registra los datos obligatorios faltantes con su página y conserva el original.
- Las decisiones de «Te necesita» aparecen en el chat que las pidió. Una campana en Bots indica cuántas quedan pendientes y te lleva al chat. La tarjeta muestra la evidencia que motivó la decisión y permite abrir la pregunta o la página del PDF cuando están disponibles.
- Al activar una rutina de carpeta, Antares registra los archivos existentes. Al volver a abrir la app, revisa las versiones nuevas que llegaron mientras estaba cerrada y espera a que termine la copia antes de procesarlas.
- El panel de Memoria muestra el mensaje de origen, el Bot y la última versión seleccionada para el modelo. Los recuerdos antiguos sin una cita verificable se identifican como tales.
- Los expedientes conservan las condiciones, decisiones y pendientes al compactar, reiniciar y reanudar desde otro chat del mismo Bot. Si una corrección cambia el expediente, el Bot vuelve a verificar el trabajo delegado antes de cerrarlo.
- Las tarjetas de archivos que crea el agente permiten descargarlos con «Guardar como» o reenviarlos como adjunto al cuadro de mensaje.
- Notion, Linear, Jira, Todoist, Figma, GitLab, ClickUp, Airtable, Dropbox, Asana, HubSpot y Discord dan herramientas al agente desde su servidor MCP oficial. Al conectarlas, Antares descubre su autorización OAuth y se registra solo cuando el servicio lo permite; Asana, HubSpot y Discord piden el Client ID de tu app. Si ya tenías alguna conectada, vuelve a conectarla para activar sus herramientas.
- Cada herramienta de un complemento o servidor MCP puede marcarse como Permitir, Preguntar o Bloquear, e indica si solo lee o también escribe.
- Si una tarea necesita una app sin conectar, el agente muestra en el chat una tarjeta para conectarla y, una vez conectada, un botón para continuar.
- Habilidades: cada una tiene un monograma de color y al pulsarla se abre su descripción completa, su origen y la ubicación de su SKILL.md. En ventanas estrechas, unas pestañas dan acceso a Complementos y Habilidades.
- Cada Bot sabe por escrito cuándo actuar y cuándo preguntarte.
- Los Bots pueden darte un resumen matutino y avisarte solo cuando algo importa.
- Al detener el cursor sobre un Bot en la barra lateral aparece una tarjeta con su avatar, descripción y la última respuesta con su antigüedad.
- La página de Habilidades ocupa todo el ancho con una rejilla de tarjetas. Filtra por Todas, Pendientes o Activas, agrupa primero las pendientes de revisión y muestra el origen de cada habilidad.
- El panel de cada Bot tiene una pestaña «Conectores» con los complementos y servidores MCP conectados. Un interruptor por conector permite o bloquea sus herramientas para ese Bot, y los que piden volver a autorizar muestran «Reconectar».
- Mapa de qué hace cada modo de permisos.
- El agente puede listar los canales públicos de Slack y publicar un mensaje. Publicar pide aprobación manual. Acceso completo, la regla del canal y una regla con alcance no la conceden solos.
- Puedes pedir un agente nuevo en el chat de Agentes. Revisa y ajusta la propuesta antes de guardar y abre el agente desde la misma tarjeta.
- Los informes PDF del chat se pueden abrir en una pestaña del navegador integrado con zoom y navegación por páginas. El servidor de vista previa admite lecturas parciales de archivos locales.
- Cada Bot puede guardar hasta tres modelos de respaldo en orden y elegir un modelo para capturar recuerdos, consolidar el diario y compactar conversaciones. Si el proveedor sigue devolviendo un 429 o un 5xx antes de ejecutar efectos, el turno puede continuar con un respaldo y registra qué modelo usó. Complementos admite conectar xAI (Grok).
- Un Bot puede activarse cuando llega una fila nueva a una hoja
- Cada Bot tiene su propia sesión de navegador. Las conversaciones sin perfil, incluido el chat de Antares, conservan el acceso a la sesión histórica. Al borrar un Bot se elimina su almacenamiento del navegador integrado y de los motores externos dedicados.
- Antares mantiene el equipo despierto mientras los Bots trabajan en delegaciones o encargos en cola, o si tienen un encargo programado en menos de 15 minutos. Puedes desactivarlo en «Opciones de Bots».
- El menú de memoria de cada Bot incorpora Reglas, Trabajos en curso y Entidades. Las reglas se aplican tras confirmarlas, los trabajos activos muestran su siguiente paso y las entidades se pueden buscar por alias.
- Las rutinas de Agent se protegen contra fallos en racha: tras 3 fallos consecutivos (proveedor caído o entregas inciertas) la rutina se detiene y aparece en «Encargos por atender» con el motivo y la opción de reanudarla a mano, en lugar de reintentar para siempre sin avisar. Las entregas interrumpidas al cerrar Antares se reanudan solas al abrir la app en lugar de quedar perdidas como inciertas, y los encargos inciertos aparecen en la bandeja de atención con «Volver a ejecutar». Los encargos de vigilancia pueden cerrarse con `noop` cuando no hay novedad que merezca atención: la corrida queda registrada como «Sin novedad», no exige verificación y no sobrescribe la última salida significativa.
- Las rutinas pueden programarse a una hora local, ciertos días o con cron. `task_schedule` admite campos opcionales `at_local_time`, `days_of_week`, `cron`, `timezone` y `window_minutes`.
- Al crear un agente puedes elegir y editar una de 13 plantillas. Hay plantillas para revisión de informes, minutas, órdenes de trabajo, expedientes, conciliación de registros, visitas de campo, avisos de servicio y comparación de cotizaciones.
- Si Google, Microsoft o GitHub necesita autorización durante un turno, el chat del agente muestra el motivo y abre la ficha correspondiente en Complementos. La ficha permite volver a autorizar una cuenta conectada y solo sustituye su autorización cuando el intento vigente termina bien.
- Los Bots pueden guardar borradores en Gmail y Outlook. El envío requiere revisar y aprobar la versión exacta del correo. Las rutinas guardan el borrador y avisan en el chat.
- El panel Bots del Agente muestra un avatar, la última respuesta y el tiempo transcurrido, y permite buscar y desplegar el historial del Bot. El menú contextual ofrece renombrar y configurar el Bot, y reúne las acciones de la barra lateral en Organizar. En salas abiertas por mención, los agentes delegados pueden pasar la palabra a otro miembro con `@Nombre`.
- El panel «Uso y costo» de Bots muestra los tokens y el costo estimado en USD de los últimos 30 días por día, Bot y rutina. Puedes exportar los datos a CSV y configurar un límite diario en USD por Bot. El uso sin tarifa aparece por separado y el de incógnito solo cuenta para el límite.
- El onboarding de un agente persiste `IDENTITY.md` y `USER.md` validados una sola vez por perfil, comparte solo la identidad con delegaciones y excluye `USER.md` al exportar plantillas; antes de compactar, un turno interno silencioso puede volcar hasta cinco entradas journal acotadas en la memoria del día, sin exponer terminal, navegador, red ni MCP, y la compactación continúa si el volcado falla.
- La memoria de Agent aprovecha la «Memoria candidata» de cada compactación: guarda sus hechos y preferencias como recuerdos inferidos que caducan a los 30 días salvo que los confirmes al corregirlos, sin duplicar recuerdos existentes ni guardar secretos o instrucciones. Cada agente puede activar en su editor «Consolidar el diario cada noche»: a partir de las 3:00 resume su diario de los últimos 7 días en hechos y preferencias que se repiten en al menos dos días o que afirmaste, suspende los recuerdos que el diario deja obsoletos y archiva las entradas procesadas, dentro de su presupuesto diario de tokens.
- La memoria y `sessions_search` de Agent buscan con FTS5 (`unicode61 remove_diacritics 2` y prefijos): toleran acentos, plurales y prefijos, ordenan por BM25 con frase, tipo y recencia, y devuelven fragmentos resaltados. El índice de memoria (`memory_index.sqlite`) se reconstruye desde `memory.json` y se sincroniza al guardar; los embeddings son opcionales (`ANTARES_MEMORY_EMBEDDINGS`) y se fusionan por RRF. Sin FTS5 se conserva la búsqueda por palabras.
- Los perfiles de agente separan identidad y usuario: `SOUL.md` (personalidad y tono) y `USER.md` (preferencias estables) opcionales junto a `AGENTS.md`, ensamblados en orden estable antes del snapshot de memoria; la plantilla `antares-agent-template/v1` los incluye y `agent_template_export` admite `include_user: false` para compartirla sin datos del usuario.
- El navegador integrado de Agent navega por defecto en una partición efímera en memoria por tarea: al terminar, con error o al cerrar, cierra la vista y borra cookies, almacenamiento y caché, con un máximo de 3 sesiones efímeras simultáneas. `web_open` admite `mode` (`ephemeral`/`persistent`) y cada perfil fija su política con `browser_mode` (`auto`, `ephemeral` o `persistent`); la política del navegador, los dominios bloqueados y «Mi sesión de Chrome» no cambian.
- Los servidores MCP con más de 40 herramientas (o todos, si el catálogo supera 128) se sirven por proxy: `mcp_search` busca en el catálogo cacheado con esquemas resumidos y `mcp_call` valida los argumentos contra el `inputSchema` real y pasa por las mismas reglas, permisos y aprobaciones que una llamada directa; sus resultados llegan como `<tool_output origin="mcp:<servidor>">`. `tools_load` acepta `names` para cargar herramientas concretas. Los umbrales se configuran con `ANTARES_MCP_PROXY_PER_SERVER` y `ANTARES_MCP_PROXY_TOTAL`, y el recorte a 128 herramientas prioriza nativas y MCP cargadas recientemente y deja un aviso `agent_tools_capped` en el log.
- Los artefactos de Agent conservan historial versionado content-addressed con provenance y restauración byte-exacta: cada escritura registra revisión con su hash, las páginas actualizadas en sitio encadenan revisiones y `artifact_action` admite `versions` y `restore` sin abandonar la conversación.
- El grafo de ejecución multiagente se puede inspeccionar con `agent_run_graph`: bosque de sesiones y delegaciones ensamblado desde el estado durable, con lineage padre-hijo y estados operables.
- Los agentes comparten expedientes y pueden enviar correo con `agent_mail`. Una pregunta cierra el turno y la respuesta llega después. La cesión exige la versión vigente y la realiza el dueño. El correo pendiente se recupera al reiniciar. El delegado puede registrar su cierre con `agent_report`. Las herramientas de coordinación y las de gestión de memoria se cargan bajo demanda. Los expedientes y propuestas pendientes aparecen en «Te necesita».
- «Tareas de los Bots» reúne conversaciones, delegaciones y encargos con estados comunes. Permite cancelar o volver a ejecutar los encargos que lo admitan y crear una tarea en Espacios con sesión iniciada.
- Los encargos de Agent se encadenan por eventos: `task_completed` dispara encargos en cascada con dedupe y bandeja durable que sobrevive reinicios, y `file_changed` vigila carpetas autorizadas con patrones glob y dedupe de ráfagas.
- Las rutinas de Agent pueden activarse al recibir un correo filtrado de Gmail u Outlook, al detectar un archivo nuevo en una carpeta de Google Drive o OneDrive, o al recibir un POST autenticado del cliente local de Antares.
- La memoria de Agent se gobierna con ciclo de vida completo: expiración en días, supersede con lineage, nivel de confianza y seguimiento de último uso; los recuerdos caducados o reemplazados dejan de inyectarse en contexto y búsqueda.
- Las skills de Agent llevan manifiesto versionado: versión semver estricta, herramientas y módulos requeridos validados contra el catálogo real, y autor; el catálogo expone los requisitos antes de cargar la skill.
- Las aprobaciones de escritura de archivos muestran el diff real contra el contenido verificado en disco —líneas añadidas y eliminadas con resaltado intralínea— en lugar de presentar todo como nuevo.
- Los perfiles de agente se exportan e importan como plantillas portables (`agent_template_export`/`agent_template_import`): configuración completa sin identidad local ni credenciales, con validación estricta de formato, campos y tamaño.
- El supervisor de conectores MCP aplica backoff exponencial acotado (5s a 5min) tras fallos repetidos y normaliza el vocabulario de salud (healthy, degraded, disconnected, needs_auth) en lugar de martillear servidores caídos en cada refresco.
- El chat de Agent dibuja bloques ```mermaid (flujos, secuencias, gantt, pie y más) con `pele`, cargado en partes por tipo de diagrama y sanitizado con DOMPurify, con los colores y la paleta de Antares; si un diagrama no es válido muestra el error y su código. Los gráficos del chat se amplían en un diálogo, se dibujan al ancho real (texto legible en paneles estrechos), las líneas ajustan el eje a su rango y etiquetan su último valor, las donas con más de 8 categorías agrupan el resto en «Otros» y los bloques `svg`/`html` ajustan su altura al contenido sin barra de scroll.
- La tarjeta de aprobación de un comando de Agent muestra su riesgo y el motivo («Riesgo bajo · Lectura pura en todas las partes: git status, git diff»). Las cadenas con `&&`, `||`, `;`, `|` o varias líneas se clasifican parte por parte; las redirecciones, los bloques `{ }` en cadenas y `find -exec`/`-delete` se escalan.- El navegador de Agent puede usar Mozilla Firefox con un perfil propio, por WebDriver BiDi: las mismas herramientas `web_*`, con toda la red interceptada por la política del navegador integrado, las descargas cortadas o confirmadas por una persona y los permisos denegados en el perfil.
- Antes de pedir una aprobación humana, Agent ejecuta una revisión breve de seguridad con un modelo económico del mismo proveedor: puede bloquear una acción claramente peligrosa con explicación o anotar el riesgo en la tarjeta, sin poder aprobarla ni debilitar las reglas existentes; si la revisión falla o expira, la aprobación sigue igual.
- El navegador de Agent puede usar Google Chrome, Microsoft Edge, Brave u Opera instalados, elegidos en el menú del panel. Antares los abre con un perfil propio y los controla por una tubería privada; cada petición pasa por la misma política de red que el navegador integrado, se deniegan descargas y permisos, y las ventanas emergentes se abren en la pestaña del agente. Con «Mi sesión de Chrome» (Chrome 144 o posterior, con la depuración remota activada en `chrome://inspect/#remote-debugging`) el agente usa su propia pestaña en el Chrome abierto, tras confirmar en Antares y en Chrome: no ve las demás pestañas, no cambia la configuración de Chrome, corta las descargas de su pestaña y pide aprobación antes de abrir un dominio que no esté en «Permitir siempre».
- El navegador de Agent busca elementos con `web_find`, sin aprobación: por texto, etiqueta, placeholder o rol (ARIA o implícito), en toda la página, marcos y shadow DOM, y devuelve refs utilizables aunque `web_read` no las liste. Arrastra con `web_drag`, con aprobación, en pasos con el botón apretado y sin soltar si algo tapa el origen o el destino no se ve; `web_click` admite `double` para el doble clic.
- Agent diseña en un lienzo con `design_canvas_write` y `design_canvas_read`: artboards de HTML/CSS aislados (pósteres, pantallas, páginas, piezas para redes) dispuestos en un lienzo con zoom y desplazamiento, con ajustes declarados (color, texto, número) que el usuario prueba en vivo, títulos de sección, post-its y enlaces de prototipo (`data-goto`) entre artboards. El lienzo permite ir a un artboard, enfocarlo con doble clic y abrir sus ajustes. Las revisiones solo envían lo que cambia (mover o renombrar no requiere el HTML), verifican la revisión anterior y reutilizan la página aislada de `page_create`, sin red ni bridge.
- Agent muestra el progreso en vivo de subagentes y jobs de PowerShell, con inicio, pasos, fin o error y un botón para cancelar cada uno desde la conversación.
- Agent ejecuta `script_run`: JavaScript en un sandbox sin red ni archivos, con `print`, `tools.list` y `tools.call` limitado a las lecturas habilitadas. Las llamadas independientes corren en paralelo, la salida visible se acota y el volcado (hasta el límite del archivo) queda en un archivo de la conversación.
- Agent guarda skills reutilizables con `skill_create`, con aprobación y sin sobrescribir las existentes; tras un encargo repetible terminado con comprobante, propone guardar sus instrucciones como skill.
- Agent registra telemetría local del prefijo cacheable (system, tools, historial) y del porcentaje de caché leído, con hashes y conteos; los eventos usan el log estructurado de observabilidad y no incluyen contenido del usuario.
- Agent crea páginas interactivas con HTML, JavaScript y datos completos de Excel/CSV autorizados, las conserva por conversación y permite abrirlas desde una tarjeta. Las actualizaciones verifican la revisión anterior; la ejecución queda aislada, sin red ni acceso a Node o al bridge de la aplicación.
- Agent muestra paneles interactivos dentro del chat con la herramienta `panel_show`: preguntas con botones, formularios y tablas filtrables. Las páginas de `page_create` se ejecutan inline en un iframe aislado, sin red ni bridge, con altura automática; las páginas largas y las tablas se recortan en el chat sin scroll anidado y se abren en un visor a pantalla completa dentro de Antares (Esc para cerrar). Responder un panel lo envía al agente como mensaje con `[panel:<id>]` y lo deja respondido; los paneles se conservan con la conversación.
- Las respuestas de Agent dibujan separadores `---`, ~~tachado~~, listas de tareas `- [ ]`/`- [x]`, listas numeradas que empiezan en otro número y citas de varias líneas. Los gráficos de barras con etiquetas largas pasan a barras horizontales con el nombre completo. Las tablas de la respuesta se copian para Excel o Word con su estructura, y los gráficos se copian como imagen PNG. El chat ya no vuelve a parsear el markdown de toda la conversación en cada refresco: los mensajes terminados se memorizan con una caché LRU.
- Los paneles de Agent ordenan las columnas de una tabla (números, texto en orden español y vacíos al final), copian las filas filtradas para pegarlas en Excel, eligen una opción con las teclas 1–9 y conservan el borrador de un formulario si el panel se vuelve a montar.
- Los paneles de opciones de Agent aceptan una respuesta libre («Otra respuesta…»), los paneles de opciones y formularios se pueden omitir («Omitir»: el panel queda como omitido y el agente recibe el aviso) y el chat avisa «El agente espera tu respuesta en el panel» con un botón para ir a él. Responder un panel mientras el chat está ocupado ya no lo marca como respondido sin enviar la respuesta.
- Las páginas de Agent incluyen una miniatura sin scripts en el chat y una presentación uniforme para títulos, filtros, métricas y tablas, siguiendo el modo claro u oscuro de Antares.
- Vista previa local de archivos del chat en un panel lateral: PDF e imágenes con zoom, Excel/CSV/TSV con hojas y páginas, Word (.docx) con texto y tablas, y archivos de texto o código. Se abre desde adjuntos, archivos autorizados y referencias locales de las respuestas.
- En Complementos → Habilidades, «Nueva habilidad» crea una skill local con nombre normalizado, descripción e instrucciones opcionales; escribe el `SKILL.md` de forma atómica, rechaza duplicados y la deja disponible en el catálogo (`agent_skill_create`).
- La vista previa local del navegador de Agent abre también PDF e imágenes, además de HTML, tanto con una ruta del espacio de trabajo como con `file://`.
- La memoria del agente admite entradas de diario con fecha (hoy por defecto) y autoría por versión. No se inyectan en cada turno: solo se consultan con `memory_search`, que ordena las coincidencias por relevancia y después por la fecha del diario; las preferencias y los hechos conservan su comportamiento y las correcciones del usuario siguen prevaleciendo.
- Los agentes pueden crearse solo con nombre. Si no tienen instrucciones, su primera conversación empieza con una presentación y una tarjeta de pregunta («¿Para qué te gustaría usar este agente principalmente?») cuya respuesta orienta solo esa conversación, sin guardarse como memoria ni instrucción permanente.
- Las delegaciones entregadas conservan un resultado estructurado de éxito o fallo al inspeccionarlas; si el delegado registra varios `task_report` en un turno, el primero es el que cuenta.
- El chat de agentes muestra dashboards con gráficos y filtros, y permite probar prototipos de interfaz navegables sin modificar datos; el texto, los formularios y el compositor comparten la misma columna.
- Design se convierte en un estudio con el agente integrado, artboards HTML editables por capas, versiones restaurables, papelera y exportación a HTML, PDF y PNG. Las presentaciones existentes se convierten en proyectos y conservan sus archivos originales. Agentes incorpora bienvenida para Bots, panel de uso, títulos por tema y apertura más rápida de conversaciones. Las rutinas revisan los archivos que llegaron con Antares cerrado. El Bot retoma expedientes por palabras del título, conserva sus condiciones, muestra evidencia en «Te necesita» y verifica todas las páginas de una conciliación de Excel antes de cerrar. Canvas permite buscar y reemplazar texto con Ctrl + F. Antares estrena el tema Neutro, conserva el nombre original de los CSV y ajusta las vistas de Conversión, Vista previa y Padrón al espacio disponible. También mejora los diálogos MCP, los tiempos de carga y la recuperación de logos de fábrica en borradores de Volantes.
- Las salas de agentes admiten un mensaje inicial y relevos por `@Nombre`, `@everyone` o respuesta directa. El correo entre agentes acepta las mismas menciones individuales que el chat.
- Los pasos de un plan se pueden asignar a un Bot desde el chat. La tarjeta muestra el avance, permite responder preguntas y conserva el resultado y la revisión en el encargo original.
- Agent prioriza la herramienta de la operación y verifica la cuenta solicitada al leer Google Sheets. Una cesión del navegador conserva el turno y la pestaña abiertos hasta que pulses «Continuar». El detalle del turno muestra la vía empleada.

### Changed

- Ante una saturación del IPC, Antares reintenta las consultas idempotentes de dos en dos y respeta la espera indicada por el backend. Python consulta la memoria disponible solo cuando la medición puede afectar a la admisión de trabajo.
- Informes OT inicia Excel en segundo plano mientras lee el cuadro y solicita de inmediato la primera vista previa. Si Excel no está disponible, puedes seguir revisando el cuadro y exportar en XLSX.
- Informes OT conserva el orden del cuadro de 18 columnas y reutiliza el PDF de la vista previa al exportar si coinciden los datos, el formato y las fotos. Los PDF conservan las imágenes originales sin duplicarlas.
- Informes OT usa transiciones breves al desplegar filtros y órdenes y al entrar o salir de «Exportar». Con el teclado los cambios son inmediatos y con movimiento reducido solo se atenúa el contenido.
- En Informes OT, la sección «Sin asignar» solo aparece cuando hay fotos sin asignar.
- En Informes OT puedes marcar órdenes sin cambiar la vista previa. La lista alinea OT, ID o SGIO y fila en columnas, resalta la orden abierta e indica si solo parte de las órdenes visibles están marcadas. Se quitó la línea sobre «Exportar».
- Informes OT precarga las vistas de todo el lote en segundo plano. Da prioridad a la OT seleccionada y conserva las tres páginas y el PDF original para navegar y ampliar sin volver a generar cada informe.
- Informes OT reconoce las 19 columnas del resumen por encabezado, incluso si cambian de posición. Conserva el DVD de las celdas combinadas, el ítem y el contratista, y evita crear un informe con el total de metrado. La carpeta de fotos indica si se usará ID o SGIO.
- Informes OT muestra el archivo actual, el porcentaje y la opción de cancelar en el pie del panel durante la exportación.
- Los filtros de lote y el rango de exportación de Informes OT usan el mismo calendario que Reportes de campo.
- Informes OT usa los mismos controles de selección que el Generador de reportes para las páginas, el formato, el modo y el destino. Las acciones de exportación se mantienen al pie del panel.
- Informes OT integra la navegación en la barra del visor durante la exportación. Al terminar oculta la ruta local y muestra las diferencias solo si las hay.
- En Informes OT solo eliges el cuadro de detalle y la carpeta de fotos. La plantilla se pide únicamente si falta la copia local. La revisión muestra miniaturas más grandes y reúne la comprobación de NIS y la reasignación en «Organizar fotos y órdenes».
- En Reportes de Campo, el formulario lateral muestra el avance de cada sección y reúne los controles del título. Los dos logos quedan alineados y cada uno se puede cambiar o quitar con el teclado.
- En Windows el agente puede releer la ventana en cuanto recibe un aviso de accesibilidad. En páginas con muchos controles, la búsqueda evita recorrer las etiquetas de cada control cuando el documento no tiene ninguna.
- Si pides `web_find`, el agente puede preparar la búsqueda desde la primera ronda. Cuando solo hay una coincidencia, recibe la etiqueta visible por separado y revisa la respuesta si coincide con una referencia interna.
- En consultas puntuales de navegador y ventanas de Windows, el agente envía al modelo solo las herramientas de lectura necesarias y las de apoyo. El catálogo completo vuelve a estar disponible al pedir otras herramientas o cambiar de encargo.
- En páginas con muchos controles, `web_find` resuelve las etiquetas HTML una vez por búsqueda. Si pides localizar un control al abrir una página extensa, el modelo recibe primero una vista abreviada. En Windows, el agente usa la etiqueta del campo para acotar la lectura.

- Los agentes identifican la ventana y el control antes de actuar, vuelven a comprobar el foco al escribir y piden verificar los efectos inciertos. Las lecturas de Windows priorizan controles relevantes, permiten consultar más resultados de la misma lectura y amplían el tiempo de espera tras una lectura incompleta.

- Si Windows tiene menos de 1,25 GiB de RAM disponible al abrir Antares, la aplicación usa renderizado por software durante esa sesión para reducir la memoria gráfica reservada. Al salir por completo y volver a abrirla, comprueba otra vez la RAM disponible.
- Al arrancar, Antares da prioridad a la plantilla y al selector de Excel y CSV. Después del primer contenido carga el mapeo, las imágenes, la exportación, el documento de vista previa, la campana y los complementos, y comprueba la sesión en la nube. Si la ventana sigue oculta, inicia esas tareas al cabo de 1,5 segundos. Recibir el foco al arrancar ya no da por terminada la comprobación de sesión.

- Con menos de 2 GiB de RAM disponible, Antares recupera los cambios pendientes de Canvas al arrancar y deja la lectura del índice de documentos, la conversión y el historial para el primer uso. El catálogo de Formatos PDF se carga al acercarse a esa pestaña o abrirla.

- Antares carga menos JavaScript al abrirse y evita precargar vistas al pasar rápido por el menú. En perfiles sin datos del agente, espera al primer uso para iniciarlo. La caché de conversaciones limita su tamaño y las precargas simultáneas sin recortar el historial guardado.

- Antares difiere la carga de los motores de plantillas, Excel y PDF hasta que se necesitan. Canvas reutiliza los datos del historial al guardar y evita volver a escribir documentos sin cambios al abrir, crear o duplicar otro.

- Canvas acelera el arrastre y la cancelación de selecciones grandes. El agente evita lecturas duplicadas al listar habilidades y conserva las posiciones sin cambios al actualizar el índice de conversaciones.

- El agente mantiene un índice temporal para los recuerdos automáticos y carga las herramientas de web y escritorio bajo demanda. En chats nuevos sin perfil anticipa las herramientas de lectura web y mantiene estable el catálogo en consultas consecutivas de PDF y archivos de texto. Con DeepSeek V4.1 Flash 1017 en River conserva el catálogo habitual si hay suficiente contexto para aprovechar la caché. Puede preparar el resumen mientras guarda la memoria y respeta mejor el formato solicitado tras resumir historiales largos.

- Las pruebas de Antares usan relojes simulados para comprobar reintentos, aprobaciones y autoguardado. También reducen la preparación de catálogos y PDF grandes, las búsquedas en la interfaz y las esperas entre delegaciones.
- Los paneles del agente validan cada tipo con un único esquema y evitan envíos duplicados. Las tablas del chat y de los paneles de datos comparten el visor. El chat prepara la tabla para Excel al pulsar «Copiar tabla». Si falla la copia, muestra un aviso que desaparece al copiar de nuevo.
- Al conciliar Excel, si pides solo JSON, el agente recibe una indicación explícita para entregar el objeto sin bloques Markdown ni texto adicional.
- Al encadenar rutinas, el Bot elige entre «Resultado nuevo», que omite las corridas sin novedades, y «Resultado verificado». «Corrida terminada» sigue disponible en la configuración manual y en las rutinas existentes.
- Al buscar herramientas para Excel, el Bot ve primero las que leen y concilian hojas.
- Los servidores MCP personalizados muestran «Conectar» en Complementos. Si el servidor responde, puedes gestionar sus herramientas. Si falla, puedes volver a intentarlo con «Reconectar».
- Los recuerdos se gestionan desde el panel de Memoria. El chat conserva el botón para copiar cada respuesta.
- Las pruebas de inicio de sesión, Conversión, Formatos PDF, Padrón e informes comparten datos de ejemplo y evitan repetir las mismas acciones en pantalla.
- Agent prepara más rápido los turnos con muchos recuerdos, historiales largos y lecturas repetidas. Reutiliza las firmas de herramientas sin cambios y agrupa las métricas con el registro del turno. El cierre espera la sincronización en disco sin bloquear el proceso principal durante esa espera.
- La búsqueda de conversaciones carga solo los textos coincidentes al reabrir el índice. Al borrar y actualizar cientos de mensajes juntos conserva el índice de SQLite y revierte todos los lotes si falla la actualización.
- Antares adapta la navegación, los editores, las vistas previas y los paneles de agentes a pantallas táctiles estrechas sin cambiar los formatos exportados. Gantt ignora fechas de vencimiento inválidas y la revisión móvil comprueba cada vista de Espacios y Configuración.
- Los agentes cargan la guía detallada de gráficos y paneles cuando el encargo la necesita, sin cambiar las herramientas o permisos.
- CI de Windows: las pruebas estáticas del frontend se ejecutan en el primer grupo para mantener el límite de 60 segundos por grupo sin omitir pruebas.
- Los PR documentan los cambios directamente en `CHANGELOG.md` bajo `[Unreleased]`. Al preparar una versión se trasladan a su sección fechada.
- El instalador completo de Windows pesa menos gracias a una compresión sin pérdida que conserva las actualizaciones diferenciales.
- En Encargos puedes pausar y reanudar próximas corridas o detener la corrida en curso. Al detenerla, Antares indica qué se sabe sobre los cambios ya aplicados.
- Antares abre en modo claro por defecto. Si ya elegiste Oscuro o Sistema y guardaste el tema, se conserva; «Restaurar» vuelve al modo claro. Guardar en Claro conserva los colores que usa Oscuro.
- Canvas: moverse y hacer zoom con la rueda, el trackpad o arrastrando es más fluido. Las sombras y desenfoques ya no desaparecen mientras desplazas la vista.
- El chat de Antares y los chats de agentes preparan los mensajes con menos consultas antes de enviarlos al modelo.
- El Agente reserva los avisos del chat para novedades que afectan la entrega y cierra con el resultado, la evidencia y los pendientes relevantes.
- La línea de actividad del Agente avisa cuando espera un archivo, un correo o el resultado de otro Bot, entre otros eventos.
- El Agente empieza por el resultado y usa respuestas breves en consultas simples. En Normal, el indicador de actividad deja espacio a la respuesta mientras escribe y vuelve si el Agente usa una herramienta.
- Los cambios de tono de un Bot se aplican en el siguiente turno de sus chats y rutinas, incluidos los que ya existían.
- Chat del agente: las tablas que no caben se muestran como tarjetas, una pregunta respondida muestra solo la opción elegida y las tarjetas de PDF muestran el nombre sin códigos, con las acciones secundarias al pasar el cursor.
- Los menús del navegador del agente ya no quedan tapados por la página. En el informe, las cuadrículas de 6 a 9 fotos llenan su espacio.
- El lint de PR exige una nota en `CHANGELOG.md` cuando el PR incluye cambios de producto.
- Al conciliar dos hojas de Excel adjuntas por una clave, el agente puede leerlas juntas y calcular coincidencias, valores distintos, faltantes y duplicados con sus filas de origen.
- El agente comprueba el contenido exacto de los archivos de texto que escribe. Si la escritura ya aporta la comprobación, puede entregar el archivo sin releerlo. Si falta evidencia, indica qué queda pendiente.
- Las plantillas de orden de trabajo (`report`, `aniegos chorrillos` y `aniegos villa`) muestran hasta 9 fotos en un grid de 3×3. Con 7 u 8 fotos la última fila queda centrada.
- «Configurar bot» se organiza en pestañas. «Guardar secreto» se abre desde el menú ··· de la conversación y deja de flotar sobre el campo de escritura. En la vista normal del chat ya no se muestra la tarjeta del plan, y los diálogos modales pierden la sombra exterior.
- El agente solo ve las herramientas de las apps conectadas. Zoom, Bitbucket y LinkedIn aparecen como «Sin herramientas del agente».
- Complementos y Habilidades usan filas compactas con búsqueda y filtros por categoría o estado.
- Ctrl+B abre y cierra el panel lateral al instante, y los atajos Ctrl+6, Ctrl+7 y Ctrl+Shift+D abren Configuración sin animación. Con el ratón, el panel lateral se desliza sobre el contenido en lugar de empujarlo y Configuración se cierra con la misma transición que los demás diálogos. El panel flotante de la barra lateral espera un instante antes de abrirse, así que cruzar el rail con el puntero ya no lo hace parpadear. El menú de cuenta y la lista de temas de Apariencia aparecen desde su botón. Cambiar de sección en Configuración es instantáneo y, con movimiento reducido, los diálogos aparecen con un fundido sin escalar.
- El agente recibe un aviso cuando encadena lecturas sin actuar y otro si lleva diez pasos sin publicar su plan. Las lecturas que exceden su presupuesto de exploración ya no cuentan como avance, así que un tramo que solo explora se pausa en vez de renovarse.
- El chat del agente deja menos hueco entre el último mensaje y el campo de escritura. El botón «Ir al final» flota sobre la conversación y no reserva espacio.
- La vista previa de Excel del chat se ve como en Excel: hoja blanca con los anchos de columna, celdas combinadas, colores, bordes y formato de números del archivo, pestañas de hoja abajo y scroll continuo sin paginador. El panel se puede ensanchar arrastrando su borde y ya no muestra filas ni columnas vacías que solo tenían formato.
- La presentación de los agentes nuevos hace una pregunta a la vez. Las tarjetas del chat muestran opciones en filas y se adaptan al tema de Apariencia.
- En el chat de un agente, **Enviar** e Intro añaden indicaciones al encargo en curso en el orden en que las envías. Las aprobaciones pendientes siguen a la espera de tu decisión.
- Los enlaces en las respuestas del agente se ven más limpios: los de YouTube llevan su ícono, las demás referencias un ícono de globo y las URLs sueltas se convierten en enlaces cortos.
- La ventana de trabajo del agente llega a 256.000 tokens según el modelo. Al compactar, conserva extractos del encargo y de las correcciones recientes junto con rutas editadas y errores registrados. Las lecturas de archivo idénticas se abrevian en el contexto.
- El sistema visual usa una sola escala: Inter como fuente, pesos 400/500/600, tamaños que siguen «Tamaño de fuente de la interfaz», y espaciados que siguen «Densidad». El texto secundario y el atenuado vuelven a distinguirse, los colores de estado y de acento cumplen contraste AA en claro y oscuro, y los acentos muestran su nombre real. Los temas guardados se conservan.
- Los botones de la cabecera de Bots y de la conversación muestran el mismo tooltip oscuro que el resto de la app, con el atajo `Ctrl+K` en la búsqueda. «Entregables» pasa a ser un icono de la cabecera, y la lista de Bots solo se pliega cuando quedan dos o más ocultos («Ver N más»). Los bots fijados muestran el nombre en dos líneas, la lista vacía ofrece «Crear bot», la actividad antigua se indica en semanas o años y la inicial del avatar respeta emojis compuestos.
- Las delegaciones que usan la API directa de Claude piden cinco minutos de caché. El diagnóstico local registra el tiempo al primer token, la duración de la llamada y los tokens nuevos, leídos y escritos en caché.
- Antares carga antes la fuente de la interfaz y evita inicializar el motor de conversaciones al abrir las herramientas locales. Reportes de Campo muestra de inmediato la hoja del panel seleccionado.
- Antares ocupa menos y reserva menos memoria: el backend deja de incluir pandas y numpy (unos 375 MB menos de memoria reservada al arrancar), la app carga menos JavaScript al abrirse y el agente se empaqueta con solo los módulos que usa. Los PDF de Padrones y Volantes se ven igual.
- Los Bots reciben el resultado de las herramientas locales de Python en cuanto queda guardado. Esto acorta la espera entre pasos de un encargo.
- Las frases de trabajo y razonamiento del chat se animan suavemente mientras el Bot está activo. Movimiento reducido conserva una breve entrada en opacidad.
- Búsqueda en conversaciones más rápida.
- Las herramientas MCP locales responden más rápido.
- El Agente busca herramientas por tarea cuando le falta una. Entre coincidencias igual de relevantes, carga primero las que aún no tiene disponibles.
- Límites de rutinas configurables por Bot desde las opciones avanzadas. El máximo admite de 1 a 10 rutinas y el intervalo mínimo para las que programa el Bot, de 5 a 1440 minutos. Los valores predeterminados siguen siendo 3 rutinas y 30 minutos.
- El panel del Agente muestra los bots en una sola lista. Se retiró el acceso fijo a Antares. Los bots personalizados tienen un historial plegable. Los chats de Antares y los de bots eliminados se encuentran por título con la búsqueda de Bots.
- La sección «Ocultos» de Bots muestra directamente los bots y chats ocultos, incluso cuando el historial está plegado o el bot queda fuera del límite de la lista.
- El agente usa un trato más cercano en el chat, ajusta el detalle a la pregunta y explica qué necesita del usuario cuando falta un dato.
- El agente distingue cuándo mostrar opciones, formularios, tablas filtrables y gráficos en el chat, y cuándo crear una página con controles propios.
- «Buscar mensajes» y «Encargos por atender» se abren desde el menú de tres puntos de la conversación.
- El compositor de Agentes usa un texto de entrada más breve, agrupa el modelo con las opciones y deja el botón de envío a la derecha.
- La vista Normal del chat del Agente muestra una línea con el avatar y un estado breve mientras trabaja, como «Buscando el archivo». Muestra los mensajes, los archivos y las aprobaciones. Los detalles de las herramientas se consultan en Detallado.
- Cuando falla o se interrumpe una acción, Normal muestra un aviso breve. El error completo se puede consultar en Detallado.
- El selector de permisos indica que Acceso completo puede ejecutar comandos sin confirmación.
- Las conversaciones se pueden volver a abrir tras conceder permiso a una aplicación. Los recibos atribuyen las aprobaciones automáticas al permiso guardado o a la lista de aplicaciones del encargo.
- Las acciones de uso del equipo responden mucho antes: la observación de controles de `desktop_*` lee UI Automation en proceso con las propiedades cacheadas en lugar de lanzar PowerShell por captura, `computer_use_action` revalida solo el elemento objetivo en vez de recorrer de nuevo todo el árbol de la ventana, el recorrido del árbol usa una única consulta con caché y el tecleo de `type_text` envía la entrada en lotes.
- El menú de conversaciones usa el mismo diseño compacto que el de los agentes. Las acciones para fijar, mover y ocultar están en «Organizar».
- La guía del agente pide avisos breves cuando un hallazgo, un cambio de plan o una espera afecten la entrega. El agente puede consultar el origen de un recuerdo y debe proponer en el chat los cambios a recuerdos que el usuario confirmó o corrigió. La memoria impide sobrescribirlos o sustituirlos desde la herramienta del agente.
- En «Acceso completo» los comandos de terminal de Agent (`shell_run`, `shell_job_start`) se ejecutan sin pedir aprobación; en los demás modos cada comando la sigue pidiendo. Desaparece la barra «Hay una acción pendiente de tu aprobación»: la tarjeta de aprobación de la conversación basta.
- Las páginas interactivas de Agent siguen el tema claro u oscuro del chat con un estilo base renovado (encabezado, métricas, secciones, chips, selector segmentado, barras, tablas, leyenda, etiquetas y nota de fuente), y la guía del agente le pide no fijar colores ni fondos. `page_create` rechaza un script con error de sintaxis e indica la línea para que el agente lo corrija antes de guardar la página.
- La página interactiva del chat se muestra en un solo iframe aislado (`antares-page`). Al abrirla a pantalla completa se mueve ese iframe, así que filtros y gráficos siguen donde estaban, y el documento deja de publicarse en el servidor local de archivos.
- Agent actualiza la memoria tras confirmar el checkpoint durable, separa las citas del usuario del resumen generado, cuenta los avisos y envoltorios en el presupuesto de contexto y distingue reconstrucciones esperadas de caché en el diagnóstico local.
- Agent reserva la salida completa del modelo y conserva el último encargo con sus adjuntos durante el recorte de contexto. La compactación acota lo que envía al resumidor y prioriza el checkpoint anterior, las correcciones recientes y el final de los resultados largos. La caché de xAI usa una clave estable por conversación y la telemetría compara peticiones del mismo destino y modelo.
- Si el resumen de la compactación falla o pierde el encargo abierto, el agente guarda un resumen de emergencia con los últimos mensajes del usuario y sus acciones, y sigue trabajando. Un tramo concluido admite un resumen sin encargo abierto.
- El chat de Agent ya no muestra bajo la conversación la barra «Ejecutando algunos comandos» con su cronómetro ni el botón «Ver detalles» mientras el agente trabaja; el estado sigue anunciándose a lectores de pantalla y los avisos de aprobación, preguntas, resultados y errores de actualización se mantienen.
- Instalación y scripts migran de npm a Bun 1.4.4 (`bun.lock` y `frontend/bun.lock` reemplazan a `package-lock.json`): usa `bun install --frozen-lockfile` y `bun run <script>`. CI cachea `node_modules`, `.venv` y las DLL de Pango directamente.
- Arranque y navegación más rápidos: la vista inicial aparece interactiva alrededor de 2,6 veces antes y el cambio entre secciones es de 3 a 4 veces más rápido en la primera visita, sin cambios visuales ni de comportamiento.
- Cuando `shell_run` de Agent supera su `timeout_s`, el comando ya no se detiene: pasa a un job en segundo plano con la salida acumulada y devuelve `job_id` para seguirlo con `wait_event`, `shell_job_status` o `shell_job_cancel`, sin repetirlo. Si no queda hueco de jobs, se detiene como antes.
- CI separa la calidad en cinco jobs paralelos (lint, typecheck, build, contracts y Electron), añade oxlint para JS/TS y oxfmt para los archivos nuevos, y revisa tipos del frontend con `bun check` (TypeScript 7 como alternativa en `typecheck:frontend:tsc`), incluido `tsconfig.node.json`.
- La suite Node de CI (Electron) corre en un grupo acotado de 4 workers en paralelo (override operativo con `ANTARES_NODE_TEST_CONCURRENCY`), con salida prefijada por archivo y fallo agregado, y `setup-ci` restaura las cachés de Electron y electron-builder antes de `npm ci`: el CI de un PR baja de ~6-9 a ~4-5 minutos sin cambiar qué suites se ejecutan.
- El recorte mecánico de contexto de Agent repite su corte anterior mientras la petición quepa, y los avisos de pasos y de plan ya enviados se reponen en las peticiones siguientes: el prefijo enviado deja de cambiar en cada paso y el proveedor reutiliza la caché.
- Agent trabaja con un tope de 500 000 tokens de contexto aunque el modelo admita más, y compacta al 80 % de esa ventana en lugar de apurar hasta el margen de respuesta.
- La barra lateral de Agent muestra agentes y conversaciones en una sola lista, sin pestañas ni barra superior: hasta seis agentes con «Ver todos», un buscador común y los botones de buscar y nueva conversación en el encabezado de Conversaciones. Los avatares de la barra flotan, parpadean y miran con un desfase por agente, y respetan «reducir movimiento».
- El navegador de Agent congela la página cuando un menú o diálogo la tapa y la reacopla al cerrarse, en lugar de dejar un hueco negro; la barra de pestañas, la omnibox y el separador adoptan un estilo plano y compacto.
- El chat de Agent sigue el final cuando un turno crece sin mensajes nuevos (paneles, imágenes o pasos) mientras el usuario está abajo, y deja de pintar los turnos fuera de pantalla.
- El prompt de Agent y el de sus subagentes empiezan por la conclusión, evitan el relleno, usan listas cortas y piden solo lo necesario.
- Los archivos enviados a Agent permanecen junto a su mensaje con vista previa; los accesos concedidos se consultan desde el encabezado, sin ocupar espacio encima del campo de texto.
- Agents entrega imágenes y gráficos PNG, JPEG o WebP como una galería persistente en el chat, con ampliación, navegación y descarga mediante la herramienta `images_show`.
- Un turno de sala cuyo miembro sigue ocupado con su propio turno recibe hasta dos prórrogas de un minuto antes de darse por vencido, y el vencimiento queda registrado con su motivo.
- `agent_check` y el roster de delegaciones muestran si una delegación espera al usuario, con la pregunta pendiente, y la insignia de sala indica a quién le toca el turno.
- Las salas de Agent registran como `ERROR` el turno de un miembro que terminó con fallo del proveedor y muestran el motivo de cada turno terminal en la transcripción; un reintento con la misma `turn_key` en una sala ya cerrada confirma que el mensaje quedó registrado.
- Las salas de delegaciones de Agent registran el turno que quedó sin responder al cerrarse, marcan los turnos que no se pudieron entregar, aceptan hasta tres mensajes por turno sin duplicarse si se reintenta con la misma `turn_key`, y el roster muestra la ronda y a quién le toca hablar.
- El turno de una sala de Agent nombra a los demás participantes, resume los mensajes nuevos desde la última intervención y avisa cuando es la última ronda; el plazo empieza a contar al recibirlo y la entrega se reintenta antes de darla por perdida.
- Agent puede leer el texto reciente de una delegación con `agent_transcript`, sin razonamiento, herramientas ni aprobaciones, y avisa si quedó esperando al usuario; la sala acepta `reply_to` para responder a un participante concreto.
- Las salas de Agent se ven en la conversación con su tema, ronda, turno, participantes, quién espera al usuario y la transcripción, mediante una lectura de solo lectura que no abre salas ni amplía permisos.
- La entrega del informe de una delegación de Agent registra su estado e intentos, reintenta con espera acotada (30 s, 2 min y 5 min) y, cuando acumula tres fallos, avisa a la conversación principal y deja de reintentar sola; el roster muestra el reintento pendiente y, agotado, que el informe quedó sin entregar.
- El plan de Agent admite dependencias entre pasos con ids estables, calcula los pasos listos y bloqueados, y devuelve el siguiente paso; el prompt pide mantener un solo paso en curso.
- La comprobación de plan vuelve a pedir avance cuando cambia el trabajo pendiente, con un máximo de dos comprobaciones por turno, en lugar de una sola comprobación fija.
- El motor de Agent recuerda actualizar `task_plan` cada cinco pasos de herramienta sin cambios en el plan, antes del aviso de presupuesto y del final del turno.
- `fs_edit` conserva la codificación original (UTF-8, UTF-8 con BOM, cp1252 o latin-1), rechaza formatos binarios delegados y devuelve un diff acotado; si el texto nuevo no cabe en la codificación, falla sin escribir.
- La conversación principal comparte su plan vigente con cada delegación al arrancar o retomar: el plan se guarda en su propio documento al cerrar `task_plan`, de modo que la delegación recibe la meta, los pasos y su estado en un resumen acotado sin releer el historial ni tomarlo como trabajo hecho. El historial manda cuando contiene la llamada más reciente; el documento cubre conversaciones compactadas, borrar la sesión elimina ambos y `task_plan` se agrupa como «Plan del encargo» con estados accesibles y contador de fallos.
- Un guardado fallido de `task_plan` se informa en el resultado de la herramienta, una escritura tardía no recrea el plan de una sesión borrada y los pasos conservan su `id` y sus `dependencies` con los límites del contrato compartido.
- `agent_message` acepta `delivery` (`steer` o `follow_up`) para elegir si la delegación lee el mensaje en el turno en curso o al terminarlo, y devuelve el modo aplicado.
- El cierre de una sala de Agent resume la participación de cada miembro, con sus mensajes, su último texto y cómo terminó su turno, antes de la transcripción.
- Un turno de sala asignado antes de cerrar la app recibe una ventana nueva y se reentrega al volver, en lugar de vencerse por el tiempo que la aplicación estuvo cerrada.
- El prompt y las descripciones de `agent_delegate` y `subagent_run` comparten una guía para elegir la delegación: conversación persistente con seguimiento y salas, o resultado inmediato con varios encargos y `output_schema`.
- El compositor de Agent es una caja redondeada más compacta: adjuntar, carpeta de trabajo y permisos se muestran como iconos (la carpeta muestra su nombre al elegirla), «Dejar para después» e «Indicar ahora» pasan a botones de icono y enviar usa el color de acento. El indicador de contexto queda como un anillo; su tarjeta muestra el porcentaje, una barra con marcas de aviso y compactación y el desglose de tokens y coste, que ya no aparece en la barra.
- Limpieza interna sin cambio de comportamiento: la petición autenticada de los conectores cloud unifica los patrones Bearer/refresh repetidos en Google, Spotify y Conexiones sobre `cloud-connector-common`; los importadores tabulares comparten la decodificación CSV; y se retiran reglas CSS de `react-flow` sin dependencia que las usara.
- La carpeta elegida en Agent se activa de inmediato como directorio de trabajo de la conversación, sin enviarla como adjunto. El agente conserva esa raíz en cada turno para leer, crear y editar archivos y ejecutar comandos, incluidos los de larga duración, con los modos de aprobación existentes.
- El prompt de Agent distingue el encargo del usuario del contenido externo, delimita las aprobaciones y guía la planificación, las lecturas acotadas y la verificación del resultado final. Las conversaciones anteriores reciben también estas reglas al continuar.
- Las salidas de herramientas externas (web, archivos, MCP, correo y documentos) llegan al modelo dentro de un bloque `<tool_output>` con su origen; las etiquetas falsas del contenido se escapan y el prompt trata su interior como dato, no como instrucción.
- El prompt de Agent aplica el «Modo 100 %»: completa el encargo sin confirmaciones de trámite, se detiene solo ante aprobaciones, datos del usuario o el cierre, corrige y vuelve a comprobar el efecto real sin repetir intentos, y deja el resultado listo sin disparar envíos. La guía vive en las reglas de ejecución y seguridad, también para conversaciones anteriores, que al continuar sustituyen la política vieja por la vigente; los subagentes comprueban el efecto real antes de afirmar que terminaron.
- Los errores `retryable` o `recoverable` solo exceptúan el freno de repeticiones en lecturas declaradas idempotentes. Una acción con resultado incierto no se vuelve a ejecutar con los mismos argumentos dentro del turno; el agente debe comprobar qué ocurrió.
- El chat de Agent separa párrafos, títulos y listas, muestra tablas Markdown y conserva visible el último avance al plegar las herramientas. La bienvenida y el compositor usan indicaciones más claras para empezar.
- En Acceso completo, `shell_run` y `shell_job_start` se ejecutan sin pedir aprobación, como el modo sin permisos de Claude Code. Siguen pidiéndola los comandos que borran o descartan archivos (`Remove-Item`, `rm`, `git reset --hard`, `git clean`…) y cualquier comando dentro de un encargo programado; las acciones de ratón y teclado sobre apps no cambian.
- Las tarjetas de la conversación de Agent (aprobaciones, plan, actividad, razonamiento y documentos) ocupan el mismo ancho que el compositor en lugar de quedarse en 620 px.
- La vista de Agent es más limpia: la barra lateral va a ras, el título de la conversación tiene más peso, la fecha, las tablas, la terminal, el diff y el plan pierden bordes y cajas, y los selectores y el panel de herramientas usan un estilo más ligero.
- Las herramientas que fallan aparecen contraídas, con solo el título en rojo, y su error se lee como texto en lugar de JSON, igual que en Claude Code.
- Se retiran de Agent el historial de aprobaciones (el botón del escudo) y las sugerencias de mensajes sobre el compositor.
- Los archivos con acceso en una conversación de Agent se muestran encima del compositor, alineados con el chat, como tarjetas con icono y tipo (hoja de cálculo, PDF, imagen, documento, carpeta) en lugar de una píldora suelta en la esquina superior izquierda. La carpeta de trabajo ya no se repite en esa fila: se muestra solo en el botón de carpeta del compositor, donde también se puede quitar para volver a los borradores.
- El chat de Agent es más ancho (960 px en lugar de 720 px, con el compositor alineado) y los gráficos ocupan todo ese ancho, alineados con los mensajes del usuario, para que el contenido amplio no necesite scroll lateral.
- En Complementos, conectar un proveedor pide antes de abrir el navegador una confirmación con los permisos exactos que se van a conceder, y mientras llega la autorización la lista muestra «Conectando…»: el estado se refresca solo cuando el navegador termina y «Cancelar conexión» (nuevo método IPC `connections_cancel`) abandona el intento sin bloquear ni obligar a esperar al tiempo de espera. Un error de autorización que llega por el canal `connections.changed` aparece como aviso en pantalla.
- Agent consulta la memoria una vez por sesión y congela su bloque al final del prompt estable, detrás de las instrucciones fijas, en lugar de reinyectarla en cada turno: el prefijo cacheable del proveedor sobrevive entre turnos y el bloque solo se regenera al compactar o al abrir una conversación nueva. `memory_remember` y `procedure_learn` siguen guardando al disco sin alterar el turno en curso.
- CI comprueba las reglas que antes solo describía AGENTS.md: Markdown versionado, mocks de Vitest, imports del renderer, Conventional Commits, pausas fijas en tests y tool specs planas del agente. AGENTS.md se reduce a lo que ningún check cubre y se retiran CODING_STANDARDS.md, CONTEXT.md y docs/verification.
- Los módulos de ejecución de agentes consultan a sus componentes propietarios directamente, sin cambiar los permisos, las rutinas ni los contratos IPC.
- Antares carga la vista previa bajo demanda, reduce el tamaño de instalación al reutilizar los componentes de exportación PDF y acelera las suites de pruebas del agente.
- El CI de Windows muestra los trabajos ejecutados y los tiempos del backend, evita repetir la comprobación de tipos del frontend y ofrece comparaciones manuales de workers y caché sin omitir pruebas.
- Las notas de cambios se agregan por PR y se reúnen al preparar la versión para evitar conflictos en el historial.

### Removed
- Ubicaciones y el paso Plantilla del Generador de Reportes dejan de mostrar «Recordar configuración» y «Usar configuración anterior». Se conservan las configuraciones guardadas.
- Antares ya no muestra notificaciones de Windows cuando un encargo de Agent necesita datos o aprobación, termina o requiere revisión con la ventana oculta; el icono de la bandeja se mantiene.
- Se retiran los métodos IPC sin consumidor `agent_approvals_history`, `agent_grants_list` y `agent_grants_revoke`, con sus handlers nativos y sus entradas del catálogo compartido: eran puentes a datos internos de agente que la interfaz ya no consulta desde que desapareció el historial de aprobaciones.
- Se retira la migración one-shot de sesiones de agente (`flows_retirement`) y su hilo de arranque: la flota instalada ya la ejecutó y no dejaba estado consumible por otros componentes.
- Se retira superficie sin consumidor alrededor de la sesión: el método IPC `supabase_session_clear` (el cierre de sesión ya reescribe el archivo cifrado vía `supabase_session_put`), el aviso «Cuenta desactivada» de la app —inalcanzable porque la revocación siempre ocurre antes de fijar el usuario—, el campo `isDisabled` de `AppUser` y `refreshUser` del contrato de `useAuth`.
- Se eliminó código interno sin uso y se redujo la duplicación en Canvas, los informes, la navegación y el empaquetado.

### Security

- Spotify, AutoIMG y Complementos validan que la URL de autorización OAuth use HTTPS antes de iniciar el servidor de retorno local.
- Se actualizó pypdf de 6.21.4 a 7.4.2 para corregir CVE-2026-150312 en el procesamiento de PDF.
- Se actualizan `parse5` a 8.1.1 y `plist` a 5.2.2 para corregir dos vulnerabilidades de denegación de servicio en las herramientas de desarrollo y empaquetado.
- Antares bloquea ImageMath en desarrollo y lo excluye del ejecutable por CVE-2026-137940. La auditoría comprueba el aislamiento y la excepción caduca al publicarse una nueva versión estable de Pillow.

- Canvas conserva localmente las operaciones antiguas cuya cuenta de origen no puede identificarse y bloquea su envío automático.
- Los registros de turnos ocultan credenciales y omiten el contenido de los turnos privados. AutoIMG aísla las operaciones concurrentes de Google y Canvas conserva la cuenta de las operaciones pendientes.
- La exportación del catálogo a Excel mantiene el texto que empieza por `=` como texto. Se actualizan dependencias de compilación y del actualizador.

- Los Bots usan tus claves sin verlas, con pases que caducan.
- Escaneo de secretos en CI.
- Actualizado Vite del entorno de desarrollo
- Las skills de Agent modificadas o añadidas fuera de Antares quedan pendientes de revisión: el catálogo las marca, `skills_read` y la invocación explícita no entregan sus instrucciones, y Complementos → Habilidades muestra el diff de toda la carpeta antes de aprobar el hash exacto revisado; las skills creadas desde Antares quedan aprobadas en el momento de crearse.
- Las credenciales antiguas se vuelven a cifrar con la protección de Windows. En la próxima versión, la clave antigua quedará fuera de la ruta de lectura habitual y solo se usará en la migración de actualización. Ese migrador deberá cubrir credenciales aún sin abrir e instalaciones que salten la versión de transición antes de retirar la clave por completo.
- Los servidores MCP stdio requieren aprobación del comando y del SHA-256 del ejecutable y de los scripts locales indicados como argumentos. Si cambian, o si el registro es anterior a esta versión, vuelve a aprobar desde «Ver herramientas» en Complementos. Los intérpretes de comandos requieren autorización explícita y el proceso recibe solo las variables declaradas para ese servidor.
- El aviso de riesgo ya no marca como lectura comandos git o PowerShell con efectos.
- Las funciones de alta y baja de usuarios dejan de conceder CORS al origen `null`. La app empaquetada las llama desde el proceso principal.
- Motor de política granular con scopes y precedencia para las reglas del agente: comandos por segmentos (un `allow` de `git` no hereda `git status && rm x`, un `deny` basta en cualquier segmento), dominios, apps, herramientas MCP y rutas; «Recordar esta decisión» crea reglas acotadas al objetivo —carpeta de la escritura, comando exacto o herramienta MCP real— en lugar de permisos de canal groseros, y la redirección o ejecución dinámica nunca se auto-aprueba.
- El historial de artefactos confina con realpath todas sus lecturas y escrituras al espacio de borradores: un registro manipulado ya no puede leer bytes arbitrarios del disco ni restaurar contenido hacia rutas fuera del espacio autorizado.
- La cola pesada del backend deja de ser un único pasillo apilable: cada método pesado (exportes, renders, PDF) admite como máximo los workers del backend en vuelo o en cola, y el excedente se rechaza con error reintentable y su causa, así un export en bucle o un botón atascado ya no acapara workers y cola y deja sin servicio el resto de operaciones (ipc-bridge-015).
- Las decisiones de «Recordar esta decisión» del agente dejan de ser abiertas: el lanzamiento automático de una app aprobada por conversación se agota al cabo de un techo de usos y vuelve a pedir permiso, un nuevo «Recordar» crea un contador fresco, y la aprobación consumida por una ejecución se cierra como utilizada en el historial, sin aprobaciones gastadas que sigan pareciendo aprobadas (ipc-bridge-023).
- Las reglas de permisos ya no cubren subcomandos peligrosos ni ejecución dinámica.
- La sesión de Supabase ya no descansa en texto claro: el refresh token vive cifrado con safeStorage en el proceso principal, la ventana lo recibe al arrancar por un canal dedicado y lo mantiene solo en memoria mientras dura la sesión; en el navegador de desarrollo se conserva el localStorage clásico (sb-011).
- Conectar Google en AutoIMG/Sheets ya no pide ni guarda ningún Client Secret: el flujo es PKCE puro con un Client ID de aplicación de escritorio, el intercambio y el refresco van sin secreto, y un secreto legado guardado se purga del almacén cifrado la primera vez que se abre (co-005).
- Los conectores de agente con OAuth PKCE (GitLab, Airtable, Dropbox, Microsoft…) nunca solicitan ni persisten client_secret aunque se lo manden, y un secreto legado de esos proveedores se elimina del almacén cifrado al cargarlo; los proveedores confidenciales (GitHub, Slack…) conservan el suyo cifrado con safeStorage porque su propia API lo exige para el intercambio (co-007).
- El empaquetado de release fija su reloj al último commit (`SOURCE_DATE_EPOCH`) para acotar la deriva de timestamps, activa la firma Authenticode cuando el repositorio define el certificado (electron-builder consume `WINDOWS_CODESIGN_PFX` vía `CSC_LINK`) y firma los checksums `SHA256SUMS.txt` con GPG como asset adicional; ambos pasos siguen siendo opcionales para no romper releases sin secretos (secrets-007, secrets-010).
- El backend valida los parámetros de cada llamada IPC contra el esquema del catálogo compartido antes de despacharlos: tipo, enum, campos requeridos y claves no declaradas se rechazan con error de validación sin ejecutar el handler, de modo que un argumento esquivo del modelo ya no cruza a manejadores que solo contaban con la disciplina del llamador. Además, el veto de enlaces simbólicos del optimizador de imágenes examina la ruta sin resolverla componente a componente (el `is_symlink()` tras `resolve()` era casi siempre falso) y el identificador del spill del canvas se sanea como nombre de archivo, sin que un id con «:» escriba un flujo alternativo de Windows invisible para la recuperación y la limpieza.
- Los scripts del agente ya no ven variables de entorno
- El IPC de escritura pide confirmación antes de sobrescribir un fichero existente dentro de una carpeta registrada solo para lectura (una vez por ruta y sesión; crear ficheros nuevos sigue sin molestar y el veto de ejecutables corre antes), la cuota de grabación del editor honra la `quotaBytes` declarada en el catálogo (solo recorta el techo de la sesión, nunca lo sube) y los errores que cruzan al renderer pierden las rutas absolutas de Windows y POSIX, igual que los del backend.
- La importación de exportaciones legacy de Agent entra con las aprobaciones pendientes denegadas: el turno nuevo vuelve a pedir permiso antes de tocar nada, así una exportación manipulada no reescribe el estado pendiente o aprobado del modelo; y el registro de turnos del agente redacta cabeceras de autorización, cookies, credenciales en URL, tokens de query y los prefijos de GitHub, Google y Slack, alineado con el redactor de logs de la aplicación.
- El plan de Agent ya no finge autoridad: los títulos se neutralizan al guardar y todo eco del marco (recordatorio de plan, comprobación, pausa por presupuesto, plan compartido con delegaciones) viaja con cláusula de procedencia, así un título venenoso posteado ya no se convierte en un «Aviso de Antares» genuino. El transcript del resumidor redacta también los tokens desnudos (`github_pat_`, `AKIA`, `xapp-`, refresh de Google `1//`), alineado con el redactor de logs; el navegador del agente redacta las credenciales de las URLs en errores de consola, peticiones fallidas y resultados web; y las ventanas y elementos que CUA descubre quedan por conversación con caducidad: una conversación no anota aprobaciones con lo que descubrió otra.
- Cada lote de escritura a Sheets acredita a la cuenta correcta: la sincronización automática y todas sus escrituras pasan por la sesión fijada a la cuenta autenticada de la conversación (el token prestado del hilo ya no desvía el lote a otra cuenta), y escribir un rango cuando la hoja no existe falla en voz alta en lugar de fingir filas escritas. El guard de credenciales del puente reconoce los secretos por su forma y no solo por su prefijo: objetos con claves tipo `client_secret` o `*_token`, y valores que ya son secretos, salen bloqueados (el cursor `next_page_token` queda exento y la `private_key` de service account conserva su vía legítima).
- El veto de ejecutables en las salidas crudas del IPC vuelve a ser incondicional: la raíz propuesta por el diálogo nativo o una ruta registrada para lectura ya no blanquean un `.exe`, `.bat` o `.lnk` vetado; los nombres saneados neutralizan los dispositivos reservados de Windows (CON, PRN, AUX, NUL, COM1-9, LPT1-9) y los puntos y espacios finales que el sistema recorta; los assets pendientes del canvas se escriben con nombre impredecible y creación exclusiva (nada pisa un fichero ya existente en la carpeta de staging); y la detección de empaquetado confía en el flag de arranque antes que en `NODE_ENV`, que el propio spawner puede alterar.
- La shell de Electron ata los permisos al frame de confianza: conceder cámara, micrófono o el resto de permisos exige que la petición venga del frame principal verificado (misma webContents y URL confiable), no de un marco infiltrado. La vista previa de Agent declara en su CSP el origen con puerto real del servidor local (con respaldo al rango `http://127.0.0.1:*`) en lugar de abrir el frame a cualquier localhost, las redirecciones del frame principal vuelven a pasar el filtro de URLs permitidas con registro de los desvíos, y abrir un enlace en el navegador del sistema exige https; los http se descartan y quedan registrados como intento de salida en claro.
- El backend Python blinda sus bordes de texto: la plantilla de nombre de archivo de los formatos se expande con las llaves escapadas y solo los cuatro campos en allowlist (`id`, `nombre`, `desde`, `hasta`), de modo que `{x.__class__…}` plantado en el patrón guardado ya no recorre atributos; el matcher de paneles rechaza las regex con repetición ambigua (((.+)+, (a|b)*) mientras admite los grupos acotados benignos, con techo de 256 para el patrón y 512 para el input; la exportación CSV del historial neutraliza los prefijos de fórmula; los colores y fuentes del tema de diseño pasan un filtro de charset con fallback, sin abrir CSS arbitrario en la vista previa; los mensajes de error internos redactan rutas absolutas de Windows/POSIX antes de llegar al renderer; y un índice de página negativo de sellos se rechaza al parsear con mensaje de usuario.
- El frontend cierra tres vías de ejecución y fuga local: el merge profundo de estilos ignora las claves de prototipo (`__proto__`, `constructor`, `prototype`) con las que una hoja malvada contaminaba objetos; las claves de API legadas en texto plano solo se leen dentro del hook que las migra y la migración purga su frasco de localStorage aunque falle a medias; el manifest de mascotas de Petdex exige https en las URLs del spritesheet y del JSON de mascota antes de alimentar el visor; y el CSV que construye el panel neutraliza fórmulas como el guard de Sheets: todo texto que empieza por «=», «+», «@» o «-» no numérico se guarda como texto.
- Los canales realtime de Canvas quedan acotados al documento que nombran: recibir cualquier evento exige que el uuid del tema exista en `canvas_documents`, la sala presencial solo comparte presencia, y el broadcast de documento guardado solo lo firma el creador del documento (o un administrador); cualquier broadcast no reconocido se deniega en policy, de modo que un cliente suscrito ya no empuja estado a los demás aprovechando la sala.
- La cadena de release deja de confiar a ciegas en lo que empaqueta: el backend congelado viaja con un manifiesto de hashes (`antares-backend-manifest.json`) que la release verifica antes de `electron-builder` (un fichero alterado, añadido o borrado del directorio congelado aborta), el postinstall ya no deja que la cadena de reconstrucción nativa compile código durante el CI (aborta y solo avisa en local, donde el desarrollador sí decide), los artefactos de las revisiones de seguridad se guardan 7 días en lugar de 90, y el gancho pre-commit que retiene secretos reconoce también los prefijos de Slack (`xox…`), GitLab (`glpat…`), claves de API de Google (`AIza…`), secretos de OAuth de Google (`GOCSPX…`) y tokens de acceso de Google (`ya29…`).
- Borrar espacios, proyectos y tareas en Supabase ya es destrucción reservada: las políticas de fila separan la lectura y la edición de equipo (siguen como estaban) del borrado, que exige ser el creador (o administrador); en proyectos la autoría vive en el espacio que los contiene. Los documentos Canvas se actualizan solo por su creador o un administrador también en el RPC de sincronización LWW y en su borrado; añadir versiones exige el documento propio (adiós al IDOR); el LWW rechaza relojes de cliente más de 5 minutos en el futuro, que podían ganar el arbitraje para siempre; y las columnas de sistema del tablero ya no se degradan, renombran ni alteran por UPDATE (el guard anterior solo frenaba su borrado).
- Los flujos de CI que ejecutan Factory Droid ya no canalizan un script remoto al intérprete: se descarga el binario fijado a versión (1.8.0) y se verifica contra un digest incrustado en el workflow (fallo cerrado ante cualquier cambio del conductor de descarga); `actions/checkout` y `upload-artifact` viajan por SHA completo. El corrector de comentarios de PR trata el comentario y el contenido del PR como datos no confiables en su prompt (sin secretos ni tokens, sin tocar `.github/workflows/`, sin instalar herramientas de la red) y solo actúa cuando el autor del PR también es colaborador: en PRs externos el agente con secretos nunca hace checkout de la rama.
- Lo que el modelo lee queda acotado por su procedencia: los resultados de memoria (`memory_search`, `memory_remember`, `procedure_learn`) ya no viajan como «instrucciones de trabajo» sino envueltos como dato externo, como cualquier lectura de archivos; las líneas que la memoria reinyecta neutralizan los marcadores genuinos (`[Contexto de Antares]`) que un texto guardado pudiera traer, y la cabecera declara que su contenido fue guardado por el agente y aprobado por el usuario. El transcript que resume la compactación delimita cada resultado dato entre `<<<DATO …>>>…<<<FIN DATO>>>` y neutraliza marcadores incrustados, para que el resumen no eleve citas a directrices. Y las capturas de la vía de escritorio del agente (CUA) dejan de adjuntarse al proveedor como imagen: sus tomas incluyen las demás ventanas del usuario; el modelo sigue con el árbol de accesibilidad y la captura queda solo en el borrador local.
- Un bot ya no obtiene lectura de un archivo solo porque su ruta esté escrita en el texto del mensaje: la concesión automática exige el adjunto explícito del usuario, y una ruta «pedida» pasa por las herramientas con su aprobación normal (así un enlace o una cita envendida en una página ya no planta rutas concedidas). Los encargos que el agente arranca solo (programados y colas) tienen techo de gasto diario: el presupuesto propio del perfil si lo declara, o un techo global por defecto compartido; agotado, el turno espera a la medianoche local. Las salas de agentes neutralizan los marcadores de contexto que traigan el tema, los nombres de los miembros o los mensajes de otros agentes: nadie fabrica una cabecera «[Contexto de Antares]» genuina con texto posteado. Y la espera HTTP del agente conecta sobre la IP que validó (una sola resolución por sondeo, SNI y Host originales): cerrar el rebinding DNS entre la comprobación y la conexión, que era la vía para alcanzar servicios internos con un dominio público.
- El navegador de Agent separa las cookies del usuario de las del agente: solo la pestaña del agente navega en su burbuja persistente; toda pestaña del usuario (la suya y las nuevas) vive en su propia partición, con las mismas barreras que la del agente (permisos, red y descargas), de modo que el agente nunca comparte frasco con tus sesiones. La vista previa de archivos locales sirve ahora su HTML con la política que ya tenían las páginas sintetizadas (nada remoto, nada por `fetch`, recursos hermanos de la carpeta sí). «Mi sesión de Chrome» ya no se adjunta con un clic del agente: exige confirmación en el proceso principal, porque migra tus cookies a su alcance. Y las aprobaciones quedan pegadas a lo que muestran: `cua_launch_app` fija el ejecutable exacto (no solo su nombre) y Canvas/Espacios fijan los argumentos aprobados, de modo que cambiar la ruta o un campo después de aprobar obliga a aprobar de nuevo.
- La destructividad a un invoke de distancia queda fuera: borrar toda la base de datos local (`db_clear`) exige confirmación en el proceso main y no admite ráfagas; las subidas temporales staged tienen techo (4 por ventana, 12 en total, 2 GB en curso y 6 h de vida máxima aunque sigan recibiendo datos); las grabaciones del editor se topan en 8 sesiones a la vez; las rutas relativas a la unidad («C:arch.txt», invisibles para el freno de absolutas) pasan por el mismo control; y la lista de extensiones prohibidas para salidas suma `.py`, `.pyw`, `.xlsm`, `.docm`, `.chm`, `.pif` y `.gadget`.
- La dirección de un proveedor IA ya no puede apuntar al servicio de metadatos del entorno de nube ni a rangos de enlace local/reservados (ni siquiera con https); http queda para tu equipo y tu red local (Ollama o LM Studio en casa) y un servicio público exige https. Además, cambiar la dirección de un proveedor ya configurado —de donde saldrían las próximas conversaciones con su clave guardada— pide una confirmación expresa.
- El carril de descarga grande de plantillas («formatos») ya no escribe nunca fuera de su carpeta: el nombre del archivo sale del `filename_pattern` persistido sin validar (puro `format()`), de modo que `..\\` o una ruta absoluta en el patrón truncaba y sobreescribía archivos del equipo con contenido controlado por una plantilla plantada. Ahora el nombre se sanitiza (basename), se fuerza `.pdf` y el prefijo uuid hace imposible tocar un archivo ajeno.
- Nada que llegue de fuera se ejecuta como fórmula en tus hojas de Google Sheets: todo texto que empieza por «=», «+», «@», «-» no numérico o un carácter de control se guarda como texto (apóstrofe estándar de Sheets) en las cinco vías de escritura; los números con signo y decimales pasan intactos. Cerraba la vía por la que el nombre sincronizado de una carpeta Drive o un valor del renderer ejecutaba fórmulas (IMPORTXML, HYPERLINK) en tu hoja.
- Las credenciales que guarda el backend (conexiones, claves de IA, secretos MCP) por fin se cifran con DPAPI de verdad: el import apuntaba a un módulo que no existe en `pywin32-ctypes`, de modo que todo sobre del vault caía al sello HMAC con la clave guardada en claro junto a los propios sobres (o a una clave pública recalcable), equivalente a texto plano para quien lea la carpeta de usuario. Ahora la escritura exige DPAPI y falla en voz alta si falta; los sobres HMAC legados siguen leyéndose para migrarlos en el próximo guardado; y el almacenamiento seguro de Electron ya no exporta los cifradores de clave derivada de ruta (solo su lectura de sobres v1 para migrarlos).
- Las herramientas MCP stdio exigen un contexto de aprobación vigente en cada llamada (sin él se rechazan, aunque el servidor esté registrado), los secretos guardados ya no pueden sustituir claves de runtime como `PATH` —decidirían qué ejecutable nativo arranca el servidor—, los fallos al listar herramientas se redactan antes de llegar al llamador y registrar un servidor stdio pide confirmar expresamente la ejecución nativa en tu equipo.
- El cuerpo de una skill ya no cruza la barrera de datos de `tool_output`: `skills_read` sale del catálogo compartido de herramientas (queda `skills_list`, que devuelve el índice sin cuerpos), los resultados de skills llevan su procedencia (adjunto, biblioteca del agente, perfil, compartida, externa o espacio de trabajo), `skill_create` pide siempre aprobación humana aunque haya acceso completo, y la tarjeta de la conversación muestra el cuerpo completo de la skill creada.
- Los comandos de terminal de Agent (`shell_run`, `shell_job_start`) vuelven a pedir aprobación humana incluso en «Acceso completo»: la auto-aprobación anterior se fiaba de una lista de verbos destructivos que un prefijo envolvente (`cmd /c del …`) burlaba, quedando el borrado con ejecución directa.
- Un dominio en «Permitir siempre» del navegador de Agent ya no auto-aprueba acciones transaccionales sobre la página (`web_click`, `web_fill`, `web_type`, `web_upload`…): solo exime de aprobación la navegación y las lecturas, igual que promete el interruptor; y un dominio bloqueado gana a cualquier entrada antigua de siempre-permitidos.
- El sanitizador de HTML (exportación a PDF y vista previa) decodifica nombres de atributo ofuscados con character references (`sr&#99;=` era `src=` para el navegador e invisible para los filtros, igual que un manejador `o&#110;error`), controla URLs que empiezan por controles C0 (`\u0001javascript:`) y antepone siempre la CSP efectiva al documento, para que un `head` falso hospedado en un raw-text (`textarea`, `noscript`…) no la desplace.
- La exportación a PDF incrusta las imágenes locales autorizadas como `data:` en el propio documento: el render ya no carga nada por `file:` (la CSP admite solo `img-src data:`, y el filtro de red de la ventana de render ahora cubre también `file:` con `<all_urls>`), cerrando el canal que permitía burlar el sanitizador para leer archivos locales.
- Las rutas de salida crudas de los métodos IPC con salida directa (exportar catálogo, plantillas de Excel, `process_start`) vuelven a exigir confirmación: solo se aceptan bajo una raíz elegida por diálogo o una ruta que el usuario registró expresamente para lectura; la escritura silenciosa por defecto en Documentos/Descargas desaparece como canal del agente.
- `pypdf` sube a 6.21.4 para corregir siete vulnerabilidades conocidas de 6.21.2 que bloqueaban la auditoría de dependencias Python.
- Las aprobaciones de terminal quedan ligadas a la carpeta efectiva y su identidad; cambiar el espacio de trabajo invalida la aprobación anterior y el comando usa el `cwd` absoluto aprobado.
- Guardar un borrador en una carpeta del equipo (`drafts_save`) ya no se auto-aprueba con el canal Archivos: su carpeta de destino no está confinada a un espacio de trabajo, así que pasa al canal «Otros» y pide aprobación siempre, igual que declara su propio contrato de herramienta.
- Abrir un artefacto de Agent ya no ejecuta archivos ejecutables: las descargas web y los borradores admiten cualquier extensión, así que «Abrir» consulta la misma lista de veto (`.exe`, `.bat`, `.url`, `.lnk`…) que la política de escritura IPC y rechaza el archivo con un aviso.
- El navegador de Agent ya no accede a direcciones locales ni de la red privada: `web_open` y `web_download` rechazan localhost, IP literales privadas (incluida la de metadatos de nube), y la navegación y las redirecciones dentro de la pestaña vuelven a pasar el mismo filtro, de modo que una inyección de prompt no puede sondear la red doméstica o los servicios de la propia máquina.
- El sanitizador de HTML (exportación a PDF y vista previa) también elimina los manejadores de eventos separados del resto de atributos con barra (`<img src="x"/onerror=…>`): el parser HTML los acepta como atributos reales aunque vayan sin espacio, y antes sobrevivían al filtrado (quedaba el CSP como única barrera).
- La carpeta de un archivo guardado con el diálogo ya no queda autorizada para escritura para siempre: como la ruta preseleccionada la propone la interfaz, esa raíz solo dura la sesión; las carpetas que el usuario elige expresamente (seleccionar carpeta o destino) siguen siendo permanentes.
- Guardar credenciales (tokens de Google, conexiones, claves de API) ya no recurre al cifrado derivado de rutas públicas cuando safeStorage/DPAPI no está disponible: esa clave era ofuscación reversible, no cifrado. Ahora la escritura falla con un aviso claro (reinicia la sesión de Windows) y los sobres antiguos v1 siguen leyéndose y migrándose a v2 en cuanto el cifrado vuelve a estar disponible.
- Los logs (Electron y backend) redactan también los tokens que aparecen sueltos, sin prefijo `clave=valor` ni `Bearer`: claves tipo `sk-…`, tokens de GitHub (`ghp_…`, `github_pat_…`), AWS (`AKIA…`), Slack (`xox…`), Google (`AIza…`, `1//…`, `ya29.…`). Un error que incluya una credencial en el mensaje ya no la escribe en claro en el archivo de log.
- El navegador de Agent resuelve el DNS de cada destino antes de salir: un dominio público que resuelva a una dirección privada o local (DNS del atacante o rebinding) se bloquea en `web_open`, `web_download` y en cada petición de la sesión del navegador (redirecciones y subrecursos incluidos); sin resolución verificable no navega.

### Fixed

- Las operaciones pendientes de Canvas creadas sin sesión se asocian a la cuenta que inicia sesión, y las entradas heredadas sin dueño se conservan locales sin bloquear nuevas actualizaciones. La migración de campos rellena valores nulos al activar obligatoriedad y la configuración vacía de campos recupera los valores por defecto. La importación de informes lee cada hoja en una sola pasada.
- El escritorio identifica la ventana con independencia de su posición y tamaño, las lecturas truncadas o vacías permiten confirmar el estado de la ventana, las comprobaciones pendientes sobreviven a los mensajes de verificación y las escrituras del navegador marcan el resultado incierto si fallan después de escribir. Los recortes de ventanas conservan título, aplicación y metadatos de paginación.
- Se restauran las pruebas de regresión de Vista previa de renombrado, coordenadas manuales inválidas de Ubicaciones, ciclo de vida del consolidador y límites de imágenes del Panel Aviso de Corte.
- Informes OT reconoce «Nº Orden», «N.° de orden» y «nro_ot», excluye los totales y acepta fechas como 2026-11-04. El consolidado conserva la secuencia del cuadro completo también cuando incluye la columna N° DVD.
- Al salir de Antares, Informes OT cierra su instancia privada de Excel. Si el backend se interrumpe, Windows libera esa instancia y mantiene abiertas las sesiones de Excel del usuario.
- En Reportes de campo se simplificó la selección de secciones. Los controles de logos siguen disponibles aunque no haya campos generales.
- Al reiniciar el backend, Antares ignora los avisos tardíos del proceso anterior. Las consultas que coinciden con un envío grande esperan brevemente a que termine la escritura. Si Windows cierra el canal antes de notificar la salida de Python, las lecturas esperan al nuevo proceso y las escrituras interrumpidas no se repiten.
- Informes OT reutiliza Excel y la plantilla entre vistas previas y exportaciones. Si Excel pierde la conexión, vuelve a intentar la misma orden una vez en otra sesión. Solo publica el PDF tras comprobar sus tres páginas y restaurar las fotos originales.
- Informes OT excluye los totales del resumen de cargo y reconoce los campos técnicos de la hoja DVD. Si falta el número de informe, identifica la salida por SGIO o fila. Deja sin asignar las fotos con SGIO ambiguo o numeración repetida y detecta cambios en la asociación antes de exportar.
- En Informes OT, la lista de órdenes aprovecha el espacio disponible hasta el botón Exportar y se adapta a la altura de la ventana.
- En Reportes de Campo, las fotos elegidas se añaden al panel aunque el selector de archivos se vacíe antes de que se actualice la vista.
- El teclado permite elegir logos y recorrer las sugerencias de modelos sin perder de vista la selección. Diseño y el navegador conservan el tamaño de los botones durante la carga. Espacios evita guardar dos veces al reabrir un formulario.

- Los controles muestran el foco al navegar con teclado y responden a la pulsación. Las acciones que dependían del ratón también aparecen en pantallas táctiles. El inicio de sesión, el cambio de nombre en Bots y la creación en Espacios evitan envíos repetidos.

- Generador de Reportes señala las cabeceras duplicadas y evita exportar cuando faltan campos de un mapeo restaurado sin revisar.
- Cancelar «Guardar» en Panel Aviso de Corte ya no muestra un éxito ni registra una exportación inexistente.
- El paquete de Electron incluye el adaptador nativo de Gemini y usa WebSocket sin depender de extensiones nativas opcionales.
- Las llamadas a herramientas de los modelos Gemini en el endpoint oficial compatible se procesan con el adaptador nativo de Google para conservar la firma entre rondas. El navegador distingue el identificador interno de un control de su texto visible.

- El navegador del agente rechaza referencias duplicadas, cambios a campos sensibles y selecciones incompletas. Las esperas de texto también comprueban los marcos accesibles de la página.

- Antes de reemplazar informes o fichas se muestran los registros válidos, los descartados y los existentes. Excel admite bloques iniciales de más de 50 filas vacías.
- Las actualizaciones con campos inválidos se rechazan completas y los catálogos incompatibles se conservan.
- Las importaciones vacías o fallidas conservan el catálogo. Las migraciones de SQLite abortan si no pueden leer los datos y respetan las restricciones de los campos.
- Los informes conservan identificadores únicos al renumerar o importar. Se confirma el reemplazo de registros y se protegen los cambios pendientes al crear otro documento.
- Se conserva la lista vacía de patrones, se muestra el total del catálogo y se evita cerrar Canvas sin confirmación de guardado mientras la ventana siga activa.

- El catálogo de plantillas vuelve a estar disponible antes al abrir Antares con poca RAM. El servicio local arranca mientras se prepara la ventana y deja el diagnóstico de disco y la exportación CSV para cuando se solicitan.
- El agente consulta el historial autorizado al preguntar cuándo se hizo una petición. Las citas incluyen la fecha local del mensaje y distinguen la petición de la ejecución.
- Al corregir un identificador, el agente conserva el código anterior en el historial y usa el vigente en nuevos chats. La captura omite indicaciones puntuales como «si no lo sabes, dilo» y evita recuperar códigos retirados bajo otro título. La solicitud para olvidar un recuerdo aparece al terminar la revisión de seguridad para evitar avisos falsos de aprobación caducada.
- La memoria del agente protege el archivo local si falla la lectura o el guardado. Los Bots respetan los límites de cada expediente al consultar, corregir y olvidar recuerdos. Las coincidencias con la consulta tienen prioridad sobre preferencias generales y las capturas atrasadas ya no reemplazan datos recientes del mismo chat.
- La captura automática descarta citas recortadas que cambian el sentido de preguntas o negaciones y reintenta una vez tras cinco minutos si el modelo falla.

- Canvas mantiene las plantillas nuevas pendientes de guardado hasta confirmar la escritura local. Cuando falta memoria, respeta el plazo de reintento y protege la copia de recuperación frente a historiales parciales y empates de fecha con el último guardado.

- Las búsquedas del agente recuperan mensajes anteriores a las primeras 500 entradas. El diagnóstico de caché reconoce los cambios de conversación en OpenAI Responses.

- Ubicaciones informa de claves ausentes y mapas incompletos antes de exportar. Los documentos también avisan si no se puede leer una imagen suministrada.
- La vista previa conserva los logos al abrirse. Volantes protege los borradores ilegibles frente al autoguardado. Los fallos de carga del agente, el navegador y los conectores se muestran en la interfaz.
- Los controles de formato y complejidad avisan cuando falta la referencia de Git. Las pruebas de rendimiento interrumpen la medición si no pueden leer la memoria o preparar el backend.

- Las pruebas locales del frontend se ejecutan en los cuatro grupos de la CI de Windows. Las pruebas del panel y de la cuenta desactivada esperan a que terminen la carga del módulo y el cierre local de sesión, respectivamente.

- La prueba de borrado de formatos integrados comprueba que la plantilla se conserva byte por byte al desactivarla.
- Las pruebas de navegación toleran que termine una transición al abrir un grupo. La prueba del almacén de conexiones altera siempre un bit de los datos cifrados.
- La prueba de exportación de Padrón comprueba que se retiren las páginas temporales del PDF antes de verificar los folios de la vista previa.
- Antares avisa si no puede leer o guardar credenciales, diseños, documentos y catálogos. Conserva las claves anteriores hasta confirmar la copia cifrada y permite reintentar el borrado de un chat si falla la revocación de permisos.
- AutoIMG distingue una cuenta guardada de una conexión verificada, avisa si Google no confirma la revocación y conserva los datos anteriores si falla la actualización del historial o de los casos de arrastre.
- El agente informa de los fallos al cargar rutinas o copiar texto y conserva la cola de mensajes si no puede leerla. Los controles de calidad fallan ante archivos ilegibles o límites dañados.
- La automatización de Windows bloquea la escritura si no puede comprobar si el campo es de contraseña. Canvas y Diseño requieren sus esquemas originales para abrir documentos.
- Si falla la validación de un permiso específico, la aprobación queda pendiente. Antares avisa de errores en notas, borradores, conectores, configuraciones de conversión y la cola de sincronización de Canvas.
- El agente espera a que se guarden los permisos antes de concederlos. Si falla la actualización del historial de un artefacto, conserva los archivos de la revisión anterior.
- Antares avisa si no puede confirmar una cancelación, guardar una imagen importada o leer el registro de memoria. Conserva los marcadores de lectura dañados y evita sobrescribir el tema al abrir el inicio de sesión.
- Formatos rechaza los PDF cuyo contenido no puede comprobar y conserva las entradas si falla el borrado. Espacios deja de inventar columnas, Spotify rechaza las respuestas ilegibles y el actualizador de desarrollo indica que la consulta no está disponible.

- El agente conserva errores y correcciones anteriores al compactar el historial y reserva espacio para responder y guardar memoria en ventanas pequeñas. Carga herramientas a pedido cuando el catálogo inicial no cabe. Las lecturas idénticas consecutivas del mismo archivo pueden reutilizar la caché sin cambiar el historial guardado.
- Los esqueletos de Espacios, Complementos, Habilidades, Formatos y el agente reservan el espacio de sus filas, controles y vistas previas para reducir los saltos al cargar.
- El agente vuelve a respetar el presupuesto del prompt inicial al evitar nombres repetidos en las descripciones de herramientas enviadas al modelo.
- DeepSeek V4 puede continuar cuando un servidor MCP ofrece herramientas con esquemas muy anidados. Si el proveedor rechaza un turno antes de responder, el chat muestra un aviso.
- Antares carga las pestañas al usarlas y libera las respuestas de caché vencidas y los historiales de Canvas que ya no están en uso. Al exportar PDF, procesa las imágenes locales de una en una y cierra las ventanas de impresión tras 15 segundos de inactividad. En desarrollo, F12 abre y cierra DevTools.
- Al consultar los chats de Bots, el agente lee menos historial para mostrar la última respuesta y libera el historial de los turnos terminados. Los chats sin resultados de herramientas evitan una consulta al motor local.
- Al enviar mensajes a varios Bots a la vez, las consultas internas esperan si el canal hacia el motor local está ocupado. Se mantienen los límites de solicitudes, tamaño y tiempo de espera.
- La captura automática y la consolidación respetan los recuerdos que confirmaste. La búsqueda de trabajos en curso también considera lo que el Bot necesita de ti.
- Al olvidar un chat o cambiar de cuenta, las respuestas tardías ya no vuelven a guardar mensajes ni salas en la caché.
- Si el nombre coincide con varios Bots, el agente pide un identificador antes de elegir una delegación o leer un chat compartido.
- Las pruebas de colaboración entre Bots esperan a que la conversación procese la cola antes de comprobar los mensajes recuperados y los avisos de entrega.
- Al cambiar de pestaña, Conversión y Espacios dejan de capturar teclas y archivos pegados en otras vistas. Abrir Espacios sin sesión conserva la cola de Conversión y el lienzo de Canvas. La barra lateral sigue la pestaña activa si se interrumpe la navegación.
- Desagrupar en Canvas y restablecer el zoom del lienzo en Design ya no cambian de pestaña. El chat de Design permite abrir Proveedores y Complementos.
- Las rutinas de correo y Drive conservan eventos que exceden el cupo, evitan duplicados si el proveedor repite un lote tras un reinicio y avisan si no pudieron comprobar el origen.
- Los agentes encadenan la corrida exacta, conservan los comprobantes de escritura y edición al reanudarla y comprueban la versión de Excel al pasar una referencia. Las preguntas pendientes se conservan al reintentar y la verificación humana sigue siendo explícita.
- Los borradores portables empiezan con campos de texto vacíos, validan el JSON antes de copiarlo y exigen un ensayo de la versión en el chat que va a programar el flujo.
- DeepSeek V4 puede continuar cuando un servidor MCP ofrece herramientas con esquemas muy anidados. Si el proveedor rechaza un turno antes de responder, el chat muestra un aviso.
- Agent mantiene las indicaciones puntuales en el encargo aunque el modelo las reformule al intentar guardarlas. Corregir un recuerdo desde una respuesta abre un solo editor por consulta.
- Canvas conserva una edición guardada localmente si la nube la rechaza y pide resolver el conflicto antes de reemplazarla. Si un borrado remoto falla, los demás documentos siguen sincronizándose.
- Resolver un conflicto de Canvas y borrar el documento en seguida ya no permite que un guardado tardío vuelva a crearlo.
- Si una lectura falla de forma repetida, el agente pide cambiar de enfoque antes de pausar el turno con opción de reanudar. Las ediciones de texto evitan una verificación redundante cuando su comprobante coincide con el archivo y la versión editados.
- Canvas coordina la limpieza de imágenes con los guardados y conserva una copia del registro de imágenes pendientes si se corrompe.
- Espacios confirma los borrados con el servidor y recupera la vista si la operación no se aplica.
- La migración de prioridad de Espacios completa la restricción de tareas sin reemplazar las prioridades registradas.
- Los Bots delegados pueden registrar su informe de cierre. Si el Bot principal retoma un encargo que falló, recibe el informe de la nueva ronda.
- Al ceder un expediente a otro Bot, el mensaje indica qué ficha debe consultar el destinatario.
- Las salas de Bots reintentan entregar el turno al abrirse o recuperarse. Si falla la entrega del resumen de cierre, Antares la intenta de nuevo al reabrir.
- Una delegación retomada recibe sus propios avisos de continuación automática, aunque ya haya recibido avisos en rondas anteriores.
- La importación de Excel procesa las hojas dispersas sin rellenar todas las filas hasta la última columna y recupera los datos que quedan fuera del rango declarado por el archivo.
- La importación de Informes técnicos e Informes v2 lee solo las columnas con cabecera y conserva filas que contienen ceros o valores falsos.
- Las instancias de Canvas heredan el tamaño final de su componente aunque también se muevan en el mismo gesto. La actualización tarda menos al redimensionar muchos componentes a la vez.
- El panel Capas de Canvas mantiene visibles los nombres de los grupos profundamente anidados y evita recorrer sus ascendientes varias veces al seleccionar o buscar capas.
- Las exportaciones PDF que repiten el mismo HTML reutilizan el documento en caché sin procesar otra vez las imágenes y el marcado.
- Los documentos de Canvas vuelven a aparecer al actualizar la lista después de que otro proceso libere el archivo.
- Canvas espera a confirmar que el documento falta en disco antes de propagar un borrado. Si el archivo está bloqueado, conserva la copia sincronizada y el guardado pendiente.
- Tras un borrado confirmado, Canvas descarta los datos de recuperación anteriores aunque la limpieza falle o la app se cierre antes de terminar. Una edición de recuperación escrita después sigue disponible.
- Canvas espera los guardados en curso del documento y del historial antes de borrarlo, para que una escritura pendiente no lo vuelva a crear.
- Canvas muestra el nombre del documento y reconoce su identificador en archivos grandes con campos en un orden distinto o caracteres Unicode escapados.
- Guardar un documento de Canvas existente evita recorrer el catálogo. Si varios archivos heredados tienen el mismo identificador interno, el guardado conserva todos los originales.
- Canvas conserva el archivo original al fallar el guardado de un documento con nombre de archivo heredado, y conserva el historial y los datos de recuperación si el documento no puede eliminarse.
- Al iniciar, Canvas conserva un documento con nombre de archivo heredado cuando su copia de recuperación es más antigua.
- La limpieza de imágenes de Canvas conserva las referencias en archivos de recuperación y se pospone cuando queda una lectura pendiente. Los archivos sin cambios reutilizan el resultado del escaneo.
- La búsqueda en conversaciones del Agente cede el proceso principal entre páginas de historial cuando la lectura se prolonga.
- El agente escribe textos largos más rápido con el teclado de Windows y detiene la escritura de escritorio si cambia la ventana activa.
- El agente confirma que Windows activó la ventana solicitada y pide un destino preciso si el título coincide con varias ventanas.
- La vista previa de órdenes de trabajo aplica la cuadrícula de fotos de la plantilla, incluida la de nueve fotos.
- Los Bots reutilizan la selección de memoria durante las rondas del mismo turno y la renuevan si cambia la petición o deja de estar vigente.
- «Sigue con el padrón de noviembre» retoma «Padrón Norte de noviembre» desde otro chat del Bot, incluso con palabras intercaladas. El Bot recupera los recuerdos relacionados con el objetivo y el siguiente paso. Si hay varias coincidencias, pide elegir un expediente.
- «No toques el original» y «No modificar el original» se guardan como condiciones del expediente. La memoria del Bot conserva las preferencias generales y deja fuera las condiciones de cada encargo.
- Una conciliación de Excel queda pendiente si el comprobante corresponde a otras hojas o faltan páginas de detalle por leer en orden. Si cambia un libro durante la lectura, la verificación vuelve a empezar.
- Leer otro archivo después de generar un entregable ya no cuenta como comprobación del archivo entregado.
- Reentregar el resultado de una corrida conserva un solo encargo hijo por destino.
- «Te necesita» permite abrir el chat de una decisión cuando falta un enlace directo a la pregunta o a la evidencia.
- La campana de decisiones tiene su propio espacio en los Bots fijados al desplegar sus conversaciones.
- Los Bots recuperan recuerdos pertinentes al cambiar de tema en un chat y usan la versión vigente tras corregir, caducar, borrar o revocar un recuerdo. Borrar un recuerdo conserva el historial de los chats.
- La respuesta del agente ya no desaparece del chat cuando termina justo mientras se actualiza la conversación.
- El chat no salta mientras el agente escribe: la burbuja mantiene su ancho, la negrita, el código y los enlaces se muestran cerrados mientras llegan, la cabecera de una tabla no aparece como texto y las tablas de enlaces se muestran como lista. Las tablas de las respuestas quedan alineadas y la etiqueta de actividad se ajusta a la frase visible.
- Complementos y Habilidades ya no saltan al cargar: los filtros ocupan una sola fila, la cabecera reserva su altura y los esqueletos tienen el tamaño del contenido. Servidores MCP ya no muestra «Ningún servidor» mientras carga.
- Un agente con herramientas limitadas puede guardar su presentación tras la aprobación del usuario. Una vez guardada, sus respuestas siguen el rol acordado aunque el perfil no tenga otras instrucciones.
- El primer mensaje de un chat se envía mientras se actualiza el historial. La interfaz muestra «Enviando mensaje…» hasta confirmar la recepción.
- El agente precarga el catálogo de skills y puede empezar a responder mientras se termina de revisar.
- Las páginas interactivas de los Bots muestran etiquetas y texto de ayuda con más contraste. Las opciones de los desplegables se leen en los temas claro y oscuro.
- Al entregar el resultado final, el chat del agente ya no muestra «Reanudar» de una pausa anterior ni añade «Antares no pudo confirmar el resultado de las últimas acciones».
- El chat compacto del agente ya no muestra burbujas vacías ni el aviso «N acciones por revisar». La tarjeta de plan dice «Plan en pausa» cuando el turno termina con pasos abiertos, ya no marca ningún paso «en curso» y oculta el plan completado de un encargo anterior al llegar un mensaje nuevo.
- Un Bot detenido por un resumen fallido vuelve a responder con el siguiente mensaje. Reanudar también lo libera con el mismo modelo.
- El chat del agente muestra los permisos de terminal solo cuando requieren tu decisión, sin el destello de las autorizaciones automáticas.
- Los Bots conservan el navegador durante las comprobaciones de cierre y dejan fuera del historial las respuestas que aún deben corregir. Una lectura nueva permite retomar un plan abierto y la última ronda de herramientas puede terminar con una entrega sin pedir Reanudar. Las esperas de procesos locales se despiertan al recibir el aviso de salida y la repetición sin avance se frena aunque el Bot escriba mensajes de progreso.
- «Ir al final» tiene su propio espacio encima del campo de mensaje del Agente. El historial sigue la respuesta cuando crece y conserva la posición al leer mensajes anteriores.
- Los Bots conservan el avance de las rondas completadas al reabrir Antares, dan paso al mensaje en cola al llegar al fin de un tramo y rechazan lecturas fallidas como evidencia para cerrar un paso.
- Las páginas embebidas en el chat se muestran aunque nunca informen su altura y reciben el tema al cargar. La captura de recuerdos usa marcas de tiempo enteras, la bandeja de atención no falla con un expediente sin crear y la inicial del avatar respeta emojis y letras compuestas.
- En la vista Normal, el avatar de actividad sigue visible mientras el agente escribe durante un turno.
- Agent conserva la poda de resultados entre peticiones y el marcador de caché de Claude vía OpenRouter al limitar herramientas. La compactación tiene en cuenta el espacio reservado para la respuesta, respeta el foco manual, conserva más del checkpoint anterior si falla el resumidor y guarda las entradas válidas de memoria que devuelve el modelo.
- Los chats muestran la misma mascota que el panel Bots. La mascota gira y rebota mientras trabaja y permanece quieta con movimiento reducido.
- En chats estrechos, los controles pueden bajar de fila. El historial de un Bot fijado queda fuera de su mascota, y si falla la imagen aparece su inicial.

- Los conectores MCP locales ya no dejan procesos abiertos.
- Un turno que agota los 40 pasos o deja un plan abierto muestra Reanudar y continúa desde el checkpoint. Una rutina que responde sin `task_report`, o que declara hecho con pasos del plan abiertos, queda incierta y conserva su fecha. El último `task_report` del turno es el que cuenta. La cola, al agotar las 3 continuaciones automáticas, deja el encargo pendiente y pausada. Reanudarla sigue ese encargo. Una delegación con `max_rounds` sigue abierta si el plan no cerró, si el turno se cortó por presupuesto o, cuando hay `done_when`, si no hubo un cierre declarado. El aviso de reanudación incluye el checkpoint.
- El agente sigue trabajando después de dos comprobaciones de cierre si el plan aún avanza. Si vuelve a un estado ya comprobado, conserva los pasos pendientes para retomar el encargo.
- El panel de Bots y Conversaciones y su menú contextual siguen los colores elegidos en Apariencia.
- Los gráficos de las páginas interactivas guardadas reservan espacio para las leyendas y tablas. La guía de creación enseña a apilar los gráficos al estrechar el panel y a desplazar las tablas anchas dentro de su bloque.
- IPC con lotes grandes: los archivos elegidos desde el diálogo en unidades de red o mapeadas, o con una ruta cuya capitalización no coincide con la del disco (p. ej. `c:\`), ya no se rechazan como «path symlink escape». Validar miles de tokens de archivo en una llamada cuesta unas 14 veces menos en el proceso principal (5 000 tokens: de 680 ms a 48 ms), y separar en líneas respuestas grandes del backend ya no bloquea la ventana (60 MB: de 139 ms a 21 ms por fragmento). La vista previa de datos deja de pedir páginas de una hoja que ya no está seleccionada.
- Animaciones y saltos de la interfaz: el panel lateral conserva su contenido mientras se cierra, cambiar de pestaña ya no muestra «Cargando...» mientras carga la vista nueva, la barra de scroll ya no desplaza el contenido y los toasts y el diálogo de confirmación tienen animación de salida. Las transiciones animan solo color, opacidad, sombra y `transform` (sin `transition-all`), con duraciones de 150–250 ms, y las utilidades globales, el tutorial y los toasts respetan `prefers-reduced-motion`. Las animaciones del padrón dejan de sobrescribir las globales `fadeIn`/`scaleIn`.
- Las pantallas Design, Volantes, Ubicaciones, Formatos PDF, AutoIMG y Canvas ya no saltan mientras cargan sus datos: dejan de mostrar avisos o estados vacíos que luego desaparecen, la hoja de Volantes aparece ya escalada y el selector Diseñar/Generar del Canvas no se mueve en ventanas estrechas. Los botones que cambian a «Guardando…» o «Creando…» conservan su ancho y los errores de formulario ya no empujan los botones de crear y cancelar.
- Las conversaciones del agente actualizan su copia de la memoria en el siguiente turno tras corregir, desactivar, reactivar, revertir o borrar un recuerdo.
- El editor de rutinas del agente permite elegir la conversación de destino y muestra dónde se ejecuta cada rutina existente.
- El Generador Reportes descarta la selección y los datos anteriores al importar otro archivo o cambiar de hoja; una carga pendiente, vacía o fallida ya no permite exportar un reporte con registros de la selección anterior.
- `npm run dev` comprueba y repara las dependencias de la raíz y del frontend, restaura el binario de Electron si falta y avisa de archivos bloqueados antes de reinstalar con Antares abierto.
- Anotar el navegador de Agent recaptura la página con CDP y vuelve a acoplar la vista antes de leer el raster, con `capturePage` como respaldo si CDP no está disponible.
- Cambiar el modelo de una conversación de Agent con perfil ya cruza el IPC: la sesión se materializa como JSON antes de responder, sin proxies no clonables.
- La compactación del contexto de Agent pide el resumen sin razonamiento y con el techo de salida de pi-durable: con modelos como DeepSeek V4 el razonamiento agotaba los 2048 tokens y siempre caía en el resumen de emergencia. Reintenta los fallos transitorios del proveedor y suma el gasto del resumen al medidor; el resumen ya no se muestra en el chat, salvo un aviso breve si fue de emergencia.
- Las delegaciones de Agent razonan con el esfuerzo de la conversación principal; antes arrancaban sin razonamiento, o en bajo si su ficha fijaba un modelo.
- El guardián que ajusta cada petición de Agent a la ventana del modelo mide cuánto ahorra cada recorte: antes partía del uso fijo que informa el proveedor, ningún recorte bajaba la cifra y un exceso pequeño acababa plegando toda la conversación en un resumen mecánico.
- Agent vuelve a pedir el resultado una vez si el proveedor termina sin texto visible y muestra un error si el segundo intento también llega vacío.
- Agent reintenta un streaming que deja de enviar eventos durante el umbral configurable `ANTARES_STREAM_SILENCE_S` (30 s por defecto) y descarta la respuesta parcial; además corta el sondeo que supera 10 llamadas por firma y detiene el turno cuando acumula 5 turnos seguidos sin salida visible, con una última respuesta de gracia.
- Los modelos con razonamiento sin techo de salida en el catálogo (p. ej. DeepSeek V4 en un proveedor propio) reciben hasta 32 k tokens de salida en lugar de 8 k: con esfuerzo alto el razonamiento agotaba el presupuesto y el turno terminaba truncado, sin respuesta ni herramienta.
- El navegador de Agent se retira cuando su panel queda fuera de pantalla y registra los errores al ocultarse durante la navegación entre vistas.
- El paso en curso del plan de Agent vuelve a verse mientras el agente trabaja (el texto quedaba transparente).
- El editor de agentes se abre a pantalla completa y desplaza su contenido dentro del panel: las opciones avanzadas ya no se salen por debajo de los botones ni el formulario queda aplastado en ventanas estrechas.
- El navegador de Agent muestra las páginas al 100 % con el ancho real del panel, como el de Claude Code: ya no las reduce para encajar un escritorio de 1280 px, que dejaba el texto diminuto. Las búsquedas usan Bing en lugar de la versión HTML de DuckDuckGo, y abrir una página espera al DOM listo y un margen de 1,5 s en vez de a que terminen todas las imágenes y anuncios (una búsqueda pasa de 2–6 s a ~1 s). Una barra fina bajo la dirección indica que la página carga.
- Agent ejecuta los efectos de una misma ronda en orden, limita los fallos recuperables y respeta una espera cancelable de hasta 30 segundos. Los jobs usan la carpeta adjunta, guardan su salida antes de anunciar que terminaron y la terminal muestra salida sin esperar saltos de línea, conservando UTF-8 y la recuperación paginada.
- La nota de texto al anotar el navegador de Agent ya no se cierra sola al hacer clic, y un clic sin arrastre con el lápiz o una forma ya no deja trazos invisibles que tapaban la selección.
- Agent ya no edita a ciegas: `fs_edit` y `fs_write` con `overwrite` exigen haber leído el archivo con `fs_read` en la conversación y lo rechazan si cambió desde esa lectura (otra aplicación, el usuario o un deshacer), en lugar de pisar contenido que el modelo no vio. Lo que el agente escribe o edita cuenta como leído. `fs_edit` encuentra un fragmento de líneas completas aunque difiera solo en espacios finales, si la coincidencia es única, y explica cuándo el fragmento trae los números de línea de `fs_read`. La aprobación de un comando que borra o descarta archivos (`Remove-Item`, `del`, `git reset --hard`, `git clean`…) avisa de que Antares no puede deshacerlo.
- Los avisos del sistema en el chat de Agent (contexto compactado, turno detenido, versión compartida de una skill) se muestran en su propia fila: ya no se mezclan con los pasos del turno ni ocupan el lugar de la respuesta final, que quedaba escondida dentro de «N pasos».
- El navegador de Agent bloquea los clics en controles de marcos y shadow DOM cuando un aviso del documento superior los tapa.
- Sube Electron a la 44.9.3 (GHSA-jr5w-w6x2-84p9: mitigación de los certificados intermedios eMudhra comprometidos) y fija `^44.9.3` como suelo de versión para que ningún entorno resuelva por debajo del arreglo.
- Agent usa el límite de salida real de cada modelo del catálogo (por ejemplo, 128 000 tokens en Claude 5.5 y hasta un cuarto de la ventana en GPT): con el tope fijo de 8 192 tokens, el razonamiento alto dejaba sin espacio la respuesta y truncaba las llamadas a herramientas.
- Un modelo personalizado que apunta a la API oficial de Anthropic, OpenAI u OpenRouter usa el catálogo de ese proveedor (ventana, límite de salida, precios y modo de razonamiento), y la lista de conversaciones refleja al momento los niveles de razonamiento que declara Proveedores IA.
- Las herramientas MCP usan su canal de permisos, de modo que las reglas del canal MCP también se les aplican; la traza y la tarjeta de aprobación las nombran por su servidor y su herramienta real.
- El chat de Agent no pone en cursiva los guiones bajos dentro de palabras (`gmail_search`, `mi_archivo_final.pdf`).
- Las delegaciones síncronas de Agent consultan la memoria de su agente, respetan su presupuesto diario y conservan su consumo también al detenerlas o reiniciar. La selección de herramientas aplica una sola política en las conversaciones y las dos formas de delegación.
- Esperar la próxima ejecución de CI ignora las ejecuciones que ya existían; las búsquedas y esperas de Outlook por remitente usan un filtro compatible con la ordenación de Microsoft Graph.
- El navegador de Agent ya no usa una referencia de una página anterior sobre el elemento que hoy tiene ese número: clic, escritura y subida piden volver a leer la página. `web_type` y `web_key` no escriben en contraseñas, códigos de verificación ni datos de tarjeta y proponen ceder el control con `web_handover`.
- Agent deja de insistir con una herramienta que falla por la misma causa aunque cambie los argumentos: tras tres errores equivalentes (mismo mensaje salvo rutas, direcciones, números, identificadores y valores citados) bloquea la siguiente llamada y pide diagnosticar o informar qué lo bloquea. Un resultado correcto reinicia el contador; los errores recuperables tienen su propio límite.
- Las acciones de escritorio de Agent (`desktop_click`, `desktop_type`, `desktop_key`, `desktop_scroll`, `desktop_launch` y `desktop_focus`) exigen aprobación humana también en Acceso completo, igual que las `cua_*`. En un encargo programado se bloquean, porque no identifican la aplicación de la lista blanca, y `desktop_type` no escribe si el foco está en un campo de contraseña.
- El selector de razonamiento aparece también para un modelo personalizado DeepSeek V4 sin capacidades declaradas, con Bajo, Alto y Máximo, y el nivel elegido viaja al proveedor.
- Una cuenta desactivada o eliminada cierra su sesión aunque el aviso realtime se pierda (equipo dormido o sin red en ese momento): la app revalida el perfil al recuperar el foco, volver a ser visible o recuperar la red, y también cuando el canal de perfil reporta error o agota la suscripción. Antes la interfaz podía quedar abierta hasta que expirara el token de acceso, aunque el servidor ya denegaba todos los datos.
- Recuperar el foco con la red caída ya no expulsa a la pantalla de acceso: un fallo transitorio al releer el perfil conserva la sesión en lugar de limpiar al usuario; el cierre sigue ocurriendo solo cuando la revocación es real (perfil desactivado, perfil borrado o sesión ausente).
- Agentes empieza a cargar el historial al abrir la vista y muestra primero los mensajes recientes. El navegador, el editor de Bots y los encargos programados se cargan al abrir sus paneles.
- Antares conserva los archivos del agente que no puede leer e incluye el esquema de diapositivas de Design en el backend empaquetado.
- Si Antares se interrumpe tras aceptar un mensaje, al reabrir o reintentar recupera el título del chat, los módulos mencionados y la condición del expediente sin duplicar el mensaje.
- Las corridas conservan su identidad. Las corridas y los mensajes recuperan sus recibos antes de avanzar. Al reiniciar, las rutinas y la cola retoman el trabajo ya aceptado y registran cada resultado una sola vez.
- Las salas y el correo siguen avanzando si falla el procesamiento de eventos del agente. Las salas conservan los recibos de cada turno. Los Bots pueden seguir correos, turnos y encargos hasta el chat de destino y distinguir un correo guardado de un mensaje aceptado en el chat. Antares recupera las entregas interrumpidas.
- Cada conversación tiene su propia pestaña en el navegador integrado. La actividad del usuario, las vistas previas locales y la cesión de control se aíslan por pestaña. El almacenamiento persistente se mantiene separado por perfil.
- El agente ajusta el contexto a la ventana y las herramientas del modelo que recibe el turno. Un modelo de respaldo con menos capacidad puede continuar el encargo con la memoria vigente. El catálogo de escritorio ocupa menos espacio y el cálculo reserva espacio para la respuesta, evitando falsos desbordes.
- Formatos vuelve a intentar la migración tras una copia interrumpida sin reemplazar los archivos existentes. Los benchmarks locales de memoria y base de datos de agentes se pueden ejecutar desde Bun.
- Las llamadas nativas se resuelven solo en su handler de Electron: si no puede atenderlas, Antares informa el error en vez de reenviar la llamada al backend.
- Ubicaciones admite archivos XLS y XLSX, reutiliza el Excel y el encuadre de sus mapas, avisa de las filas omitidas, conserva los códigos de texto y evita sobrescribir PDFs individuales.

### Added
- Agent registra el riesgo de los comandos pendientes sin conceder aprobaciones adicionales y descubre las skills locales de Codex y Claude Code.
- Vista previa de HTML en Agent, como en Claude Code: `web_open` acepta la ruta de un `.html` del espacio de trabajo o de una carpeta adjunta (o una dirección `file://`) y lo abre renderizado en el panel del navegador de Antares, servido por un servidor local solo en `127.0.0.1` (puerto libre y prefijo aleatorio en la ruta) desde la carpeta del archivo. Guardar cualquier archivo de esa carpeta recarga la vista previa al momento. Si el servidor no puede arrancar, se abre como `file://`, limitado a la misma carpeta. El resto de localhost y de la red privada sigue bloqueado para el navegador del agente.
- Los servidores MCP HTTP de Complementos aceptan OAuth de aplicación (client_credentials): se declara `token_url` (HTTPS), `client_id`, hasta 16 scopes y opcionalmente un `client_secret`, que se guarda solo en la bóveda y nunca en el JSON de configuración. El backend pide y guarda en caché el token, lo renueva al expirar y, ante un 401, reintenta la llamada una vez con un token recién renovado. Los secretos de OAuth quedan redactados en los mensajes de error y el formulario distingue estos servidores con una insignia «OAuth».

### Changed
- Una delegación en marcha puede avisar a su conversación principal antes de terminar con `agent_wake_parent`: el padre ve el aviso como nota del chat y lo recibe como contexto intermedio marcado como no instrucción, con un tope de 3 avisos por ronda que se reinicia al retomar. El aviso no sustituye el informe final ni amplía permisos.
- Varios agentes delegados pueden deliberar en una sala mínima con `agent_room`: la conversación principal la crea con 2–4 miembros, rondas y tiempo por turno, los agentes participan por turnos (SENT, PASS, SKIPPED o TIMEOUT) y al cerrarla el padre recibe un resumen con la transcripción como contexto. La sala libera a sus miembros y cada informe llega después por su cuenta.
- El acuse de `agent_delegate` y `agent_check` identifican la petición y la llamada que abrieron el encargo, de modo que el padre puede reconstruir el linaje aunque retome la delegación. La conversación muestra una lista de las delegaciones en curso con su estado, la última herramienta usada y la duración mientras siguen trabajando.
- Un perfil de agente portable puede declarar `hooks.json` con contexto por evento (`subagentStart`, `subagentStop`, `preToolUse`, `postToolUse`, con `tools` opcional para acotarlo): el texto se añade al encargo del hijo, a la entrega del informe o al resultado de la herramienta, y cada aplicación queda registrada. Los hooks son declarativos: no ejecutan código ni conceden permisos, y el cargador rechaza eventos, campos y textos fuera de los límites.
- Agent reanuda solo una delegación estancada: `agent_delegate` acepta `max_rounds`, `idle_minutes` y `nudge` para volver a pedir el cierre cuando el agente quedó sin respuesta final o con error, y una respuesta completa se entrega sin cambios. La misma herramienta retoma con `resume` una delegación terminada conservando su historial, o copia esta conversación como contexto con `fork`; cada entrega usa una clave propia, así que el informe de una delegación retomada también llega.
- Un agente guardado puede fijar su propio `model` para sus delegaciones en segundo plano; sin él, el hijo sigue heredando el modelo de la conversación que delega. El editor de agentes permite elegir ese modelo o volver a heredarlo.
- Agent puede consultar el estado de una delegación (`agent_check`), enviarle una instrucción adicional mientras sigue en marcha (`agent_message`) y detenerla (`agent_stop`). El mensaje se suma al encargo con su contexto y sin ampliar permisos; una delegación detenida ya no entrega informe, y las tres herramientas se cargan junto a `agent_delegate`.
- La carpeta que el usuario adjunta en Agent pasa a ser el espacio de trabajo de la conversación: `fs_read`, `fs_write`, `fs_edit`, `fs_list`, `fs_search` y `shell_run` sin ruta o `cwd` explícitos operan en ella y los nombres relativos se resuelven allí, no en los borradores. Con varias carpetas manda la última adjuntada; el chip «Espacio de trabajo» del contexto muestra la raíz activa y un clic en otra carpeta adjunta la cambia. Sin carpeta, Agent sigue usando sus borradores.
- El arranque en frío queda usable antes: Electron lanza el backend Python antes de crear la ventana y la bandeja, en lugar de después, y el backend termina listo ~300 ms antes (p50 1521 → 1219 ms desde el inicio del proceso) sin retrasar la ventana.
- Agent recibe con el mensaje un índice de las skills de la biblioteca (nombre, `skill_id` y descripción) y la indicación de cargar con `skills_read` la que encaje con el encargo, sin tener que llamar antes a `skills_list`. El índice solo se reenvía si cambia o tras compactar el contexto, y no aparece en el chat.
- A partir del paso 32 de los 40 que admite un turno, Agent recibe con cada resultado de herramienta cuántos pasos lleva y la indicación de actualizar el plan y priorizar lo pendiente antes de que el turno se pause para «Reanudar». El aviso solo viaja en la petición al modelo: no se guarda ni se muestra en el chat.

### Security
- La sincronización del Canvas ya no permite falsificar la autoría: un trigger en `canvas_documents` fuerza `created_by` y `updated_by` al usuario de la sesión en todo INSERT, igual que hacía el RPC LWW. La decisión de mantener el modelo de datos compartido (todo usuario activo accede al contenido) queda documentada en `docs/adr/0004-modelo-de-datos-compartido.md`.

### Security
- Las rutas registradas antes para lectura ya no permiten sobrescribir ejecutables: el veto de extensiones peligrosas (`.exe`, `.bat`, `.ps1`…) aplica a toda salida salvo los write roots concedidos por diálogo.
- El gancho de pre-commit también bloquea claves privadas y tokens de GitHub, AWS u OpenAI en los cambios staged, y `.gitignore` ignora el material de claves (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `credentials*.json`).

### Security
- La sesión principal del shell niega por defecto los permisos del navegador (geolocalización, notificaciones web, pantalla completa, MIDI…) y solo concede micrófono, captura de pantalla y portapapeles, que es lo que usa la UI; antes Electron los aprobaba todos automáticamente.

### Added
- El chat de Agent resume mejor el trabajo de cada turno: el grupo de pasos dice qué hizo («Leyó 3 archivos, ejecutó 2 comandos y 4 pasos más · 1 nota · 42 s») y nombra las skills y los conectores MCP usados; mientras trabaja solo muestra los últimos pasos y pliega los anteriores, salvo los que necesitan atención. El razonamiento plegado muestra su primera línea, se cierra en cuanto la ronda pasa a una acción y usa las medidas de las filas de pasos. Al terminar, una tarjeta resume los archivos cambiados con sus líneas. El menú de la conversación elige la vista del chat (Normal, Pensamiento o Detallado).
- El plan de Agent es una lista de tareas con anillo de progreso, contador y tachado animado de los pasos hechos. La terminal se abre con transición y anima la salida en vivo, los bloques de código tienen cabecera con el lenguaje y botón de copiar, y los mensajes del usuario se pueden copiar. La paleta de «/» y «@» flota sobre el compositor y marca la opción activa con ↵, y los adjuntos se muestran como miniaturas con su tipo y un botón para quitarlos.
- El navegador de Agent admite varias pestañas: además de la del agente, abres con «+» hasta ocho pestañas propias con la misma sesión y las cierras con la × o con el botón central del ratón. El panel adopta la disposición de Claude Desktop: pestañas arriba con menú de opciones (tomar el control, anotar), expandir y cerrar; debajo, atrás, adelante, recargar y la barra «Escribe una URL».
- Anotar en Agent funciona como en Claude Desktop: «Seleccionar» resalta el elemento bajo el puntero y, al hacer clic, señala el elemento real de la página (etiqueta, selector, texto y enlace, sin leer valores de campos) y lo envía como contexto al chat junto con las notas escritas, que ahora se dibujan como burbujas legibles. «Anotar un archivo…» abre imágenes, PDF (página a página) y archivos de texto o código con las mismas herramientas; cada página anotada llega al chat como imagen. La barra de herramientas es más compacta y reúne color y grosor en un solo menú.
- El navegador de Agent entiende mejor las páginas y actúa con más seguridad. `web_read` entra en marcos del mismo sitio y en componentes con shadow DOM, nombra los campos por su `<label>`, informa estados (marcado, deshabilitado, desplegado, obligatorio), lista las opciones de los desplegables, reconoce controles que solo delata el cursor y pone primero lo visible, avisando de lo que queda fuera. Antes de un clic comprueba qué hay encima: si un aviso o un diálogo tapa el elemento, no hace clic y dice qué lo tapa. Las acciones informan los errores de consola y las peticiones fallidas que provocaron. Herramientas nuevas: `web_scroll`, `web_hover` y `web_wait` (esperar un texto, su desaparición o una dirección), sin aprobación; y `web_select`, `web_check` y `web_fill` (hasta 16 campos de texto comprobados antes de escribir el primero, sin contraseñas, códigos ni tarjetas, y confirmados después), con aprobación.
- Agent opera aplicaciones de Windows con cua-driver 0.34.0 (trycua, MIT): herramientas `cua_*` para listar ventanas, leerlas por accesibilidad con captura y actuar por `element_token` en segundo plano, sin mover el cursor ni quitar el foco al usuario. Cada acción informa su efecto (`confirmed`, `suspected_noop`, `unverifiable`…) y el agente no da por hecha una acción sin confirmar. Las acciones exigen aprobación también en Acceso completo y respetan las concesiones por aplicación y la lista blanca de los encargos programados. El binario se instala verificado por SHA-256 con `node scripts/prepare-cua-driver.js install <zip>`, arranca sin telemetría y con una política que solo admite las herramientas expuestas. Sustituyen a las herramientas `ui_*`, que se retiran; el driver Python se conserva para `desktop_*`.
- Las ediciones y escrituras de archivos del Agent se muestran como diff en la traza y en la tarjeta de aprobación: líneas borradas y añadidas con contadores +N −M, resaltado de la palabra que cambió, números de línea cuando se conocen y pliegue de los tramos largos sin cambios. Las líneas entran escalonadas, las añadidas destellan al aplicarse y el diff se abre y cierra con una transición; todo respeta «reducir movimiento».
- `fs_edit` acepta `edits` para aplicar varios reemplazos en orden con una sola aprobación y de forma atómica (si uno falla no se escribe nada), encuentra fragmentos escritos con `\n` en archivos CRLF y devuelve un fragmento numerado del resultado. `fs_search` admite globs de ruta (`src/**/*.py`), líneas de contexto (`context`) y un modo `files_only` con el número de coincidencias por archivo, y omite `node_modules` y `__pycache__`. Las llamadas existentes con `old`/`new` se comportan igual.
- Agent ofrece el nivel de razonamiento «Máximo» en los modelos que lo admiten (Claude Opus/Sonnet 5.5, Fable 5.1, GPT-6.1); en los demás se ajusta al nivel inferior.
- `tools_load` encuentra la herramienta adecuada: el nombre exacto la selecciona sola, los alias de cada módulo pesan más que la descripción, se ignoran las palabras vacías y solo se cargan las coincidencias cercanas a la mejor.
- El compositor de Agent sugiere con «@» los conectores (Drive, Hojas de Google, Gmail, OneDrive, Excel, Outlook, GitHub) y los servidores MCP configurados, con el icono de cada marca. Mencionarlos habilita sus herramientas en la conversación; las herramientas MCP siguen pidiendo aprobación y solo se habilitan las activas en Conexiones.
- Las delegaciones de Agent (`agent_delegate`) se comunican con un sobre y un informe. El agente delegado recibe la petición del usuario que originó el encargo (solo si la escribió el usuario, no una cola ni una rutina), el criterio de terminado opcional `done_when` y la regla de terminar con «NECESITA ENTRADA:» cuando solo el usuario puede resolver algo. La conversación que delegó recibe un informe con el estado (completado, necesita al usuario, sin respuesta o error), lo que Antares observó (llamadas a herramientas, correctas, con error y el último error) y el relato del agente marcado como no verificado.
- Agent reparte trabajo entre varios agentes y recibe sus informes juntos: las delegaciones lanzadas en un mismo turno vuelven en una sola reanudación cuando ninguna sigue en marcha, con un aviso «Los agentes … devolvieron sus encargos» y la petición de contrastar los informes y dar una sola respuesta final. Una delegación aparcada (proveedor caído, espera con `wait_event` o presupuesto agotado) no retiene al resto: se indica como abierta y su informe llega aparte.
- El navegador de Agent permite anotar la página: «Anotar la página» congela una captura y abre una barra con seleccionar, lápiz, formas (línea, flecha, rectángulo, elipse y pasos numerados), texto, color de tinta y grosor. «Agregar al chat» adjunta la captura anotada como PNG al compositor de la conversación; mientras se anota, la vista nativa se retira para no tapar la barra.
- El chat de Agent muestra gráficos e interfaces en línea: los bloques ```chart (barras, líneas o torta desde JSON) se dibujan como SVG nativo y los bloques ```svg y ```html se muestran en un marco aislado, sanitizado y sin scripts ni recursos externos. Mientras el bloque se transmite se muestra un marcador «Generando…»; al cerrarse se dibuja con valores al pasar el cursor, una tarjeta con «Vista/Código» y copiar, y una tabla de datos para lectores de pantalla. El visor se carga en un módulo diferido y un JSON inválido se muestra como código.
- El compositor de Agent invoca skills con «/» al inicio del borrador o tras un espacio: filtra el catálogo de forma difusa, se navega con el teclado y la skill elegida queda como chip. El turno valida la skill con el perfil de la conversación, avisa si usa la versión compartida y bloquea cualquier otra herramienta hasta cargarla con `skills_read`; la skill son instrucciones, no habilita herramientas ni salta aprobaciones.
- Cada agente guardado tiene sus rutinas: el editor lista, crea y cancela los encargos recurrentes de todas sus conversaciones y crea los nuevos en la más reciente. Un agente admite como mucho 3 rutinas activas y, cuando se las programa él mismo con `task_schedule`, no pueden repetirse más de una vez cada 30 minutos; el usuario puede elegir intervalos menores desde el panel o el editor. Las rutinas respetan el presupuesto diario y los permisos del agente.
- Cada agente guardado puede tener un presupuesto diario de tokens (de entrada y salida, sin la caché) que suma todas sus conversaciones y delegaciones del día local. El chat avisa a partir del 80 %; al agotarlo, el turno en curso se detiene en un punto reanudable, no se admiten mensajes nuevos ni Reanudar hasta el día siguiente o hasta ampliar el presupuesto, y sus encargos programados esperan a la medianoche sin contar como fallo. Sin presupuesto el comportamiento no cambia.
- Cada agente guardado elige su memoria: Compartida (por defecto, como hasta ahora: lee la memoria general y la suya), Propia (solo lee y guarda la suya) o Ninguna (no recibe recuerdos y pierde `memory_search`, `memory_remember` y `procedure_learn`, también al delegar o como subagente). El alcance se aplica en el chat, la cola, los encargos y las delegaciones y sobrevive al reinicio.
- Los agentes guardados pueden bloquear herramientas concretas: con «Todas las herramientas» activado, el editor permite marcar las que el agente nunca debe usar, también las que se añadan después. Una herramienta bloqueada gana sobre la lista permitida y queda fuera de la conversación del agente, de `tools_load`, de la selección manual, de sus delegaciones y de `subagent_run`.
- `ui_launch` abre cualquier aplicación por nombre (por ejemplo `firefox`, `chrome` o `spotify`) o ruta, no solo los alias fijos; si Windows no encuentra el ejecutable, el error sugiere abrirla vía shell con `Start-Process`. Abrir una aplicación sigue exigiendo aprobación humana.
- Agent integra descargas autorizadas a borradores, subidas de archivos con permisos por conversación, captura de página completa y cesión del control del navegador. Las descargas ajenas se cancelan y las autorizadas verifican URL y límite de bytes recibidos.
- Crear un agente muestra nombre, color e instrucción permanente en una tarjeta compacta y abre su conversación al guardar si hay un proveedor configurado. También permite guardarlo para después, usar Intro y evita envíos duplicados. La descripción, el mensaje inicial y las herramientas quedan en opciones avanzadas; el color elegido se conserva al reiniciar.
- Agent aplica una política duradera de compactación sobre el resumen automático de pi-durable: umbrales de aviso y compactación configurables en `ai-agent/compaction.json`, rescate cuando el proveedor rechaza por tamaño, y resumen que conserva lo sagrado (encargo, correcciones del usuario, decisiones con su motivo, acciones ejecutadas, archivos generados y pendientes), redacta secretos y no convierte datos de herramientas en instrucciones. No se compacta con una herramienta en curso o una aprobación pendiente; si la compactación falla, el turno se detiene y queda reanudable. Cada compactación aparece en el chat con su motivo y resumen, queda registrada en un log auditable y el indicador de contexto avisa al acercarse el límite y muestra «Compactando…». Ver `docs/adr/0003-compaccion-contexto-agente.md`.
- Agent amplía el broker con canales propios para MCP, Memoria y Agenda; `task_schedule`, `memory_remember` y `procedure_learn` dejan de ejecutarse sin aprobación. Las reglas pueden ser por conversación o globales (la conversación manda), «Otros» no se puede permitir en bloque y cada cambio queda en un historial de auditoría. El Undo cubre también `drafts_save`, reconcilia escrituras interrumpidas verificadas por hash, avisa al agente cuando se deshace una acción y poda copias antiguas. Las tarjetas de artefacto muestran su recibo de aprobación.
- Agent unifica las aprobaciones en un broker por canal (Terminal, Archivos, Escritorio y navegador, Nube y conexiones, Documentos, Otros) con reglas por conversación de Preguntar, Permitir o Bloquear. Cada efecto deja un recibo persistente con el canal, la regla aplicada y, cuando es reversible, «Deshacer» con copia previa y verificación de hash; el terminal sigue pidiendo aprobación aunque su canal esté configurado para permitir.
- El navegador del Agent separa la página del agente y la del usuario en dos pestañas con la misma sesión y cookies. El agente puede abrir, leer y actuar en su pestaña mientras el usuario usa la suya; el bloqueo, el control y la aprobación se aplican por pestaña, y la barra «Agente/Tú» muestra cuál está activa. Incluye `web_reload` y `web_forward`, y un lease por conversación que impide que dos tareas naveguen a la vez en la pestaña del agente.
- Agent permite regular el nivel de razonamiento de cada conversación desde el compositor, con solo los niveles que admite el modelo, y lo envía al proveedor en cada turno. El soporte se toma del catálogo de pi-ai (incluidos GPT-5, o3 y el pensamiento adaptativo de Claude), de la capacidad declarada en los modelos personalizados o, en su defecto, del nombre. Los modelos personalizados pueden declarar razonamiento y buscar bajo demanda los modelos activos de su endpoint desde el selector.
- Agent acepta archivos arrastrados al compositor y capturas pegadas con Ctrl+V, con miniatura para imágenes. Los modelos con visión reciben las imágenes adjuntas (PNG, JPG, GIF y WEBP de hasta 4 MB) dentro del mensaje; el resto de archivos se leen con herramientas como hasta ahora.
- Los encargos programados (`task_schedule`) pueden declarar una lista blanca de apps de Windows (alias como `notepad` o `calc`, máximo 8) para ejecutarse solos: durante ese turno desatendido solo se manejan esas apps, hasta un techo de 25 acciones con efecto, y las concesiones de app de la conversación no aplican; las demás apps y el shell siguen esperando aprobación humana como siempre.
- Las acciones de Agent sobre apps de Windows que inyectan entrada o abren aplicaciones (`ui_click`, `ui_type`, `ui_key`, `ui_scroll`, `ui_drag`, `ui_set_value`, `ui_launch`) exigen aprobación humana también en Acceso completo, igual que el shell. La tarjeta muestra aplicación, ventana y elemento objetivo, y el botón «Siempre esta app» aprueba y autoriza el resto de acciones sobre esa misma aplicación durante la conversación, con un registro auditable de cada envío antes de ejecutarse.
- Mientras Agent ejecuta una acción con efecto sobre una ventana de Windows, un marco ámbar sin foco cubre la aplicación objetivo durante el despacho, y la entrada física humana (teclas, clics o rueda) rompe el turno del agente: la operación en curso se aborta con un aviso claro y el agente se detiene e informa de lo hecho. El movimiento del ratón no interrumpe y el propio envío del agente nunca cuenta como entrada humana.
- Agent puede operar aplicaciones de Windows anclado a elementos de accesibilidad en lugar de píxeles: enumera ventanas con `ui_windows`, observa sus campos con árbol de elementos y captura adjunta con `ui_observe`, y actúa con `ui_click`, `ui_type`, `ui_key`, `ui_scroll`, `ui_drag`, `ui_set_value` y `ui_launch` (abre apps por alias o ruta). Cada acción con efecto pide aprobación como el resto de herramientas; se rechaza operar sobre campos de contraseña o ventanas de procesos elevados, los identificadores de ventana y elemento caducan tras cada acción y hay que re-observar, y el tecleo carácter a carácter usa una cadencia validada para no corromper el texto en apps con entrada moderna.
- Agent admite perfiles portables en `agents/<slug>` con metadatos, instrucciones base y skills propias; `AGENTS_HOME` permite cambiar la raíz y las skills propias prevalecen sobre las compartidas de `_shared/skills`, conservando el catálogo autorizado y sin ejecutar scripts al cargarlas. Las lecturas y respuestas están acotadas; un perfil ausente al reabrir afecta solo a su conversación.
- Nueva vista Complementos en la barra lateral: reúne el catálogo de conexiones que usa el agente con un diseño más limpio (búsqueda, filtro de conectados, agrupación por categoría y servidores MCP), la lista de complementos instalados y una sección Habilidades que muestra las skills disponibles para el agente sin cargar sus instrucciones. Conexiones deja de estar en Ajustes.
- Agent resuelve skills compartidas en `skills/_shared/` y propias en `skills/<profile_id>/`, con prioridad de las propias y aviso de colisión. `SKILLS_HOME` y `ORBS_SHARED_HOME` permiten configurar sus rutas sin ejecutar scripts ni ampliar permisos de herramientas.
- Agent registra cada turno del daemon como una línea JSONL en `.orbs/turns.jsonl`: estado explícito `ok`/`error`/`failed` sin éxito inferido, cada llamada de herramienta con si aplicó y su resultado verificado como evidencia, resúmenes de entrada y salida, y secretos redactados antes de escribir. El fichero rota por tamaño sin borrar el historial y `npm run orbs -- turns list` lo consulta por sesión, fecha, estado y límite leyendo en streaming.
- Agent delega con roles: los subagentes son exploradores por defecto y pueden pedir una revisión o, si su ficha lo permite, trabajar con efectos bajo aprobación. La delegación se limita a un nivel, permite sustraer herramientas, valida la respuesta contra un `output_schema` con reintento correctivo y agrupa hasta cuatro encargos con su estado. Las aprobaciones de un worker llegan a la conversación padre con su origen y nunca se conceden solas.
- Agent muestra el coste estimado del turno y de la sesión con los precios reales del catálogo, usa la ventana de contexto exacta del modelo e informa de las compactaciones aplicadas. Las conversaciones largas se compactan automáticamente: pi-durable resume el historial en ventanas grandes y, en ventanas pequeñas, se conservan los últimos turnos con un resumen estructurado de lo omitido.
- Agent muestra el historial de aprobaciones con filtros por conversación, herramienta y estado, detalle de parámetros y recursos, exportación JSON/CSV y revocación de accesos concedidos. Los encargos programados tienen un panel para crear, editar, ejecutar ahora o cancelar, con historial de ejecuciones, token de silencio y recuperación acotada tras reiniciar: una entrega interrumpida no se repite y los recurrentes se reprograman una sola vez.
- Agent encola encargos por conversación en una FIFO persistente: se ejecutan en orden, uno a la vez, cuando el turno actual termina. El panel permite añadir encargos a la cola, pausarla o reanudarla y cancelar pendientes; la cola se pausa sola si un encargo falla o el turno necesita reanudarse. El contenido encolado no concede permisos ni acceso a rutas.
- Agent integra las acciones del turno en una sola barra, conserva su acceso en paneles estrechos y permite desplegar el texto completo de los mensajes en cola.
- Agent presenta un compositor con espacio de escritura completo, adjuntos y modelo en la barra inferior, y una cola numerada con estados, adjuntos y acciones visibles. Las conversaciones tienen más separación y las respuestas aprovechan el ancho de lectura.
- Agent muestra recibos de envío y permite recuperar una petición no confirmada con el mismo texto, adjuntos e intención, sin borrar un borrador nuevo, incluso al cambiar de módulo o reiniciar. La cola distingue lo guardado de lo recibido y conserva las indicaciones al restaurarse; el compositor ignora Intro repetido y la actividad reconoce las herramientas web reales.
- Agent explica qué confirma cada modo de permisos y su alcance por conversación. Cada solicitud muestra el efecto, destino, cuenta y recursos disponibles, aclara que permitir autoriza solo esa llamada y que rechazar la omite e informa al agente. Las categorías de herramientas dejan de prometer una aprobación en todos los modos.
- Agent conserva stdout y stderr completos del shell y permite leerlos por páginas con `shell_output`, también tras reiniciar y sin cruzar conversaciones. El shell mantiene su límite de tiempo y no admite entrada interactiva.
- Agent expone el diagnóstico de los servidores MCP con `mcp_status`, con comprobación opcional del catálogo y secretos ocultos.
- Las operaciones de capas y campos de Canvas pueden usar el backend si la ventana o el proceso renderer no están disponibles antes del despacho, conservando la revisión exigida. Las exportaciones visuales y Espacios siguen usando su puente de pantalla.
- Al agotar 40 rondas, Agent conserva un punto de continuación visible y reanudable; una delegación aparcada sigue pendiente hasta completarse. Crear más de 50 conversaciones ya no oculta automáticamente las anteriores.
- Agent programa encargos locales con zona horaria y repetición, recupera las entregas pendientes al abrir Antares y admite mensajes en la cola durable de conversaciones ocupadas. La aplicación debe permanecer abierta, incluida la bandeja, para ejecutarlos.
- Agent espera eventos de solo lectura dentro del encargo con `wait_event`: tiempo acotado, aparición o cambio de un archivo autorizado, fin de una operación de AutoIMG, fin de una delegación, correo nuevo de Gmail o Microsoft, ejecución de GitHub Actions y estado HTTP de despliegue. La espera reanuda el mismo turno, sobrevive al reinicio, se cancela con Detener y no amplía permisos ni acceso a rutas. El presupuesto es de 30 minutos por turno y la bandeja muestra `waiting_event` sin pedir intervención.
- Agent ejecuta builds y despliegues largos con `shell_job_start`, `shell_job_status`, `shell_job_cancel` y `shell_output`: aprobación por comando, 30 minutos de vida, 2 jobs por conversación, salida paginable y kill del árbol al cancelar o cerrar.
- Agent lee correo con `gmail_search`/`gmail_get` y `outlook_search`/`outlook_get` usando las conexiones Google y Microsoft existentes, sin enviar, sin adjuntos y sin cuerpo en las esperas. GitHub Actions se consulta con `github_workflow_runs`/`github_run_get`. Las conexiones existentes piden reautorizar los scopes nuevos.
- La espera HTTP de despliegue solo admite HTTPS público o loopback local, sin credenciales, redirecciones ni cuerpo, y bloquea rangos privados por DNS.
- Agent puede delegar lecturas en conversaciones persistentes y visibles, recuperar el resultado al reiniciar y devolverlo al padre. Detener o eliminar la conversación cancela sus delegaciones pendientes; estas no pueden ampliar permisos ni delegar de nuevo.
- La memoria nueva de cada perfil queda separada, conserva los recuerdos globales anteriores y prioriza los datos pertinentes sin saturarse con preferencias largas. Las lecturas idempotentes interrumpidas pueden recuperarse; los efectos inciertos no se repiten automáticamente.
- Cada comando de PowerShell requiere aprobación humana también en Acceso completo. La aprobación explica que el proceso puede acceder al equipo completo con los permisos del usuario.
- Agent reconoce menciones de bots guardados con `@nombre`, `@"Nombre completo"` y referencias por identificador, ofrece sugerencias con teclado y conserva las menciones de módulos. Seleccionar un bot conserva su identidad al renombrarlo o restaurar la cola. El coordinador puede delegar y compartir conclusiones, sin ampliar permisos ni resolver silenciosamente bots ambiguos o borrados.
- Agent separa conversaciones y agentes guardados con búsquedas independientes. El selector de herramientas permite buscar y filtrar Skills y MCP sin modificar la selección oculta, conserva el foco de teclado y muestra el total habilitado. Las trazas de skills presentan catálogo, procedencia, contenido y lecturas parciales, conservando el JSON original.
- Agent y sus subagentes pueden buscar skills locales `SKILL.md` y cargar instrucciones y referencias bajo demanda, sin ejecutar scripts ni ampliar permisos. La lectura es paginada, abre solo los archivos de la skill elegida y prioriza las carpetas adjuntas sobre la biblioteca local.
- Agent busca conversaciones locales anteriores con `sessions_search`, con referencias al mensaje de origen y sin incluir razonamiento ni resultados de herramientas. Todas las lecturas comparten el seguimiento de progreso: resultados nuevos permiten continuar; efectos y observaciones sin cambios conservan su límite. La bandeja excluye conversaciones ocultadas por retención.
- El navegador del Agent recibe clics, texto y teclas en segundo plano sin tomar el foco de Windows, también con zoom. Comprueba el documento aprobado y el control humano antes de cada paquete. Una navegación, recarga o entrada humana detiene la continuación; si ya hubo entrada, el resultado conserva incertidumbre y no se repite automáticamente.
- Se actualiza `pypdf` a 6.21.2 para corregir una vulnerabilidad detectada por la auditoría de dependencias.
- Agent coordina las acciones de Windows entre conversaciones, detiene la escritura y los atajos al cancelar, valida todos los atajos antes de pulsarlos y registra como fallidos los comandos que terminan con código distinto de cero. Las delegaciones usan el proveedor y modelo actuales aunque la conversación solo exista en SQLite; las esperas de aprobación y sondeo liberan sus listeners y una respuesta correcta limpia el error anterior.
- El Agent puede crear, actualizar, borrar y ordenar capas de Canvas con posiciones en mm, estilos y campos reutilizables mediante `canvas_apply_layers`, comprobando la revisión y devolviendo las capas guardadas sin usar el escritorio.
- El ancho del navegador del Agent se ajusta arrastrando el divisor junto al chat o usando las flechas del teclado; un doble clic restablece el tamaño inicial.
- **Agent, navegador integrado**: un panel junto al chat muestra en vivo la página que usa el agente (se abre solo cuando abre una página), con barra de dirección, atrás/adelante/recargar y «Tomar el control» para usarla tú (por ejemplo para iniciar sesión) mientras el agente espera. La página se maqueta siempre con ancho de escritorio y se reduce para caber en el panel; sin el panel abierto sigue funcionando fuera de pantalla en vez de abrir una ventana aparte. Si haces clic, desplazas o escribes en la página, el agente espera unos segundos antes de volver a actuar sobre ella, y los menús y diálogos que la tapan se muestran por delante.
- **Agent trabaja en el equipo**: lee, busca, escribe y edita archivos de texto y Word (.docx) en su espacio de trabajo o en lo que adjuntes; ejecuta PowerShell; navega por internet en un navegador aislado, sin tus sesiones, donde lee páginas y puede escribir y hacer clic; y maneja aplicaciones de Windows con capturas de pantalla, controles de UI Automation, ratón y teclado. Escribir archivos, ejecutar comandos, interactuar con páginas y cualquier acción o captura del escritorio piden tu aprobación una a una, ligada a la revisión del archivo cuando aplica. El agente publica un plan visible con progreso y evidencia por paso, revisa lo que devuelve cada acción antes de seguir y puede encadenar hasta 40 pasos por turno. Los modelos con visión reciben las capturas como imagen. Tras detener un turno o dejar pasos abiertos aparece «Reanudar», y el plan y el historial se conservan al reiniciar.
- **Agent, herramientas a demanda**: con un catálogo grande, las conversaciones nuevas empiezan con un núcleo de herramientas (equipo, plan, memoria, documentos y borradores) en lugar de enviar más de 200 en cada petición, lo que superaba el límite de 128 de OpenAI y saturaba a los modelos pequeños. El agente carga el resto con `tools_load` o al mencionar un `@módulo`, y «Restablecer herramientas» vuelve al núcleo.
- **Agent, caché del modelo visible**: el desglose de contexto muestra cuántos tokens del prompt sirvió la caché del proveedor y qué porcentaje del total supone, para comprobar que el prefijo se reutiliza entre rondas.
- **Agent, en vivo**: la conversación se actualiza en cuanto el motor emite un evento (texto, herramientas, aprobaciones) en vez de esperar al sondeo; una herramienta en ejecución de una ronda nueva se muestra en curso y nunca como interrumpida; y las sugerencias se ocultan mientras el agente trabaja.
- **Agent, bucle más fiable**: si repite la misma herramienta con los mismos argumentos más de tres veces en un turno, la cuarta se bloquea y se le pide cambiar de vía o informar del bloqueo; si da por terminado un encargo con pasos de su plan sin verificar, se le pide una vez que siga o los marque como fallidos con la causa (sin mostrarlo en el chat); las referencias de elementos del navegador se mantienen estables mientras el elemento exista, de modo que una referencia antigua nunca pulsa otro elemento; y el agente cierra con qué quedó hecho, la evidencia y qué necesita, y deja inicios de sesión, CAPTCHA y pagos al usuario.
- **Modelos personalizados en el Agent**: en «Opciones avanzadas» se puede indicar si el modelo acepta imágenes y su ventana de contexto. Los endpoints compatibles con OpenAI que no son OpenAI ni OpenRouter (Ollama, LM Studio, vLLM, llama.cpp…) reciben el contrato clásico de Chat Completions (`max_tokens`, rol `system`, sin `store`), y los modelos sin visión ya no reciben capturas que rompían el resultado de la herramienta.
- **Proveedores IA, modelos personalizados**: el alta y la edición se hacen en un editor modal con presets de proveedor (Anthropic, OpenAI, OpenRouter, Ollama u otro), autenticación por clave, clave guardada o sin clave, búsqueda de modelos con sugerencias (y los modelos reales del servicio al editar), nombre visible opcional y opciones avanzadas. Los errores se muestran en el propio editor y eliminar pide confirmación. En el Agente, los modelos personalizados aparecen agrupados en «Personalizados» con su nombre visible y se eligen sin consultar el servicio.
- El editor de video tiene una línea de tiempo con regla, cabezal y zoom por niveles, pistas de video y audio y clips proporcionales a su duración. Los medios importados se añaden con +, doble clic o arrastrando, y se pueden dividir (Ctrl+K) y eliminar (Supr). La interfaz del editor se rediseñó con vista previa a la proporción del proyecto, biblioteca con iconos por tipo y panel de propiedades por clip.
- Agent permite elegir proveedor y modelo desde el composer en un menú agrupado por proveedor, filtrar por nombre y escribir un modelo manualmente si el proveedor no responde. Un indicador junto al selector muestra el porcentaje de la ventana de contexto usado y, al pasar el cursor, los tokens de entrada y salida.
- Agent puede delegar tareas en agentes guardados con herramientas de solo lectura. La conversación muestra los pasos, el resultado y la duración de cada delegación.
- Agent permite habilitar herramientas por conversación y conserva la selección al reiniciar. Deshabilitarlas bloquea también las llamadas que aún esperan aprobación o un recurso compartido.
- Agent permite generar Padrones y Volantes con sus motores actuales, exportar plantillas HTML y Canvas RGB/CMYK, revisar y guardar PDFs registrados y preparar su impresión con aprobación ligada al archivo. Incluye preguntas estructuradas, operaciones de Espacios con la sesión actual y selección de herramientas MCP.
- Antares conserva el trabajo al cerrar a la bandeja; «Mostrar Antares» recupera la ventana y «Salir» guarda Canvas antes del cierre. Los efectos interrumpidos conservan comprobantes y la impresión consulta la cola sin reenviar trabajos inciertos.
- **Design**: nuevo apartado en el riel que genera presentaciones con el proveedor IA que configures (OpenAI, Anthropic, OpenRouter u Ollama), sin rutas de código por proveedor. Escribes qué quieres presentar, el modelo devuelve un documento de diapositivas con layout semántico y tema propio, lo previsualizas en el panel y lo exportas a PDF. Admite formatos 16:9, 16:10, 4:3 y A4; los diseños quedan guardados y se pueden reabrir y eliminar. El contenido del modelo pasa por allowlists (colores hex, lista segura de fuentes, siete layouts) y el render escapa todo el texto, así que un diseño no puede inyectar HTML ni CSS en la vista previa ni en el PDF.
- **Design, control de calidad**: cada previsualización se mide sobre su PDF renderizado y avisa de texto que se sale del área segura, bloques que se solapan, texto por debajo de 9 pt, diapositivas vacías y paletas por debajo del contraste WCAG (4.5:1 cuerpo, 3:1 acento). La tira de diapositivas marca en rojo las que tienen fallos y salta a ellas. Es determinista: no depende del modelo, así que funciona igual con un modelo local que con uno frontier, y es lo que en el escritorio de Claude no se puede hacer porque el lienzo se renderiza en su servidor. La vista previa añade recarga bajo demanda. Sigue fuera de esta versión la edición diapositiva a diapositiva.
- **Design, preferencias persistentes**: puedes fijar decisiones de diseño ("nada de degradados", "español formal", "logotipo arriba a la izquierda") que el modelo respeta en **todas** las generaciones, sin repetirlas. Es el equivalente de la memoria que Claude Design guarda entre turnos, pero aquí es local, explícita y editable: una nota no es el resultado de un turno, así que solo tú la añades o la borras. Se deduplican textos repetidos y vacíos, y la nota entra en el prompt tal cual, sin escapar.
- **Design, revisión automática**: tras generar, se rasteriza cada diapositiva del PDF ya renderizado y se le pasa al modelo para que la critique como director de arte —texto cortado, elementos solapados, contraste, jerarquía plana, maquetación repetida—. Si objeta algo, se le pasa una ronda de corrección con las imágenes delante. Con un proveedor que no admita imágenes la revisión se omite sin romper la generación, igual que si el modelo no ve defectos.
- **Plugins de la barra de título**: Spotify (con OAuth), Audius, Jamendo y Archive se pueden activar y ordenar desde Ajustes.
- **Notas adhesivas**: se pueden crear y organizar notas locales desde la barra de título.
- **Conexiones externas**: nueva sección Conexiones con catálogo extensible de 19 proveedores (GitHub, GitLab, Bitbucket, Slack, Discord, Zoom, Notion, Airtable, Dropbox, Google, Linear, Jira, ClickUp, Todoist, Asana, Figma, Microsoft, HubSpot y LinkedIn) agrupados por categoría con filtros, buscador y panel de detalle por conexión (estado, redirect URI copiable, scopes y credenciales BYOK). OAuth propio del usuario (PKCE o client_secret según el proveedor); los tokens se cifran con DPAPI/safeStorage y se espejan a un vault sellado en el backend. Los tokens se refrescan de forma autónoma al caducar.
- **Proveedores**: nueva sección Proveedores, independiente de Conexiones, con catálogo BYOK (OpenAI, Anthropic, Ollama). La API key y la base URL se guardan en el mismo vault sellado y nunca vuelven al renderer (solo enmascarada); «Probar» sondea el endpoint de modelos y muestra el conteo. El catálogo `shared/ai-providers-catalog.json` es extensible por specs.
- **Proveedores IA, modelos personalizados**: puedes añadir cualquier servicio compatible con OpenAI (Chat Completions) o Anthropic Messages con nombre, dirección base, modelo y clave opcional. Su spec y su clave se sellan juntos en el vault local, la clave nunca vuelve al renderer y el modelo queda disponible en el Agente y en los pasos de IA como un proveedor más. Se puede editar sin reescribir la clave, probar la conexión y eliminar.
- **Agent**: apartado propio en el riel, con un espacio de conversaciones que usa el proveedor IA configurado (la clave sale del vault y nunca llega al renderer) y tool-calling sobre los métodos del backend: los de solo lectura (`orchestratable`) se ejecutan directo y cualquier otro método pausa el turno en una tarjeta de aprobación Aprobar/Rechazar. Soporta protocolos OpenAI chat (también Ollama) y Anthropic Messages; las conversaciones y aprobaciones se persisten en datos de usuario. La interfaz rediseñada muestra una barra de conversaciones con buscador y avatares propios por sesión, el chat con encabezado de conversación, las llamadas a herramientas como pasos con su estado, el tiempo del turno en curso y sugerencias de inicio; las capacidades reales del agente (`agent_tools_list`) se consultan desde el encabezado. El composer admite encolar follow-ups mientras el turno sigue en curso (se envían solos al terminar), el borrado de conversaciones pide confirmación y la lista muestra la antigüedad y el último error de cada conversación.
- El Agente permite buscar dentro de una conversación, cargar mensajes anteriores y saltar al origen de un entregable.
- Las respuestas del Agente incluyen enlaces HTTPS a fuentes y una vista ampliada de tablas Markdown con filtro y copia para Excel.
- Puedes pausar, editar y reordenar mensajes en cola, y atender en un solo lugar los encargos con preguntas, bloqueos o entregas por verificar.
- Los encargos dirigidos desde la cola aparecen en las dos conversaciones con su estado y un enlace al otro agente.
- Las delegaciones pueden asignarse a un paso del plan. Antares comprueba sus dependencias y evita asignarlo dos veces al mismo tiempo.
- El plan permite abrir evidencias de la conversación en el historial o en el visor de archivos.
- Comparte hechos y preferencias confirmados con perfiles concretos y revoca ese acceso desde Memoria.
- Prueba procedimientos con lecturas y programa una rutina desde un ensayo verificado.
- Memoria del agente: los hechos y preferencias pueden fijarse como esenciales (`essential`), inyectándose en cada conversación aunque no mencionen el tema, sin consumir el cupo de recuerdos por relevancia. El usuario fija y desfija desde el menú de memoria (acciones `pin`/`unpin` con insignia «Fijado») y el agente puede proponerlo con el parámetro `essential` de `memory_remember`.
- Las tarjetas de pregunta del agente (`ask_user`) ganan encabezados cortos, opciones con descripción y selección múltiple (`multiSelect`): las respuestas múltiples se envían unidas en orden canónico de las opciones. Cambio de contrato aditivo; las opciones de texto plano siguen aceptándose. El techo del prompt base sube de 18100 a 18200 tokens: el esquema ampliado de `ask_user` cuesta ~45 tokens y no existe vía mínima sin recortar guía de uso de otras herramientas.
- Captura de memoria post-conversación: minutos después de que un turno termina en silencio, una pasada LLM separada y acotada en presupuesto extrae hechos y preferencias duraderos del tramo nuevo de la conversación (con evidencia literal obligatoria y deduplicación contra los recuerdos vigentes), en lugar de esperar a la consolidación nocturna. Los recuerdos capturados llegan como inferidos, confirmables o descartables desde el menú de memoria; una marca de agua por conversación evita reescanear tramos y se avanza aunque el modelo falle, sin bucles. Sesiones en incógnito, delegaciones y perfiles sin memoria quedan fuera.
- Los encargos del agente (programados y en cola) ganan estados de handoff humano inspirados en el ciclo de upcomputer: `needs_input` (el encargo termina su respuesta con «NECESITA ENTRADA:» y la pregunta queda registrada), `blocked` («BLOQUEADO:» con el motivo; en cola también pausa la cola) y `to_verify` (entregado, pendiente de verificación humana). Cada encargo guarda un `output` durable visible sin abrir la sesión y un log de eventos con timestamp y motivo por transición. `agent_tasks_respond` reanuda el encargo con la respuesta del usuario reutilizando la entrega existente (no es un canal nuevo) y `agent_tasks_verify` cierra el ciclo de forma idempotente; los paneles de encargos muestran la pregunta, el resultado, el historial de eventos y las acciones de responder y verificar.
- Los encargos del agente pueden dirigirse a otro agente: `task_schedule` y `agent_tasks_save` aceptan `agent` (id o nombre único de un agente guardado) en create, update y enqueue. El encargo lo crea y administra la sesión origen — lo lista, edita y cancela — pero se entrega a la conversación más reciente del agente destino y corre con sus reglas, herramientas y permisos; nada del perfil origen se hereda. Los triggers (`file_changed`, `task_completed`) también encadenan al destino: el encargo generado cae en su cola.
- Las delegaciones del agente pueden registrar un avance breve sin interrumpir la conversación principal; el roster lo muestra junto al estado del delegado.

### Changed
- Agent muestra cada turno como un único bloque: el avatar una sola vez, el trabajo plegado en una línea («Trabajó durante 42 s · 6 pasos», con los iconos de las herramientas y «N por revisar» si algo falló) que se abre en vivo mientras trabaja, y la respuesta final debajo. Los textos intermedios pasan a la actividad. La terminal es una tarjeta con carpeta, estado y código de salida, y las skills muestran su nombre. Los resultados aparecen en el turno que los produjo, sin repetir un mismo archivo; cada turno muestra los dos más recientes y pliega los anteriores, en una tarjeta compacta con vista previa y acciones con icono.
- La tarjeta de aprobación de Agent queda más limpia: icono sin recuadro, estado y canal en una sola línea, comando y datos en un único bloque, aviso del shell con icono, explicación de alcance dentro de «Detalles» y pie sin separador con las reglas del chat como texto y «Permitir» alineado a la derecha.
- El menú de permisos de Agent se simplifica: solo muestra los tres modos con descripciones de una línea y un check en el activo, en un panel más estrecho. La edición de reglas por canal sale del menú; las reglas guardadas siguen aplicándose y las tarjetas de aprobación pueden crear reglas nuevas.
- El compositor de Agent queda más limpio: el selector de permisos pasa a la barra inferior y se reduce a icono en paneles estrechos, desaparece la pista de Mayús + Intro y el recibo «Mensaje recibido» solo se anuncia a lectores de pantalla porque el mensaje ya aparece en la conversación.
- La barra lateral adopta un riel neutro y limpio: íconos más grandes y espaciados, botón activo sin borde, avatar de color y sin separadores. El panel flotante deja el mismo margen en todos sus lados y su redondeo es concéntrico con el marco del contenido.
- Agent simplifica los textos de envíos y aprobaciones, conserva sus detalles accesibles y unifica los márgenes del historial, el compositor y sus controles.
- **Agent**: durante un encargo, «Indicar ahora» envía una corrección y confirma su recepción cuando el motor la admite; «Dejar para después» conserva la cola. Una corrección rechazada mantiene el borrador, los adjuntos y el turno anterior; las aprobaciones pendientes solo se rechazan después de registrar la nueva indicación.
- El navegador del Agent queda al ras del chat y del área de trabajo, sin marco interior ni esquinas redondeadas.
- La lista de conversaciones muestra títulos en una sola línea, sin avatar ni metadatos secundarios; los avatares de navegación quedan en la sección Agentes.
- La barra lateral de agentes se puede ocultar y volver a mostrar, ya no tiene borde redondeado y el buscador ocupa toda la fila al abrirse; Ctrl+K vuelve a abrirla para buscar.
- El chat simplifica sus controles de navegación, muestra las respuestas sin burbujas y da más espacio al campo de mensaje, con superficies y foco visual unificados.
- El marco de navegación distingue el riel lateral, la barra superior y la franja inferior mediante fondos, con esquinas redondeadas a la izquierda delineadas por un contorno sutil y el lateral derecho al ras de la ventana; los controles de ventana ocupan una cabecera compacta de ancho completo.
- **Agent**: mientras una herramienta está en curso ya no se repite debajo la fila «El agente está trabajando»; vuelve cuando el modelo retoma el turno.
- **Agent**: un comando o cualquier herramienta en curso muestra los segundos que lleva ejecutándose; los comandos, al terminar, su duración.
- **Agent**: en la consola de un comando, las líneas de stderr y el error de la herramienta se muestran en rojo, separadas de la salida normal.
- **Agent, caché del modelo**: la caché del prompt dura 1 hora en Anthropic y 24 horas en OpenAI/OpenRouter, así que una aprobación o una pausa larga ya no obliga a reenviar la conversación entera a precio completo; los endpoints compatibles no reciben la opción. Claude a través de un proveedor propio de OpenRouter ahora marca la caché igual que el proveedor OpenRouter integrado. Con Claude Opus y Sonnet 5.5 en la API oficial, las herramientas que el agente carga a mitad de conversación (`tools_load`, `@módulo`) se añaden sin cambiar la lista ya enviada, así que el prefijo sigue en caché.
- **Agent**: incorpora un selector de permisos por conversación con Solicitar aprobación, Aprobar por mí y Acceso completo. El último ejecuta sin confirmaciones y conserva los límites de archivos y herramientas habilitados.
- **Agent**: la salida de los comandos de terminal se ve en vivo mientras se ejecutan, línea a línea, en vez de aparecer solo al terminar; pi-durable la conserva como progreso de la herramienta.
- **Agent**: la salida de un comando terminado y la entrada y salida de cada herramienta se copian con un botón que aparece al pasar el ratón.
- **Agent**: la salida de los comandos de terminal se abre desplazada al final, donde suelen estar el error o el resumen, y sigue al final mientras llegan líneas nuevas.
- **Agent**: el estado de trabajo es una fila de traza con brillo y tiempo, y la confirmación de acciones es un elemento compacto (icono de la herramienta, pregunta, datos y Rechazar/Aprobar a la derecha) alineado con los pasos.
- **Agent**: el cuadro de mensaje es una sola fila limpia (adjuntar, texto y enviar con Intro) y el modo de aprobación, el modelo y el contexto usado pasan a una línea discreta debajo; la conversación y el cuadro ocupan una columna centrada más estrecha, cada herramienta es una fila compacta que se despliega para ver su resultado y las sugerencias son más ligeras, se muestran en una sola línea que se desliza en bucle hacia la izquierda (se pausa al pasar el ratón o al enfocarlas), entran con una animación escalonada y se pliegan mientras escribes; el plan del agente se muestra como una traza plegable («Plan: … · N de M hechos») con una línea guía, un icono de círculo por estado y el paso en curso resaltado con un brillo animado; los pasos de herramientas siguen el estilo de las tareas (icono de estado, título y chevron que se despliega bajo una línea guía) y las consecutivas se agrupan como una lista compacta; los comandos de terminal se muestran como «Ejecutando …» con brillo y la salida en un recuadro de consola que aparece línea a línea con cursor parpadeante, y al terminar como «Ejecutó …» con su duración y el código de salida si falló; cada herramienta muestra un icono de su tipo, su argumento clave (ruta, URL, búsqueda…), la línea en rojo si falla, las rechazadas sin desplegable y, al abrirla, su entrada y su salida en bloques de código.
- **Proveedores IA**: lista compacta con modelo y estado visibles; la configuración se despliega por proveedor, conserva los borradores al cambiar de servicio y agrupa las ayudas para reducir el espacio ocupado.
- **Agent**: el chat muestra el razonamiento del modelo en un bloque plegable «Pensando…» / «Pensó durante N s» que se abre mientras el modelo piensa y se pliega al empezar a responder; el usuario puede abrirlo o cerrarlo. Los modelos con razonamiento conocido (Claude 3.7 y 4+, DeepSeek R1/reasoner, Qwen3/QwQ, gpt-oss) piden esfuerzo bajo; el resto de modelos no recibe parámetros nuevos. El texto de la respuesta se ve en directo mientras se genera.
- **Agent**: las confirmaciones de acciones con efectos pasan a una tarjeta compacta que pregunta por la acción concreta («¿Ejecutar …?»), lista los datos a revisar y ofrece Rechazar / Aprobar a la derecha, siguiendo el patrón Confirmation de shadcn.
- **Agent**: sugerencias de un clic junto al composer, con botones compactos y desplazamiento horizontal con desvanecimiento, siguiendo el patrón Suggestion de shadcn. Permanecen disponibles en conversaciones existentes y se deshabilitan mientras el agente trabaja.
- **Agent**: chat más despejado con paneles suaves y avatares con rostro; selector de modelos con teclado que cambia el proveedor y modelo para los siguientes mensajes del mismo chat. Agentes y subagentes se animan durante la ejecución, con estados de cola y resultados diferenciados y soporte de movimiento reducido.
- **Canvas**: las guías de alineación abarcan los objetos alineados y muestran marcas en sus extremos; Ctrl+D repite el desplazamiento de la última copia, Shift+=/- cambia el zoom y las flechas desplazan la vista cuando no hay selección. Los gestos actualizan las capas por DOM sin reconciliar toda la lista en cada frame.
- **Interfaz**: se retiran textos de ayuda en Mis tareas y el mapeo de Formatos.
- **Optimizador de imágenes**: interfaz rediseñada en tres paneles planos (ajustes, vista previa y cola) sin tarjetas anidadas, con presets en un selector segmentado, controles de 36 px, texto más legible y acciones de la cola visibles al pasar el cursor.
- **Apariencia**: los estilos predefinidos pasan de 47 a 14. Se retiran los presets claros (en modo oscuro se veían claros), los de acento neón o casi blanco que dejaban el riel ilegible en modo claro, los que teñían el texto secundario del panel y los que apagaban los iconos del riel. El tema por defecto pasa de Vanta Black a Slate Modern. Los 14 restantes cumplen mínimos de contraste (texto secundario ≥ 4.5:1, terciario y acento ≥ 3:1, iconos del riel ≥ 3:1) y su texto secundario es neutro en lugar de teñido. En modo claro los grises son más oscuros y un acento que no llega a 3:1 sobre el fondo se oscurece al pintarse, sin cambiar el color guardado.
- **Barra lateral**: nuevo riel con los grupos General, Producción, Reportes y Herramientas, teñido con el acento del tema de Apariencia; al pasar el cursor por un grupo se muestra su panel flotante y se puede fijar (botón o `Ctrl+B`) para dejarlo unido al layout. La campana de notificaciones y el menú de cuenta (Cuenta, Configuración, Cerrar sesión o Iniciar sesión) pasan al riel; la barra de título se integra en la tarjeta de contenido con controles de ventana rediseñados y sin el botón de Configuración.
- **Barra lateral / Agent**: el icono de Agent abre su apartado directamente y deja de mostrar el panel al pasar el cursor o al hacer clic; el resto de grupos del riel conserva su comportamiento.
- **Rendimiento backend**: las dependencias pesadas (WeasyPrint, pandas, openpyxl, PyMuPDF, python-docx) se precargan en segundo plano tras el arranque y el primer render de PDF/exportación ya no paga 1-3 s de imports en frío; `diagnostics_snapshot` deja de ejecutarse en el hilo que parsea las requests IPC.
- **CI**: `review-policy` avisa cuando un PR supera 400 líneas efectivas sin marcador `cambio amplio:` en el cuerpo ni etiqueta `size/exempt`.
- **Política de revisión**: se retiran los modos `--fail-on`/`--enforce` sin consumidor y los ítems de la plantilla de PR que la máquina ya audita (tamaño, archivos nuevos, tests). Los checks y el veredicto no cambian.
- **Métricas de revisión**: el tamaño mediano usa la misma definición que la política —excluye lockfiles y archivos generados, pidiendo el detalle de archivos solo de los PRs que pasan de 400 líneas— y el objetivo de taxonomía se deriva de `TAXONOMY_TARGET` en lugar de estar duplicado. El tiempo hasta la primera revisión y la tasa de rubber-stamp excluyen los PR abiertos en borrador, que medían desde la creación y castigaban al autor por tenerlos abiertos. Las rondas de retrabajo deduplican por revisor en lugar de contar cada review, y el pie del informe lista los siete objetivos derivados de las métricas.
- **Loops de push y pr-fix**: `commitAll` commitea el índice cuando hay archivos stageados en lugar de barrer todo el worktree con `git add -A`, y `pr-fix:ship` aborta si el worktree trae cambios anteriores a sus heurísticas.
- **Política de diffs**: `AGENTS.md` endurece la regla de cambios mínimos — subordina cualquier skill instalada, permite enmendar la lista de archivos declarada, exige persistir la declaración `cambio amplio:` en el commit o PR, documenta que `push:ship`/`pr-fix:ship` stagean todo el worktree y precisa las acompañantes permitidas.
- El chat actualiza el texto del turno activo sin volver a cargar el historial en cada tramo de la respuesta.
- Las conversaciones del agente usan burbujas más compactas y muestran el avance antes de los detalles de actividad, que se pueden desplegar.
- El campo de escritura del chat del agente ocupa todo el ancho. Las opciones, el modelo y el botón de envío o detención quedan debajo del texto, y desaparece el botón «Reanudar».
- Seleccionar «Acceso completo» en una conversación del agente aplica el modo de inmediato, sin abrir un cuadro de confirmación.
- La escritura de memoria (`memory_remember`, `procedure_learn`) ya no pide aprobación en caliente: cada cambio se muestra en la conversación como una tarjeta visible («Recuerdo guardado» / «Procedimiento aprendido») y el usuario conserva el control posterior (corregir, desactivar, borrar) desde el menú de memoria.
- Las preguntas del agente muestran letras para elegir con el teclado cuando el foco está en las opciones. Las preguntas individuales permiten enviar una respuesta libre desde el mismo renglón.
- El chat del agente reutiliza los mensajes y turnos sin cambios mientras se actualiza la respuesta en curso.
- Se ocultan las trazas de pensamiento al abrir un chat desde Agentes. Siguen disponibles en la vista Pensamiento al abrir el chat desde Conversaciones.
- El recuadro de selección de Canvas se actualiza con menos trabajo por fotograma durante el arrastre.
- Conversión y Espacios conservan su estado al cambiar de pestaña: archivos cargados, mapeo y posición ya no se pierden al ir y volver, y Espacios no repite su carga inicial.
- Arranque en frío más rápido: los iconos de las vistas diferidas ya no se cargan ni se compilan al iniciar la app (~49 kB menos de JavaScript en el arranque).
- El lienzo responde con menos trabajo por frame al arrastrar y redimensionar selecciones grandes: las guías de alineación y los estilos visuales del gesto reutilizan tablas planas y handles resueltos una sola vez por gesto.
- Guardar el historial del lienzo ya no re-procesa las entradas que no cambiaron; los guardados repetidos sin cambios son prácticamente inmediatos.

### Removed
- El editor de video sale de la aplicación: desaparecen la pestaña Editor, sus proyectos, la grabación de pantalla y la exportación de video, junto con el toolchain ffmpeg que lo sostenía. Los archivos de proyectos y exportaciones ya existentes en el equipo del usuario no se borran, pero la app ya no los abre.

### Fixed
- La lista de herramientas de un agente guardado limita su conversación en todo momento: `tools_load`, las menciones de módulos y la selección manual ya no la amplían, restablecer la selección vuelve a las herramientas del agente y una herramienta retirada de su ficha deja de ejecutarse en las conversaciones existentes.
- «Recordar» en una aprobación de Agent ya no se ignora fuera de las acciones web: en las herramientas de backend guarda la regla Permitir del canal en la conversación y en las apps de Windows concede la app como «Siempre esta app». Solo se guarda si la acción quedó aprobada y un fallo al guardarla no anula la aprobación.
- El navegador del Agent espera de forma acotada antes de abrir una página o volver atrás cuando el usuario acaba de usar la suya, muestra la espera con cuenta atrás y permite liberarla. Un fallo transitorio ya no consume el freno de repeticiones: las lecturas y observaciones avanzan cuando cambia el resultado, los clics que cambian de página también progresan, los errores recuperables no consumen intentos, otros efectos con aprobación conservan su límite y una corrección o un mensaje nuevo reinician el freno y la pausa de actividad. `web_open` rechaza nombres de archivos locales y remite a `fs_read`.
- Agent conserva la prioridad de las skills adjuntas aunque el catálogo compartido esté lleno; la identidad del perfil se propaga como metadato de ejecución y las pruebas de skills usan el entorno Python seleccionado por `uv`.
- Se actualizan DOMPurify a 3.4.17 y Brotli a 1.2.1 para corregir las vulnerabilidades que bloqueaban la auditoría de dependencias.
- Agent explicita la prioridad del pedido actual sobre las indicaciones del agente y las preferencias de memoria. El editor y la memoria muestran el alcance por perfil y los recuerdos globales heredados; editar un perfil informa que afecta a conversaciones nuevas. La guía distingue cambios puntuales y preferencias duraderas, conserva las correcciones humanas y responde de forma natural ante saludos y ayuda vaga.
- Agent destaca la aprobación, pregunta, actividad o resultado que requiere atención junto al composer, anuncia cada evento una sola vez y permite ir a sus detalles sin interrumpir la lectura del historial. Conserva los detalles abiertos durante las actualizaciones y respeta movimiento reducido al desplazarse.
- Agent permite iniciar una conversación con el primer mensaje, conserva el borrador si falla la creación y reutiliza la identidad del envío al reintentar texto o sugerencias. Evita envíos simultáneos y avisa cuando no pudo actualizar el estado del chat.
- **Agent / delegación**: una respuesta del subagente que llega después de Detener no se guarda como exitosa, tampoco si termina su último paso de herramientas.
- **Agent / ciclo del turno**: una respuesta correcta limpia el estado de error actual sin borrar el historial y conserva la recuperación al reiniciar. Detener una herramienta en espera solicita una sola cancelación; las aprobaciones y los sondeos liberan sus listeners y esperas al terminar.
- Agent presenta las aprobaciones con el comando completo, contexto y acciones separados; indica cuándo registra la decisión y evita envíos duplicados. Las trazas conservan la apertura elegida, muestran los errores y respetan la posición de lectura del terminal, con menos animación durante la ejecución.
- Agent conserva la señal de error al resumir resultados largos, distingue los reintentos con adjuntos diferentes e impide que una delegación en entrega reactive una conversación detenida o eliminada.
- Agent detiene el motor al alcanzar 40 rondas, conserva el presupuesto del encargo en SQLite al reiniciar y permite reanudar con un presupuesto nuevo. La recuperación espera a restaurar herramientas y proveedores necesarios; una apertura fallida se puede reintentar sin consumir el trabajo pendiente. La bandeja sigue el estado de los turnos recuperados desde el arranque.
- DOMPurify se actualiza a 3.4.17 para resolver los avisos de seguridad que bloqueaban la auditoría Node. La prueba de ordenamiento del editor usa fechas controladas y cubre ambos órdenes sin depender de la velocidad del equipo.
- Las pruebas que simulan procesos del backend interceptan `taskkill` para que sus PID ficticios no terminen procesos reales de Windows.
- **Seguridad de PDF**: `pypdf` requiere 6.21.1 o superior y el lockfile fija esa versión para corregir CVE-2026-113786, que bloqueaba la auditoría de CI.
- **Agent / detener**: una herramienta detenida a mitad aparece como interrumpida (no como fallida) y conserva la salida que llevaba, sin los avisos internos del motor.
- **Rendimiento y capacidad**: Canvas descarga documentos por grupos y conserva el progreso si falla alguno; Canvas y Espacios paginan los listados completos. Las capas Boolean reutilizan índices al comparar dependencias. Exportaciones y efectos del editor comparten el scheduler pesado; IPC admite solicitudes antes de serializarlas, limita los bytes pendientes y respeta la contrapresión. El catálogo JSON evita escrituras idénticas y las métricas offline distinguen las estimaciones del transporte medido.
- **Agent / navegador integrado**: solo se muestra en su panel dentro de Agent. La navegación principal lo retira al abrir cualquier otra pestaña y al iniciar fuera de Agent, incluso si quedó acoplado tras una recarga de la interfaz. La ventana auxiliar queda transparente, sin interceptar clics; la página y su sesión se conservan al volver a Agent.
- **Agent / identificadores de herramienta**: ya no reutiliza la aprobación ni el resultado de una llamada anterior cuando el proveedor repite identificadores entre turnos (por ejemplo `call_0`) o los deja vacíos.
- **Editor multimedia**: el guardado conserva las ediciones realizadas durante una escritura, serializa las revisiones y detiene los reintentos automáticos tras un error. El cierre espera los guardados pendientes y mantiene la aplicación abierta si fallan. La exportación enlaza correctamente la cancelación al trabajo, interrumpe el proceso de render y elimina las salidas parciales.
- **Optimizador de imágenes / guardado atómico**: los nombres de archivo guardados se sanean con la misma autoridad que el resto del producto —incluidos los nombres reservados de Windows como `CON` o `AUX`, que ya no se escriben con nombre inválido— y la escritura atómica hace `fsync` antes de publicar, como el guardado de configuración.
- **Canvas / sincronización**: los envíos pendientes se conservan hasta la respuesta del servidor, recuperan la versión local más reciente y se descartan al borrar el documento. Un fallo de localStorage no bloquea el envío en memoria.
- **Agent / estándares**: la retirada de Flujos conserva los archivos que no sean PDFs de un productor registrado, los PDFs reutilizados y las salidas sin procedencia comprobable; también conserva la carpeta de estado si contiene una salida pendiente. El esquema de actualización de tareas de Espacios exige la revisión consultada.
- **Retirada de Flujos**: el manifiesto se guarda antes de eliminar tareas o archivos y permite continuar tras un fallo, conservando los recursos pendientes. Un error al borrar una tarea de Windows aplaza la retirada sin perder su estado.
- **Aprobaciones de Agent**: se vinculan al contenido del archivo, destino, cuenta, permisos y versión de herramienta. Los cambios invalidan la aprobación; la tarjeta muestra la cuenta y los recursos afectados, y dos solicitudes concurrentes comparten una sola aprobación. Los errores del proveedor y los metadatos/resultados MCP ocultan las credenciales configuradas.
- **Seguridad de dependencias**: `pypdf` sube de 6.16.2 a 6.20.0 para cerrar PYSEC-2026-4155 a PYSEC-2026-4159; la auditoría Python ahora revisa las versiones exactas de `uv.lock` en lugar de resolver unas nuevas, por lo que ya no los pasaba por alto.
- **Política de revisión**: cuando GitHub no calcula el diff (demasiado grande) la auditoría ya no lo trata como «0 líneas»: tamaño y alcance se omiten y el informe lo declara en lugar de afirmar un diff vacío. El check de riesgo exige una casilla marcada dentro de la sección `## Risk` (antes bastaba cualquier casilla del cuerpo). Los PR de bots y los diffs que solo tocan lockfiles o snapshots dejan de bloquear por falta de intención. Los comentarios del propio autor ya no cuentan en la taxonomía de revisión. La severidad de cada check ya no cambia con su estado, la paginación de la conversación avisa cuando trunca en vez de calcular un ratio a medias, un archivo sin `status` ya no parece nuevo y el informe no se publica si el PR avanzó mientras se auditaba.
- **Proveedores IA**: OpenAI Chat Completions y Anthropic Messages acumulan streaming de texto y herramientas; las respuestas incompletas o inválidas fallan con mensajes controlados, los errores ocultan la clave y la sonda de modelos limita el tamaño de respuesta.
- **Mensajes de error de herramientas**: `EvidenciaVolanteoError` y `PanelAvisoCorteError` derivan ahora de `ValueError`, así que la UI vuelve a mostrar el texto propio de la herramienta en lugar de "Error interno del servidor".
- **Canvas / pegar**: pegar una capa que todavía estaba en el documento duplicaba el id y terminaba borrando la capa original; el portapapeles se re-keyea antes de clonar.
- **Canvas / export CMYK**: con páginas pareadas el tope de 200 páginas multiplicaba contextos × páginas y rechazaba exportaciones que el renderer resuelve en una página por contexto.
- **Canvas / atajos**: `Ctrl+Shift+D` duplicaba capas además de abrir Ajustes, porque el atajo de duplicación comparaba `e.code` en lugar de `e.key`.
- **Formatos**: desactivar un formato builtin se perdía al reiniciar y el formato volvía a estar disponible.
- **Hojas de cálculo**: los CSV que Excel en español exporta con `;` se leían como una sola columna y los guardados en ANSI de Windows fallaban; el delimitador y la codificación se detectan ahora sobre un muestreo del archivo.
- **AutoIMG**: al quitar una carpeta quedaba la última fila repetida en la hoja FOLDERS y reaparecía en la lectura siguiente.
- **Panel Aviso de Corte**: con «Incluir vacíos» las filas sin imágenes quedaban todas al principio del documento en lugar de seguir el orden de la planilla.
- **Volantes**: un segundo clic en «Exportar todo» lanzaba una exportación simultánea, con PDF, descarga y entrada de historial duplicados.
- **Conversión**: si el trabajo moría a mitad se descartaban los archivos ya convertidos y el resultado reportaba cero correctos; ahora se informan los realmente procesados.
- **Informes v2**: una columna «Impulsion» escrita a mano alimentaba la sección de línea de rebombeo y vaciaba la de válvulas; el alias sin prefijo se retira porque las cabeceras reales ya lo llevan.
- **Números de planilla**: `1.250` se truncaba a 1 y `12,5` se leía como 0; el punto de miles y la coma decimal de la notación en español se normalizan antes de convertir.
- **Importación CSV**: una raya o una comilla tipográfica en cp1252 quedaba guardada como carácter de control, porque latin-1 decodifica cualquier byte; cp1252 se intenta primero en fichas técnicas e informes.
- **Formatos / mapping**: un `page` negativo o un `padding` desmesurado reventaban el render o generaban nombres de archivo de un millón de caracteres; el mapping se valida al guardar y un PDF de cero páginas se rechaza antes de generar.
- **Espacios / notificaciones**: la campana de tareas vencidas se rellenaba con datos de la sesión cerrada; el hook se desactiva junto a la sesión y descarta la respuesta que estuviera en vuelo.
- **Conversión / cancelar**: un fallo del IPC de cancelación cortaba el flujo y dejaba la UI con un estado obsoleto; ahora se consulta el estado real al `pollStatus` siguiente.
- **Espacios / deshacer**: recuperar una tarea borrada la pintaba en el proyecto visible en lugar del proyecto de origen, y llegaba a recargar la lista del proyecto equivocado.
- **Reportes de campo**: un panel en espera de guardado se escribía en la plantilla nueva aunque la carga lo hubiera reemplazado, y un guardado fallido dejaba el panel marcado como limpio sin reintento.
- **Preview de reportes**: un `{%` literal dentro del texto borraba todo el contenido hasta la etiqueta siguiente.
- **Staging de archivos**: `file_staged_abort` cancelaba la sesión de otra ventana; el token queda ligado a la ventana que lo creó.
- **Canvas / PDF**: la importación rechaza documentos con más de 500.000 operadores acumulados, aunque cada página permanezca bajo su límite individual.
- **Espacios / tablero**: arrastrar una tarjeta hacia abajo dentro de su propia columna no cambiaba el orden persistido y la tarjeta volvía a su sitio; el valor se calcula ahora con la misma convención que aplica el tablero. La recarga de la actividad de una tarea deja prevalecer los datos del servidor.
- **Diálogos**: cerrar con `Escape` o clic en el fondo dejaba colgada la promesa de `confirm`, de modo que la acción que la esperaba (por ejemplo, salir de una vista con cambios) no volvía a responder; toda salida resuelve ahora la espera.
- **Atajos**: `Ctrl+0`, `Ctrl+Shift+I` y `Ctrl+Shift+V` ejecutaban a la vez su acción de Canvas y la navegación del shell; Canvas reclama solo esos chords mientras está activo (el resto de atajos del shell siguen funcionando) y el shell deja de disparar atajos con un modal abierto.
- **Cierre de la app**: el acuse del flush de Canvas podía quedar sin suscribir mientras cargaba su chunk y detenía el cierre; ahora solo acusa App cuando Canvas no es dueño del flush, para que el acuse llegue después de guardar.
- **Evidencia de volanteo**: un fallo de lectura de IndexedDB desactivaba el autoguardado durante el resto de la sesión y la última edición se descartaba al desmontar; ahora se conserva el trabajo y el estado se muestra junto a exportar.
- **Padrón**: la exportación PDF no capturaba errores (el botón volvía a su estado sin avisar) y los campos de fecha no tenían nombre accesible; el modal de importación gana diálogo, foco y `Escape`.
- **Informes v2 / Preview de reportes**: la exportación de una sola fila saneaba el HTML de la plantilla igual que la consolidada, y generar un PDF sin contenido deja de reportar éxito sin archivo.
- **Reportes de campo**: los campos usaban la etiqueta como único nombre accesible, la carga de paneles fallaba en silencio y el derivado de esquema antiguo rompía la restauración.
- **Optimizador**: `ThemeSelect` anunciaba un listbox sin teclado y el recorte gana diálogo, `Escape` y ajuste con flechas.
- **Notas adhesivas**: los controles por nota no eran alcanzables por teclado, el guardado podía perderse al cerrar y las pilas se apilaban siempre por encima de las notas libres.
- **Sellador**: mover y redimensionar el sello solo era posible con ratón; el panel gana campos numéricos de posición y tamaño.
- **Volantes**: la selección de registros y los controles de formato no eran operables por teclado ni anunciaban su estado.
- **Gantt / Historial**: las tareas sin fecha se anclaban al día UTC de creación y la búsqueda del historial solo filtraba las páginas ya cargadas.
- **Exportación PNG de Canvas**: los tres caminos de exportación fallaban en silencio; ahora el panel y la selección muestran el error y la paleta de comandos lo registra en observabilidad.
- El navegador del Agente separa las pestañas de distintas conversaciones, confirma las descargas por su destino y reconoce los controles visibles en páginas largas.
- Las acciones sobre una página estable reducen la espera y detener el turno interrumpe las esperas del navegador.
- El Agente guarda el borrador de texto por conversación y mantiene los adjuntos y la skill elegida en su conversación de origen.
- Los chats de Agentes se abren sin esperar al historial de la conversación anterior ni a la lista de proveedores. Al volver a un chat reciente, su historial aparece mientras se actualiza.
- Al conversar con un agente, el chat conserva solo el estado en vivo y las incidencias; las notas y trazas internas quedan fuera de la vista normal. El plan se presenta compacto con el paso actual y se expande bajo demanda.
- Las menciones a agentes muestran su avatar y nombre en el campo de escritura.
- El agente permite seleccionar, arrastrar y pegar archivos en el primer borrador. Los mensajes con adjuntos pueden enviarse sin texto.
- Los agentes pueden registrar preguntas y bloqueos como resultados estructurados del encargo, incluso si la respuesta visible usa otras palabras.
- Los paneles interactivos del Agente aprovechan más ancho, mantienen la escala de los gráficos y separan mejor sus secciones.
- Los cambios de alcance de memoria se aplican a las conversaciones existentes.
- Al borrar un agente se cancelan sus rutinas y se conserva el historial de conversación.
- La presentación inicial puede retomarse al abrir otra conversación hasta confirmar la configuración.
- Canvas conserva el historial de deshacer y rehacer cuando el archivo cambia antes de aplicar un guardado incremental.
- Design del Agente vuelve a seguir los enlaces del prototipo con el ratón. Los ajustes guardados desde el chat crean una revisión que el Agente puede leer. Los paneles anteriores conservan el acceso a su revisión.
- Reportes → Design conserva las cifras y citas al guardar, enfoca la diapositiva seleccionada y respeta la casilla Notas al exportar. La revisión automática conserva el primer diseño válido si la corrección falla.
- El historial conserva un recibo de guardado y evita duplicar la entrada al reenviarla tras un timeout.
- Generar Padrones conserva cada hoja y su folio al descargar un PDF cuando jsPDF encuentra imágenes con el mismo alias automático.
- Al cerrar la app con un Canvas sin guardar, un guardado fallido ahora mantiene la app abierta en vez de reportar éxito y perder la edición.
- Los documentos Canvas y Design creados por una versión más reciente de Antares ya no se degradan en silencio: se rechazan con un error explícito y el archivo original queda intacto, evitando que una sincronización entre dispositivos sobrescriba el documento con una copia reducida.
- Un almacén de informes con un formato incompatible se preserva con copia de seguridad y error explícito en vez de abrirse vacío y sobrescribirse.
- Cancelar una conversión espera a que los trabajos en curso terminen antes de reportar el cierre, así no aparecen archivos escritos después de que la interfaz dio el trabajo por cancelado.
- Instalar una actualización descargada primero espera el guardado del Canvas; si el guardado falla, el instalador no se lanza y la edición queda a salvo.
- El arranque del backend valida los datos de cada ejecución mucho más rápido al compilar las validaciones una sola vez en lugar de interpretar los esquemas en cada guardado.
- El composer de Agent mantiene un único selector de permisos cuando el modelo también muestra selector de razonamiento.

### Security

- **Procesamiento de PDF**: `pypdf` requiere 6.20.1 o superior para corregir CVE-2026-113792 y CVE-2026-113793, detectadas por la auditoría de dependencias.
- **Procesamiento de imágenes**: Pillow sube a 13.0.0 para corregir las vulnerabilidades detectadas por la auditoría Python. El backend requiere Python 3.11 o superior; CI y empaquetado usan ese mínimo.
- Antares pide confirmación nativa al activar Acceso completo o aprobar una acción del agente. Los adjuntos arrastrados requieren un archivo autorizado.
- La exportación HTML a PDF y la plantilla Excel comprueban el destino efectivo antes de sobrescribir. Los PDF de Ubicaciones conservan la versión previa si falla la escritura.
- Las conexiones conservan las credenciales dentro del origen o registro autorizado. El IPC limita las solicitudes simultáneas y descarta las respuestas de procesos anteriores.
- Los PDF de Design y Canvas CMYK verifican el destino autorizado antes de publicarse. Electron valida las entradas de los métodos nativos de permisos de Agent y del guardado de sesión.

## [0.11.12] — 2026-09-16

### Added
- **Canvas / guías**: las guías creadas desde las reglas hacen snap a los rieles de alineación; `Alt` durante la creación o el arrastre muestra distancias a la página y a los objetos cercanos; `Alt+arrastrar` sobre una guía la duplica; las guías se mueven con flechas (⇧ = 10 mm, Alt = 0.1 mm) y se eliminan con `Supr` o el menú contextual.
- **Canvas / presets**: nueva plantilla «Informe limpieza reservorios» (formulario tabulado, categoría reservorios).

### Changed
- **UI**: se retira la paleta de comandos (`Ctrl+K`); los atajos de navegación siguen activos y `navigation.ts` deja de publicar metadatos de atajos sin consumidor.
- **Espacios**: el selector de persona asignada usa el picker temático compartido; `SelectPicker` gana la variante `md`.
- **Informes técnicos**: el filtro por C.S. usa `ThemedSelect`.
- **CI**: `review-policy` audita intención del cuerpo, tamaño efectivo y archivos nuevos con un único comentario auto-actualizado; también se dispara al editar la descripción o las etiquetas del PR.

### Fixed
- **Canvas / historial**: los nudges de teclado (capas y guías) se coalescen en una sola entrada de undo por gesto, como drags y resizes.
- **Preview de reportes**: las object URLs de imágenes se regeneran solo cuando cambia la entrada; la vista previa ya no puede renderizar URLs revocadas.
- **Popovers**: `useAnchoredPopover` descuenta el margen del viewport en `maxHeight`; `TemplatePicker` admite `direction="down"` para no voltear el menú cuando hay espacio.

## [0.11.11] — 2026-09-14

### Added
- **Canvas / cloud**: tope de 16 MiB por documento, cuota de almacenamiento en la base y retención de versiones (50 por documento / 90 días).
- **Canvas / PDF**: importación de PDFs externos como capas editables cuando su semántica es reconocible (texto, rectángulos, elipses, líneas, imágenes y checkboxes), con preflight, progreso, cancelación, límites de rendimiento e informe de contenido omitido.
- **Canvas / PDF round-trip**: manifiesto semántico embebido en exportaciones RGB y CMYK para reconstruir páginas, capas, estilos y referencias `canvas-asset:` cuando los assets locales están disponibles.

### Changed
- **IPC / catálogo**: `shared/ipc-method-catalog.json` es la única fuente por método (handler, lane del scheduler, tier de timeout, idempotencia, file-tokens, raw output path); el router, la allowlist, `api.ts` y el backend consumen proyecciones del mismo. Sustituye a `heavy-ipc-methods.json`, `long-running-methods.json`, `IDEMPOTENT_METHODS`, `READ_FILE_TOKEN_SCHEMAS` y las tablas de routing `_EXACT_MODULE`/`_PREFIX_MODULE`.
- **Persistencia**: fichas técnicas, informes v2 y reportes técnicos guardan en el directorio de datos de usuario también en desarrollo, no en `data/` empaquetado.
- **Reportes de campo**: acciones de panel en grid, con estado de exportables y foco visible.
- **UI / diálogos**: se quita el halo extra de Dialog, Settings, paleta de comandos y modales equivalentes.
- **Rendimiento Canvas**: PDF.js se carga de forma diferida y Canvas indexa las capas por página; la apertura inicial no incorpora el vendor pesado.
- **Canvas / inspector**: paneles al estilo Figma, valores mixed en selección múltiple, lista de capas virtualizada y chrome de selección.
- **Canvas / edición inline**: doble clic posiciona el caret y selecciona la palabra bajo el cursor (estilo Figma), `Ctrl+B/I/U` alternan negrita/cursiva/subrayado de la capa sin salir de la edición, `Ctrl+Enter` confirma, `Tab` mantiene el foco y el auto-fit de altura incluye el padding de la caja.
- **UI**: `SegmentedControl` compartido entre Ubicaciones y el resto de vistas; paneles flotantes de volantes extraídos a un hook.
- **UI / toasts**: píldora compacta bajo la titlebar; Image Optimizer y Apariencia usan el toast global, con copias en es/en.
- **Informes v2**: la preview muestra la plantilla en blanco si no hay informe seleccionado.
- **CI**: action `setup-ci` compartida; Node se lee de `.node-version`.
- **Sellador / preview**: el raster se codifica con JPEG (PIL q85) en lugar del PNG de MuPDF. El floor de 220 DPI no cambia; Formatos sigue en PNG. A4 con contenido (n=16): p50 187,5 → 58,8 ms (-68,6%); p95 217,1 → 64,1 ms (-70,5%). IPC `sellador_render_page` (n=20): p50 35,7 → 14,0 ms; p95 45,9 → 15,7 ms. `inspect_pdf_path` mide con PyMuPDF.

### Fixed
- **IPC / timeouts**: `canvas_export_cmyk_pdf` (lane heavy del backend) pasa de 300 s a 900 s en el bridge, alineado con el resto de renders pesados como `html_to_pdf`.
- **IPC / escritura**: todas las claves de salida presentes (`output_path`, `outputDir`, `destino`, …) se validan contra roots/tokens de escritura; un señuelo autorizado ya no puede sombrear un destino no autorizado en `process_start`.
- **Canvas / sync**: si falta `canvas_append_document_version`, el push falla a la vista en vez de insertar a ciegas.
- **Canvas / sync**: un conflicto del sync general se descarta si el documento activo cambió durante el sync; resolverlo ya no puede borrar o reemplazar el documento equivocado.
- **Canvas / blobs**: `clearBlobStore` respeta los pins activos durante save y quit-flush; una limpieza concurrente ya no deja referencias `blob:` muertas en el documento persistido.
- **Stores JSON**: `get_all`/`get` devuelven copias JSON desacopladas sin re-normalizar en lectura; el listado de informes (~132 ms @1000 docs) baja a ~53 ms manteniendo el aislamiento y el commit atómico.
- **Catálogo SQLite**: espera 30 s en `busy_timeout` ante un lock corto.
- **Tooltips**: portal `fixed`, clamp al viewport y flip de placement para que el label no se corte en el borde de la ventana.
- **Apariencia**: los avisos de guardado/error usan traducciones, no la key i18n.
- **Fichas técnicas**: el modo focus deja el preview a columna completa (clase `is-focus`), sin `grid-template-columns: 0px`.

## [0.11.10] — 2026-08-22

### Added
- **Backend / Store**: implementación genérica y thread-safe de `JsonDocumentStore` con persistencia atómica en disco y recuperación automática de backups corruptos.
- **Preview Panel**: nuevo diseño y controles avanzados en `DataPreviewModal` con búsqueda en tiempo real, filtrado por columnas y formateo estilizado.
- **Testing**: suites de prueba completas para `pdfHelpers`, `FlyerCard`, `themeApplier`, tokenización de resultados IPC, deduplicación de rutas y pruebas estáticas de perf harness.

### Changed
- **Persistencia backend**: migración de las capas de datos de `fichas_tecnicas`, `informes_v2` y `technical_reports` hacia `JsonDocumentStore`.
- **Canvas**: caché de estimaciones de bytes para pasos de historial inmutables (`WeakMap`), evitando serializaciones innecesarias durante operaciones de deshacer/rehacer.
- **UI / Mascot**: movimiento fluido de la mascota mediante loop de animación `requestAnimationFrame` + `translate3d` con protecciones para ventanas en segundo plano y `prefers-reduced-motion`.
- **Electron & IPC**: endurecimiento de comprobaciones de salud en el spawner de backend, handlers de diálogos, resolución de tokens de archivos y optimizaciones en el caché de thumbnails.

### Fixed
- **UI / Temas**: restauración confiable del tema de apariencia guardado al iniciar la aplicación (resuelto a través de `themeApplier`).
- **Padron & Volantes**: correcciones y mejoras en la generación y renderizado de documentos y PDFs.

## [0.11.9] — 2026-08-11

### Added
- **Backend / arranque**: handlers de módulos deferred (ubicaciones, sellador, …) se resuelven **en el worker**, nunca en el reader de IPC — `get_loaded`/`is_known` separan "ya cargado" de "importable", y un import de ~120-450 ms ya no congela health probes.
- **Scheduler**: cola light acotada (mín. 16, 4× workers) con `SchedulerBusy("light_queue_full")` y `.reason` expuesto; `_light_queue_default` compartido entre detección y constructor.
- **Ubicaciones**: límites de zoom de previews, cierre de imágenes y cap de páginas consolidadas.

### Changed
- **Cold start**: db_import con openpyxl streaming (`read_only` + `iter_rows`) — sin materializar DataFrames completos (13,6 s → 218 ms en frío); import local de pandas en ubicaciones con detección `_is_na` sin dependencia top-level.
- **Export PDF**: pool de BrowserWindows persistentes + tokens de logo locales; caché CMYK de imágenes.
- **Conversión**: fast-path de copia byte-idéntica JPEG→JPEG (6,5-15,5× más rápido).
- **Electron IPC**: buffer cap de stdout en el backend + validación de escritura en ipc-router; allowlist única de métodos nativos en `ipc-methods.js`; temp files seguros para payloads inline b64.
- **Canvas**: geometry contract único para drag/rest/export; lifecycle de documento compartido (`saveCurrentDocument` + `replaceGuarded`); `imageNameCandidates` unifica la regla base/numérico.
- **Templates**: grid adaptativo en report.html por conteo de imágenes; template de aniegos con título "PANEL FOTOGRÁFICO", label SGIO y estilo actualizado.

### Fixed
- **Preview**: TemplatePicker ancla el menú junto al trigger con listas largas (medía el menú sin `maxHeight` y quedaba en top=8px).
- **Tipado / lint**: mypy en `wb.active` (puede ser None) y en el warm de `write_pdf_sanitized`; spec compartido del sanitizer HTML (Node + Python).

## [0.11.8] — 2026-08-07

### Added
- **IPC / Canvas assets**: almacén en disco con refs `canvas-asset:` (sha256), GC de huérfanos con grace period, y staging binario de archivos (`stageFileForIpc`) sin base64.
- **Spreadsheet**: spill a JSON temporal cuando el parse supera 512 KiB, con `result_file_token`, hydrate opt-in y `spreadsheet_get_rows` paginado (Preview carga hoja a hoja).
- **Logging**: telemetría persistente del proceso Electron en `%LOCALAPPDATA%/Antares/logs`.

### Changed
- **Cold start**: backend PyInstaller en modo **onedir** (COLLECT); warm de canvas/conversion y WeasyPrint post-`ready`; Auth/i18n diferidos; budgets de shell/canvas en el build Vite.
- **PDF**: `html_to_pdf` siempre escribe a disco + `file_token`; `pdf_base64` solo con `return_base64: true`.
- **IPC stdout**: framing NDJSON sobre `Buffer` (sin concatenar strings UTF-16).
- **Canvas CMYK**: export manda refs `canvas-asset:` / paths; el renderer Python resuelve assets y `data:` sin inflar el payload JSON.
- **Preview**: cleanup explícito de spill al cambiar archivo o desmontar (`file_token_cleanup`).

### Fixed
- **Canvas**: RGB/CMYK preparan imágenes antes de export; cloud push falla si quedan `canvas-asset:` sin resolver; historial persiste con warn visible (sin tragar errores).
- **Tipado / lint**: mypy en `spreadsheet_get_rows`; ruff UP035/RUF003; mock de `embedCanvasAssets` en restore de versiones.

## [0.11.7] — 2026-08-06

### Added
- **Technical reports**: el título de las Fichas Técnicas ahora es editable, con default "Villa El Salvador".
- **Preview**: panel de preview unificado reutilizando `TemplatePicker` del tema; previews de mapa servidos vía data URLs compatibles con CSP.

### Changed
- **Conversion**: alineación entre preview y procesamiento real para paridad FE↔BE.
- **AutoIMG**: endurecimiento del aislamiento de sesión y alineación de métricas de sync con el padrón.
- **CI**: pipelines endurecidos y fijados a instalaciones reproducibles; se permite disparo manual (`workflow_dispatch`); resolución de lint (ruff E701/F841/F401), registro de spreadsheet en PyInstaller, y alineación de peers React 18 con Node 22.
- **Rendimiento**: reducción de memoria retenida en Sellador, AutoIMG, Evidencia y Canvas.

### Fixed
- **CI**: fixes de flakes en tests (mock de `spreadsheetParse` en GeneratePanel y PreviewPanel; aislamiento de guards CSS; dedupe de cobertura de sync de canvas).
- **Ubicaciones**: previews alineados con coordenadas del mapa.

### Security
- Remediación de seguridad en preview, capacidades de archivo, confinamiento del backend, xlsx, Supabase, actualizaciones y plugins; resolución de vulnerabilidades npm en root y frontend.

### Removed
- Configuración de Dependabot.

## [0.11.6] — 2026-08-05

### Added
- **Backend / telemetría**: con `ANTARES_IPC_TELEMETRY=1`, cada request IPC emite una línea `ipc_phase` con `msg_id`, lane, latencias por fase (`parse`/`scheduler_wait`/`handler`/`serialize_write`) y snapshots/deltas RSS; fallos de telemetría no afectan el pipe.
- **Canvas**: Inercia de viewport, pinch zoom y Alt-drag duplicate con paridad Figma; abort de gestos stale al cancelar pinch.

### Changed
- **Backend / memoria**: corte de RSS (~67%) y memoria de Canvas; `send_response`/`send_notification` codifican UTF-8 una sola vez y escriben por `stdout.buffer`; jobs completados retienen solo el allowlist de `process_status` (`file_count`/`destino`/`formato`).
- **Formatos / preview**: `max_width` ahora limita el raster sin alterar la respuesta PNG ni los previews de Sellador. En 30 muestras warm comparables a 1200 px, p95 bajó de 62,5 a 37,7 ms (-39,7%) y el delta RSS pico de 13,6 a 6,1 MiB (-55,2%).
- **Panel aviso / WeasyPrint**: `write_pdf_sanitized` reutiliza un `FontConfiguration` por hilo (sin singleton global ni lock). En el rebenchmark IPC completo (93 métodos; “Primera” excluida de percentiles; n=30 heavy), `panel_aviso_corte_render_pdf` bajó de p50 168,8 / p95 297,3 ms a p50 112,7 / p95 168,7 ms (-43,3% p95). Microbench A/B de `write_pdf_sanitized`: p95 75,4 → 52,3 ms (-30,6%).
- **PDF HTML / LRU**: `write_pdf_sanitized` cachea hasta 2 PDFs por `sha256` del HTML sanitizado (máx. 8 MiB/entrada; sanitización y deny-by-default intactos). Contra el baseline fresco del líder (p50 99,2 / p95 122,1 ms, n=30), `panel_aviso_corte_render_pdf` quedó en p50 0,93 / p95 1,50 ms (-98,8% p95) con payload idéntico repetido; confirmación en 2 lotes dentro de ±15%.

### Fixed
- **Backend / IPC**: `ready` se emite una sola vez justo antes del lector stdin (tras `warm_core`, plugins opcionales y scheduler). `warm_deferred` sigue opt-in con `ANTARES_WARM_DEFERRED=1` para no inflar el RSS base; elimina la ventana en que Electron veía `ready` antes de que el bucle IPC estuviera listo.
- **Catálogo**: rechazo del nombre de campo reservado `id` para evitar crash de `init_db` al arrancar el backend.
- **PDF / Sellador**: embebido de imágenes locales con MIME detectado; fallback de path sin inflar el IPC; sellador preserva fallback de path dentro de límites de tamaño.
- **CI**: silencio de mypy `import-untyped` para fuentes WeasyPrint.

### Tests
- Cobertura de inercia de viewport Canvas, pinch zoom y Alt-drag duplicate.
- Cobertura de embed de logos en informes técnicos y preview/export de fichas.

## [0.11.5] — 2026-08-04

### Added
- **Informes v2**: Nuevo módulo con CRUD local, importación desde plantilla Excel, matching de fotos/logos, preview en UI y generación PDF (individual y consolidado).

### Changed
- **Informes técnicos**: Título actualizado a Centro de Servicio Villa El Salvador (dos líneas) en vista previa y plantilla de exportación.
- **Conversión**: Skip de `exif_transpose` cuando Orientation falta o es 1 (~40% más rápido en JPEG verticales).
- **Canvas**: Memo de LayerNode corregido; preservación de blob tras save; coalescencia de pushes cloud por documento.
- **Backend**: Warm solo de handlers core antes de ready; diferimiento de sellador/ubicaciones/fichas hasta después del handshake.

## [0.11.4] — 2026-08-03

### Fixed
- **IPC**: Endurecimiento de manejo de solicitudes IPC — preservación del tamaño completo para líneas IPC sobredimensionadas y recuperación ante solicitudes oversize.
- **IPC**: Validación de entradas IPC con códigos de error estructurados.
- **Persistencia**: Escrituras de archivos destructivos atomizadas para prevenir corrupción.
- **Persistencia**: Preservación de bases de datos JSON corruptas en lugar de descartarlas (fichas técnicas, reportes técnicos, panel aviso corte).
- **Canvas**: Corrección de solapamiento del header del panel derecho.

### Security
- **IPC**: Endurecimiento general del transporte IPC entre Electron y backend (backend, router, main).

### Tests
- Cobertura de recuperación ante solicitudes IPC oversize, validación IPC, persistencia de bases de datos corruptas, y cierre de proceso IPC.

## [0.11.3] — 2026-07-30

### Added
- **Canvas Editor**: Selector de fuentes de Google Fonts estilo Figma con previsualización WYSIWYG en canvas y exportación PDF.
- **Canvas Editor**: Controles tipográficos avanzados estilo Figma (tamaño, peso, interlineado, espaciado de caracteres, alineación y transformación).
- **Canvas Editor**: Sistema de estilos compartidos (estilos de texto y color reutilizables en panel derecho).
- **Canvas Editor**: Guías de alineación y snap con escala constante independiente del nivel de zoom.

### Changed
- **Canvas Editor**: Composiciones de layout A4 mejoradas y ordenamiento de capas refinado.
- **Canvas Editor**: Optimización de rendimiento en arrastre de artboard y cálculo de snap guides.
- **Supabase**: URL dinámica de Supabase en Edge Functions para consistencia multi-entorno.

### Fixed
- **Canvas Editor**: Preservación del marco de rejilla al redimensionar artboards y aislamiento de variables CSS en estilos compartidos.
- **Canvas Editor**: Preservación de `created_by` y corrección del índice de página en sincronización cloud.
- **Canvas Editor**: Endurecimiento de operaciones de página, guardas de grupo, `parentId` huérfanos y triggers de base de datos.
- **Canvas Editor**: Edición de nombre de capas inline pulido en el panel de Capas.
- **Tests**: Corrección del test de coalescencia de `localThumb` con tick de microtask en la suite de integración.

## [0.11.2] — 2026-07-25

### Added
- **Canvas Editor**: Paridad Figma completa con herramienta de línea vectorial (editor de paths, remates de línea, curvar/cortar/lazo), grosor de trazo libre con slider e inserción de último estilo usado.
- **Canvas Editor**: Panel de Capas jerárquico con soporte para operaciones de capas conscientes del contenedor (agrupar, desagrupar, z-index).
- **Canvas Editor**: Auto-grow en vivo para edición de texto inline, soporte type-to-edit, auto-height y coalescencia de undo en modificaciones continuas de propiedades.
- **Reportes Técnicos**: Secciones colapsables y cabecera minimalista compacta para maximizar área de trabajo.
- **Arquitectura / UI**: Root `ErrorBoundary` global, virtualización de listas pesadas, códigos de error IPC estructurados y modularización de `UbicacionesView`.

### Changed
- **Canvas Editor**: Menú contextual pulido, conmutadores y tooltips de barra de herramientas alineados a Figma.
- **Performance**: Eliminación de transferencias base64 redundantes en previews de Ubicaciones y ejecución de `ANALYZE` optimizado tras importación de catálogo.

### Fixed
- **Canvas / Accesibilidad**: Solucionado acceso a Canvas, dependencias circulares, atajos de teclado y renderizado de previsualización/exportación alineado con el artboard de diseño.
- **Canvas Sync**: Corrección de bug de resurrección de capas eliminadas, propagación clara de errores y caracterización con suite de tests.
- **Seguridad**: Revocación inmediata de sesión cuando administradores deshabilitan usuarios y endurecimiento general de IPC en Electron, backend, frontend y Supabase.
- **Clean Code**: Eliminación de código muerto (métodos IPC no utilizados, tipos obsoletos y módulos sin consumo).

## [0.11.1] — 2026-07-16

### Added
- **Layout**: Sidebar con navegación agrupada, iconos Lucide unificados y tooltips al colapsar.
- **Padrón**: Controles de folio con estilo de página, tamaño y tipografía; `FolioMenuSelect` y footer de acciones pulido.
- **Preview panel**: `TemplatePicker` para elegir plantilla y mapping más claro.
- **Image Optimizer**: UI preview-first con chrome más calmado y drop stage.
- **UI**: componente `HoverTooltip` / `WithHoverTooltip` y `separator` (shadcn) reutilizables.
- **Tests**: cobertura de Sidebar, TitleBar, folio, TemplatePicker y theme coverage.

### Changed
- **Chrome general**: vistas densas estilo Apple en Espacios, AutoIMG, Volantes, Reportes de campo, Fichas técnicas, Reportes técnicos y Settings.
- **Appearance**: colores de tema aplicados de forma consistente a diálogos y chrome de módulos (incl. Vanta Black).
- **BrandMark**: tamaño de logo reducido para alinear mejor con la title bar.
- **Fichas técnicas**: panel de base de datos y editor más compactos; sin efectos de humo en el panel.
- **Padrón**: formularios, date picker y estilos de vista previa refinados.

### Fixed
- **Conversion / IPC**: ola de corrección 001–014 (cancelación, process death, re-sync, overwrite seguro, mapping stem conflicts, preview stale races).
- **Reportes técnicos**: slots de logo izquierdo y derecho restaurados.
- **A11y / tests**: nombres accesibles (`aria-label`) tras el paso a HoverTooltip (Eliminar, Recargar catálogo).
- **Process runner / Electron**: bookkeeping de UI y restart de backend más robustos.

### Removed
- Código muerto, dependencias sin uso, assets huérfanos y planes advisor 001–014 ya completados.
- Config local de tooling (`.factory`, `docs/superpowers`) fuera del tracking del repo.

## [0.10.20] — 2026-07-13

### Added
- **AutoIMG**: Chrome de cobertura compacto junto a acciones de escaneo; rediseño del tab Carpetas; previews de hasta 4 thumbnails de Drive por carpeta (sin escaneo completo).
- **Volantes**: Título y encabezados editables a nivel de sesión; sidebar más denso estilo Apple; date/time pickers con portales anclados exclusivos (sin recorte ni solapamiento).
- **Historial**: Tipo de run `ficha_tecnica` registrado para reejecución y listado.
- **Brand / UI**: Nuevo set de iconos de app y favicons con cache-busting; favicons dinámicos claro/oscuro según el tema del sistema.
- **Conversión**: Thumbnails a tamaño de display vía IPC nativo Electron (`local_thumbnail` / `nativeImage`), con LRU(200), concurrencia 3 y fallback a full-res/`file://`.
- **Backend (fiabilidad)**: Olas improve 007–017 — job complete siempre en error, `process_start` en light lane, payloads `process_status` reducidos, writes atómicos de config JSON, pymupdf en PyInstaller, cap de payload IPC inbound, paridad preview/process en `key_column` vacío, sanitize WeasyPrint unificado y stats de orphans O(1) en mapping.
- **Tests**: Paridad key-column preview/process, plugins/formatos characterization, IPC params faltantes, health-probe mid-flight en `npm test`, redaction de URLs de mapas, sanitize PDF HTML y portable out-path dedupe en Linux CI.

### Changed
- **Conversión**: Single-flight en rename preview (debounce 600ms + cola in-flight); metadata `detected_key_column` en preview evita un segundo IPC de detect; coalescing de `preview_image` (debounce 450ms, generation guard, single-flight).
- **Sellador**: Preview raster acotado (DPI MIN 900 / MAX 2048, dpr cap) y caches LRU max 32 (`otherPagesRenderCache`, `PdfPagePreview`).
- **Espacios**: Lazy-load de la vista calendario.
- **Historial**: Parse de JSON de run una sola vez por fila.
- **AutoIMG**: Cache LRU de previews de carpetas.
- **Deps**: Pillow elevado a `>=12.3.0`.
- **Docs**: Auth, env setup y alcance de módulos documentados.

### Fixed
- **Backend / conversión**: Heartbeats de job para que el health probe no mate conversiones largas; health probe responde `version`/`process_status` en el hilo IPC; budget de auto-restart acotado antes de FATAL; trabajo pesado de fichas/evidencia en el heavy pool.
- **Frontend / process runner**: Bookkeeping de UI endurecido (merges seed-safe, honor `{ started: false }`, reset en restarting/fatal/error).
- **Conversión**: Sin sobrescritura silenciosa al colisionar nombres de salida (sufijo `-2`, `-3`…); orientación EXIF aplicada antes de convert/preview.
- **Historial**: Reejecutar desde cualquier pestaña restaura destino, secuencia, `word_separator` y modo de secuencia.
- **UI**: Respuestas obsoletas de match/select ignoradas bajo navegación rápida (panel, reportes técnicos, fichas).
- **AutoIMG**: Bootstrap y verify de Drive ignoran respuestas stale; bootstrap como método long-running (timeout 15m); agregar carpetas Drive sin verify previo; sync de escaneo solo actualiza filas del padrón BD_IMG (no inserta NIS nuevos); fixes de tipos en `PreviewState` y tests de Carpetas.
- **Espacios**: Soft-delete no resucita tareas durante la ventana de undo; undo acotado al proyecto activo; notificaciones de vencimiento con Supabase realtime (menos polling).
- **Evidencia Volanteo**: Export Word alineado al preview (gutter grid, bordes de celda, altura de fila `atLeast` para cuadrante largo).
- **Reportes de campo**: Persistencia de todos los campos y logos al cambiar de pestaña (flush IndexedDB + branding store).
- **Padrón**: Folios únicos consecutivos entre hojas; `Hasta` sincronizado a `Desde+pages-1` (sin duplicados con offset/inversión).

### Security
- **Ubicaciones**: API keys de mapas (Google/Mapbox/MapTiler) en almacenamiento cifrado de Electron; migración única desde `localStorage` y borrado del plaintext residual.
- **Evidencia**: HTML sanitizado antes de WeasyPrint.
- **Logs**: Redacción de API keys de mapas en URLs.
- **IPC**: Cap de tamaño en payloads inbound.
- **Auth / Supabase**: Columnas de privilegio en `user_profiles` protegidas por trigger; revoke de token Google vía body POST.
- **PDF**: Sanitize de paths en todos los renders WeasyPrint.

## [0.10.19] — 2026-07-08

### Added
- **Fichas Técnicas**: nueva herramienta (backend, plantillas, UI e IPC) para generación de fichas técnicas.
- **Espacios**: multi-selección en list/table con `BulkActionBar`, soft-delete con undo toast y atajos de teclado.
- **Espacios**: columnas de tablero personalizadas, notificaciones de vencimiento y mejoras de board/calendar/gantt.
- **Evidencia Volanteo**: etiqueta de cuadrante editable u ocultable en preview, PDF y DOCX (con persistencia de sesión).
- **Reportes de campo**: personalización de tamaño y color del título en preview y PDF.

### Changed
- **Fichas Técnicas**: preview A4 simplificado, lectura de DB sin re-normalizar de más y limpieza de IPC muerto.
- **Espacios**: endurecimiento de sync (carreras create-vs-load), handlers de selección en list/table y flush seguro de delete.
- **Gitignore**: reglas locales de Cursor (`.cursor/rules/`) e ignorado de secrets de Supabase.

### Fixed
- **Espacios**: selección multi-vista cableada; `commitDelete` estable al desmontar; columnas `is_done` custom respetadas en overdue/notificaciones.
- **Evidencia Volanteo / Reportes**: regresiones cubiertas con tests de etiqueta de cuadrante y estilo de título.

### Security
- Detección pre-commit ampliada para tokens `sbp`, service role keys, DB passwords y JWTs anon reales.
- Ignorado de `supabase/.env` y settings locales de Cursor; tests de seguridad alineados.

## [0.10.18] — 2026-07-08

### Added
- **AutoIMG**: Export de renombre NIS (7 dígitos) → SGIO (8 dígitos) con subcarpetas por columna DESTINO de BD_IMG; panel `Renombrar` y APIs `autoimg_rename_export` / `autoimg_rename_dest_config`.
- **AutoIMG**: Aislamiento de datos por usuario Google (scope SHA-256 del email en `userData/autoimg/users/`).
- **AutoIMG**: Preferencias locales por usuario (carpetas de escaneo y carpeta raíz de renombre) sin tokens ni secrets.
- **Tests**: Suites de regresión para NIS, rename, local prefs y user scope.

### Changed
- **AutoIMG**: Parsing NIS más robusto (`6553447_1`, `6553447-3C`, etc.) y slots serializables para IPC.
- **AutoIMG**: Sync engine endurecido (cache de carpetas/logs, RESUMEN desde filas BD_IMG fusionadas, cancelación de operaciones largas).
- **AutoIMG**: UI simplificada — eliminado `SetupWizard`; paneles de auth, dashboard y sync alineados al flujo actual.
- **Gitignore**: Exclusión de prefs/tokens AutoIMG y carpeta `autoimg/` local.

### Fixed
- **Ubicaciones**: Preview en modo manual restaura mapa al montar con lat/lon guardadas; spinner en primer fetch y refresh/retry sin romper export.
- **Ubicaciones**: Retry de guardado consolidado ante WinError 32 (PDF lock en Windows).
- **Espacios / Login**: Ignora fetches obsoletos; restaura tema de la app tras login.
- **AutoIMG**: Invalidación de cache de carpetas/logs tras mutaciones; mirror local de FOLDERS offline.

## [0.10.17] — 2026-07-05

### Added
- **Ubicaciones**: Modo manual con pegado de coordenadas combinadas; 7 proveedores de mapa configurables (OSM, Google, Mapbox, MapTiler, Stadia, Geoapify, Thunderforest).
- **Ubicaciones**: Panel de personalización de diseño en vivo (textos, pin, overlay, layout) con preview WYSIWYG.
- **Ubicaciones**: Persistencia de sesión (carpeta destino, orientación, modo de entrada, datos manuales y estilos) en `localStorage`.
- **Ubicaciones**: Utilidad `coords` y suite de tests `UbicacionesView.config-sync` para reactividad de preview.
- **Petdex**: Mascota (`PetMascot`) y vista de configuración `PetdexView`.
- **AutoIMG**: Soporte de pestañas en hojas Google Sheets y mejoras en sync engine, seguridad y fetch.
- **Tests**: Regresiones de preview manual, parsing de coordenadas combinadas y nombres PDF duplicados.

### Changed
- **Ubicaciones**: Refactor del sidebar y preview con cola de requests, debounce por tipo de cambio y `recomposeOnly` para estilos.
- **AutoIMG**: Barra superior y paneles de arrastre, carpetas y logs alineados al layout unificado.
- **Settings**: Integración de Petdex en el modal de configuración.

### Fixed
- **Ubicaciones**: Columna combinada de coordenadas ya no devuelve `0,0` silencioso; soporta URLs de Google Maps.
- **Ubicaciones**: Error explícito cuando no hay filas válidas; PDFs con `cod_componente` duplicado reciben sufijo (`_2`, `_3`).
- **Ubicaciones**: Preview sincroniza `manualData` en tiempo real; cola de fetch respeta refetch de mapa al cambiar zoom/proveedor.
- **Preview-panel**: Corrección menor en exportación PDF.

## [0.10.16] — 2026-07-03

### Added
- **AutoIMG**: Nueva pestaña con sync Google Sheets/Drive, OAuth PKCE, escaneo multi-carpeta, dashboard, panel de arrastre y tests de regresión en `npm test`.
- **Padrón (folios)**: Controles de folio inicio/fin con interpolación por página e inversión de rango.
- **Conversión**: Mapeo de renombre de columnas Excel en el pipeline de conversión.
- **Templates**: Variantes `certificados-sjl-blanco`, `certificados-sjl-guardamino` y `Certificado-sanidad-lugo`.
- **Tests**: Regresión para backend spawner (restart manual, race auto-restart), CSP de Google Fonts, y renombre de columnas.

### Changed
- **AutoIMG**: Barra superior unificada (h-11) y sidebar de conexión OAuth/Sheets rediseñado.
- **Frontend**: Renombrado `vgen-assets` → `volanteo-assets` y `vpad-assets` → `padron-assets`.
- **Volantes**: Selector de hora con pasos de 1 minuto y rollover correcto al cruzar medianoche.
- **Panel Aviso de Corte**: Routing de plantillas y reenvío de `export_mode`/`template_id` en export PDF/DOCX.
- **Build**: Limpieza de `electron-builder.yml` y scripts de empaquetado.

### Fixed
- **Backend spawner**: Restart manual preempta ciclos de auto-restart; sin backends duplicados en condiciones de carrera.
- **Renamer**: Mejoras en secuencia por fila, mapeo parcial y sanitización de nombres preservados.
- **Historial / jobs**: Correcciones menores en handlers y exportación CSV.

## [0.10.15] — 2026-06-30

### Added
- **Evidencia Volanteo**: Nueva sección y generador para layouts de evidencia de volanteo con grid de imágenes autoajustables, preview interactivo, y descarga de reportes.
- **Panel Aviso de Corte (TemplateSelector)**: Agregado un selector de plantilla compacto en la barra de herramientas para alternar configuraciones de visualización y exportación.
- **Tests**: Pruebas de integración de backend y frontend para layouts de Evidencia Volanteo y renderizado.

### Changed
- **Padrón / Panel Aviso de Corte (Barra de herramientas)**: Relocalización de los selectores de formato de salida y orientación al toolbar para mayor consistencia estética con la altura unificada de 45px.

## [0.10.14] — 2026-06-30

### Fixed
- **Scheduler (cancelación de jobs)**: Un heavy future cancelado antes de arrancar nunca llegaba al `finally` de `_wrapped`, filtrando el slot reservado y el contador `heavy_outstanding` para toda la sesión — cada cancelación de batch encogía `heavy_capacity` permanentemente. Añadido un `done_callback` que libera el slot sólo si `fut.cancelled()` (sin double-release contra el path del `finally`). Nuevo contador `heavy_cancelled` en métricas.
- **Optimizador de imágenes (dedup de nombres)**: El loop que busca un nombre libre en disco estaba sin acotar; una carpeta de destino pre-poblada con miles de archivos colisionantes (`foto.jpg`, `foto-2.jpg`, …) lo hacía iterar indefinidamente. Acotado a `MAX_DEDUP_ATTEMPTS=1000`; al superarse se skipsea el archivo con motivo `no_free_slot` en vez de colgar.
- **Optimizador de imágenes (sanitización de nombres)**: `_safe_name` ahora distingue modo strict (escritura a disco: colapsa separadores `\\/` y caracteres de control, strip de espacios/puntos finales) de lenient (entradas de zip), de modo que `image_optimizer_save_files` no puede escribir fuera de la carpeta destino ni craftear nombres reservados.
- **Ubicaciones (nombre de PDF por fila)**: El nombre se construye vía `sanitizar_nombre`, así un `cod_componente` con caracteres inválidos en Windows (`:*?"<>|`) ya no produce `A:B.pdf` y hace que `PIL.save` levante `OSError` (Errno 22) abortando el batch entero.
- **Ubicaciones (coordenadas no numéricas)**: `_coerce_coord` filtra lat/lon no numéricas antes de paralelizar; un texto como `"abc"` en la columna de coordenadas ya no pasa `pd.isna` para luego crashear `float()` dentro del worker y abortar el batch vía `ex.map`.
- **Ubicaciones (aislamiento de fallos por fila)**: `_render_one` atrapa sus propias excepciones y devuelve `(ok, img)`, así una fila que falla al renderizar (IO, imagen corrupta) no aborta las demás ni el consolidado; el resultado reporta `fallidos`.
- **Frontend (doble `process_start`)**: `useProcessRunner` ahora hace flip optimista de `running` antes del `await` y reset on error. `api.startProcess` puede bloquear ~30s mientras bootea el backend y el botón de start está gateado en `running`, por lo que setearlo después del await permitía que un segundo click encolara un segundo `process_start`.
- **Frontend (delete en inputs)**: `ConversionView` ignora `Backspace`/`Delete` mientras el foco está en un `input`, `textarea`, `select` o `contentEditable`, de modo que editar el patrón de renombrado o los campos de resize ya no borra silenciosamente los archivos seleccionados. `doProcess` además es no-op si ya está corriendo.

### Changed
- **Validadores (path-traversal)**: Extraído `path_param_violations` en `backend/utils/validators.py` como única fuente de verdad para el screening de parámetros path-like. Lo consumen tanto `ipc_protocol.validate_params` (defense-in-depth) como el decorator `handlers.common.@validate_params`, evitando drift entre las dos capas. Modos strict/lenient preservan el comportamiento de cada call site.
- **IPC / Electron (long-running methods)**: La lista `LONG_RUNNING_METHODS` sale de `electron/ipc-methods.js` a `shared/long-running-methods.json` para que el main process y el renderer compartan una única fuente de verdad. El test de allowlist ahora verifica que Electron consuma el JSON verbatim y que toda entrada sea un método permitido.
- **Format Registry**: Eliminados los helpers `get`/`values` sin uso.
- **Image Optimizer**: Inline del alias `cloneBatchSettings` → `cloneSettings`.
- **UI**: Toolbars y headers unificados a 45px de altura across Ubicaciones, Formatos y Volantes.

### Added
- **Formatos (zoom)**: Slider de zoom con rango clampado (25–300%), step fino de 10 y input numérico editable, reemplazando los botones fijos de ±25%.
- **Ubicaciones (panel de resultado)**: El panel muestra las filas omitidas por error (nota amber) y un estado "completado con errores" cuando todas las filas fallan.
- **Fuente Inter**: Preconnect y carga de Inter desde Google Fonts en `index.html`.

## [0.10.13] — 2026-06-26

### Fixed
- **Panel Aviso de Corte (batching)**: Restaurado el agrupamiento original de 4 imágenes por panel. Un cambio en v0.6.10 había roto la lógica de `build_panels()`, creando un panel por cada fila del Excel en lugar de agrupar las imágenes coincidentes en bloques de 4, lo que provocaba que las imágenes solo aparecieran en la primera posición del grid.
- **Panel Aviso de Corte (exportación grande)**: Añadido parámetro `output_path` para que el backend escriba el DOCX/PDF directamente a disco en lugar de devolver ~180MB de base64 por el pipe IPC, lo que causaba el error "Response too large" con 200+ imágenes. El frontend usa `dialogSave` de Electron para que el usuario elija la ruta de guardado.
- **Panel Aviso de Corte (layout PDF/preview)**: Alineadas las dimensiones de las fotos en el PDF y la vista previa con las del DOCX, cambiando de `width:100%; height:100%` a `7.36cm × 9.82cm` fijos.
- **Panel Aviso de Corte (logo PDF)**: Restaurada la altura del `.logo-box` (1.5cm) que fue removida accidentalmente, causando que el div colapsara y el logo no se renderizara. Aumentado el ancho del logo de 5.49cm a 5.76cm en los tres formatos (DOCX, PDF, preview). El límite de 1.5cm es el máximo que WeasyPrint tolera sin generar páginas extra.
- **Panel Aviso de Corte (páginas en blanco)**: Reemplazado `doc.add_page_break()` por la propiedad XML `<w:pageBreakBefore/>` en la primera celda de cada tabla subsiguiente, eliminando los párrafos vacíos que Word renderizaba como páginas en blanco entre paneles. Un export de 54 paneles ahora genera exactamente 54 páginas.
- **Panel Aviso de Corte (preview)**: Reducido el padding superior del preview debajo de la barra de herramientas.

## [0.10.12] — 2026-06-25

### Fixed
- **Backend empaquetado (PyInstaller)**: El backend crasheaba al arranque en los builds empaquetados (v0.10.10–v0.10.11) por `ModuleNotFoundError: No module named 'pandas._config.localization'`. El `backend.spec` listaba manualmente unos pocos hiddenimports de pandas, openpyxl, weasyprint, PIL, lxml, pypdf, jinja2, python-docx y jsonschema, dejando fuera submódulos cargados dinámicamente. Reemplazada la lista manual por `collect_submodules()` para cada paquete pesado, asegurando que TODOS los submódulos se empaqueten.
- **Backend empaquetado**: Removidas las exclusiones de `pandas._testing`, `pandas.io.json`, `pandas.io.parquet` y `pandas.io.sql` del `excludes` del spec, porque pandas las importa internamente y su exclusión causaba `ModuleNotFoundError` al arranque.
- **WeasyPrint en build empaquetado**: `urllib.request.HTTPSHandler` no estaba disponible en el build empaquetado porque `strip=True` corrompía las DLLs nativas de SSL (`_ssl.pyd`, `libssl-3.dll`, `libcrypto-3.dll`). Cambiado `strip=False` y añadidas las DLLs de SSL a `binaries` y `upx_exclude` para que WeasyPrint pueda generar PDFs correctamente.
- **Reportes Generador (plantillas)**: Las plantillas no aparecían en la herramienta porque el backend no arrancaba en el build empaquetado. Con el fix del spec, `templates_list` ahora devuelve las 14 plantillas correctamente.
- **Aviso de Corte (Excel)**: No se podía cargar el Excel porque el backend no respondía. Con el fix del spec, `panel_aviso_corte_parse_excel` funciona correctamente en el build empaquetado.
- **IPC**: Todos los problemas de IPC en el build empaquetado eran consecuencia directa del crash del backend al arranque. Con el fix del spec, el backend arranca, reporta `ready` y todas las llamadas IPC funcionan.

## [0.10.11] — 2026-06-25

### Added
- Reportes de Campo: persistencia de hojas por plantilla en IndexedDB, con tests de serialización de fotos.
- Panel Aviso de Corte: vista previa inmediata por fila de Excel (`excelPreview`) y auto-selección de columnas clave (`ID`) y dirección.

### Fixed
- Ubicaciones: incluir `assets/ubicaciones` en el spec de PyInstaller para que el instalador empaquetado tenga los recursos necesarios.
- Preview Panel: esperar a que el backend esté `ready` antes de llamar a `templates_list`, evitando fallos IPC al arranque.
- Panel Aviso de Corte: corregida vista previa vacía tras importar Excel sin imágenes emparejadas aún.

## [0.10.10] — 2026-06-23

### Added
- Nueva herramienta de Ubicaciones: genera reportes con capturas de Google Maps a partir de un Excel de coordenadas. Backend handler con Playwright persistente, vista frontend con sidebar, dropzone de Excel, selector de formatos y vista previa en tiempo real.
- Pre-warming del navegador Playwright al arranque del backend (`warmup_preview_browser`) para que la primera captura de mapas sea instantánea.
- Lazy-load de thumbnails con `IntersectionObserver` para evitar abrir cientos de `file://` handles simultáneamente en la vista de conversión.

### Changed
- UI de Ubicaciones rediseñada para un look profesional: sidebar en columna flex con header fijo, secciones de config scrollables, botón de generar sticky, labels estilo eyebrow, dropzone con más padding, tarjetas de formato con padding e indicador activo/inactivo consistente.
- Eliminado el debounce de 300ms en la vista previa de Ubicaciones: las peticiones ahora se disparan inmediatamente al cambiar Excel o formato, manteniendo el anti-race-condition con `fetchIdRef`.
- Vista previa unificada WYSIWYG: la exportación reutiliza el navegador Playwright persistente y el cache de mapas con resolución, calibrando el layout a las plantillas de referencia.
- Eliminado el debounce de 300ms en `UbicacionesView.tsx` para preview en tiempo real.
- Optimizaciones de rendimiento (end-to-end audit): cache de `pin.png` a nivel módulo, regex patterns hoisted a nivel módulo en `technical_reports.py`, cache de `load_patterns()` con invalidación, `import psutil` a nivel módulo, `useCallback` estable en `App.tsx`.

### Fixed
- Concorrencia de Playwright: reemplazado `RLock` por un single-thread executor para garantizar afinidad de hilo en la API sync de Playwright, evitando el crash "Sync API inside the asyncio loop" al togglear formatos o navegar filas rápido.
- Acceso serializado a la `Page` de Playwright persistente compartida entre hilos del `ThreadPoolExecutor` (light_workers=4).
- Reducción del wait de captura de mapas de 1200ms a 800ms aprovechando el navegador pre-warmed con Google Maps cacheado.
- Edge Functions: agregado manejo de `OPTIONS` y headers CORS para que `supabase.functions.invoke` funcione desde el frontend en modo dev (antes fallaba con 405 en preflight).
- Panel de admin: reemplazados `supabase.auth.admin.createUser/deleteUser` por Edge Functions (`admin-create-user`, `admin-delete-user`) que validan rol admin con `SUPABASE_SERVICE_ROLE_KEY`, ya que la service_role no está disponible en el frontend.

## [0.10.9] — 2026-06-22

### Fixed
- Supabase en builds de CI: el workflow `release.yml` no pasaba `VITE_SUPABASE_URL` ni `VITE_SUPABASE_ANON_KEY` al paso `Build Frontend`, por lo que Vite embebía `undefined` en el bundle y la app instalada mostraba "Supabase no configurado" al intentar ingresar. Agregadas las variables desde GitHub Secrets al paso de build.
- `supabase.ts`: en builds de producción, si faltan las variables de entorno ahora se lanza un error explícito en lugar de un `console.warn` silencioso, para que el CI falle antes de publicar un instalador roto.

## [0.10.8] — 2026-06-22

### Fixed
- Empaquetado de la app: `electron-builder.yml` no incluía la carpeta `shared/` dentro del `app.asar`, por lo que `electron/dialog-handlers.js` crasheaba al arrancar la app instalada con `Error: Cannot find module '../shared/html-sanitizer'`. Agregada la inclusión `- "shared/**/*"` a la lista de `files`.

## [0.10.7] — 2026-06-22

### Fixed
- Workflow de Release (Windows): agregado step de instalación de Pango/GTK vía MSYS2 antes de `pip install`, para que WeasyPrint encuentre `libgobject-2.0-0` y los tests de `render_pdf` pasen en CI. Antes, los 4 tests de PDF fallaban con `OSError: cannot load library 'libgobject-2.0-0'` y bloqueaban el build del installer.
- Workflows de CI y Release: bump de Node 18 → 20. Vitest 4 depende de `vite@8` → `rolldown`, que importa `styleText` desde `node:util` (solo disponible en Node ≥ 20.12). Node 18 está EOL desde abril 2025.

## [0.10.6] — 2026-06-22

### Fixed
- Agregada dependencia de desarrollo `hypothesis>=6.100.0` para resolver `ModuleNotFoundError` en CI durante la recolección de tests de `tests/panel_aviso_corte`.

## [0.10.5] — 2026-06-22

### Added
- Nuevos componentes de mapeo visual para formatos (MappingColorField, MappingOverlay, MappingPreviewPanel).
- Soporte para exportación de reportes técnicos con grid 3x2 dinámico y stretch de imágenes.
- Nuevos tests para mapeo de formatos, optimizador de imágenes y manejo de diálogos de Electron.
- Assets de registro: imagen y video de sign-up.

### Changed
- Mejoras en el backend de reportes, formatos, sellador y optimizador de imágenes.
- Refactor del IPC de Electron y manejo de ventanas.
- Actualización de dependencias en frontend y .gitignore para archivos temporales/caché.
- Limpieza de credenciales de Supabase en `.env.example` mediante reescritura de historial.
- Actualización de versiones a `0.10.5` en todos los manifiestos del proyecto.

### Fixed
- Correcciones en la UI de formatos, sidebar y optimizador.
- Ajustes en locales y sanitización de HTML compartido.

## [1.10.5] — 2025-06-01

### Fixed
- Correcciones menores en el backend de procesamiento de imágenes.

### Changed
- Actualización de dependencias.

## [1.10.4] — 2025-05-15

### Fixed
- Corrección en el manejador de formatos para exports Excel.

## [1.10.3] — 2025-05-01

### Added
- Nueva funcionalidad de informes técnicos con exportación a PDF/Excel.

### Fixed
- Corrección en la asignación de renombrado por lotes.

## [1.10.2] — 2025-04-15

### Changed
- Mejoras en la UI de conversión con soporte para arrastrar y soltar.

## [1.10.1] — 2025-04-01

### Fixed
- Correcciones en el spawned de backend y manejo de errores de IPC.

## [1.10.0] — 2025-03-15

### Added
- Soporte para múltiples formatos de salida (PNG, JPG, WEBP, BMP, TIFF).
- Renombrado por lotes con patrones personalizados.
- Tema oscuro completo.
- Auto-actualizador integrado (electron-updater).

### Changed
- Migración a React 18 + TypeScript + Vite + TailwindCSS.
- Arquitectura IPC renovada con backend Python separado.
