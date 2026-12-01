from __future__ import annotations

from backend.core.exceptions import AntaresError


class PanelAvisoCorteError(AntaresError, ValueError):
    pass


class InvalidExcelError(PanelAvisoCorteError):
    pass


class InvalidMatchRuleError(PanelAvisoCorteError):
    pass


class InvalidPanelError(PanelAvisoCorteError):
    pass


class RenderingError(PanelAvisoCorteError):
    pass
