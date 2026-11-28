### Fixed

- Al cerrar la app con un Canvas sin guardar, un guardado fallido ahora mantiene la app abierta en vez de reportar éxito y perder la edición.
- Los documentos Canvas y Design creados por una versión más reciente de Antares ya no se degradan en silencio: se rechazan con un error explícito y el archivo original queda intacto, evitando que una sincronización entre dispositivos sobrescriba el documento con una copia reducida.
- Un almacén de informes con un formato incompatible se preserva con copia de seguridad y error explícito en vez de abrirse vacío y sobrescribirse.
- Cancelar una conversión espera a que los trabajos en curso terminen antes de reportar el cierre, así no aparecen archivos escritos después de que la interfaz dio el trabajo por cancelado.
- Instalar una actualización descargada primero espera el guardado del Canvas; si el guardado falla, el instalador no se lanza y la edición queda a salvo.
