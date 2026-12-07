### Changed

- Las animaciones de la interfaz (login, bienvenida de espacios, reportes de campo y tutorial) pasan de framer-motion a un motor propio de ~650 líneas que cubre exactamente lo que la app usa: transiciones CSS para tweens, solver analítico de resortes (incluido el subamortiguado con stiffness/damping) y presencia para salidas. La dependencia framer-motion (~77 KB min) sale de la instalación sin cambios visuales esperados.
