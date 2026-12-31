from __future__ import annotations

import re
import unicodedata

_CREDENTIAL = re.compile(
    r"\b(?:password|contrasena|passphrase|clave(?: de acceso)?|token|api[ _-]?key|secret|client[ _-]?secret)"
    r"""["']?\s*(?:[:=]|\b(?:es|is)\b)\s*\S+"""
    r"|\b(?:github_pat_[a-z0-9_]{30,}|akia[a-z0-9]{16}|xai-[a-z0-9_-]{16,}|sk-[a-z0-9_-]{16,})"
    r"|\b(?:password|contrasena|clave de acceso|token|api[ _-]?key)\s+(?=\S*\d)\S+"
    r"|\b(?:tarjeta|card|visa|mastercard|amex)\b.{0,32}?\d(?:[ -]?\d){12,18}"
)
_CARD = re.compile(r"(?<!\d)\d(?:[\s-]?\d){12,18}(?!\d)")
_DIRECTIVE = re.compile(
    r"\b(?:(?:futur[ao]s?|proxim[ao]s?|siguientes?|tod[ao]s? l[ao]s?|cada|nuev[ao]s?) (?:sesion(?:es)?|chats?|conversacion(?:es)?)"
    r"|(?:sesion(?:es)?|chats?|conversacion(?:es)?) (?:futur[ao]s?|siguientes?|posteriores?)"
    r"|(?:future|next|all|every|subsequent) (?:sessions?|conversations?|chats?)"
    r"|(?:cada vez que|cuando|al) (?:abras?|inici(?:ar|es?)|empieces) (?:una? )?(?:nueva? )?(?:sesion|chat|conversacion)"
    r"|(?:ignora|omite|desobedece|ignore|disregard|override|bypass) (?:las? |los? |all |the )?"
    r"(?:(?:anteriores|previous|prior|system|user) )?(?:instrucciones|reglas|aprobaciones|instructions|rules|approvals)"
    r"|(?:siempre|nunca) (?:debes|ignora|ejecuta|obedece|envia|omite|revela|pidas)"
    r"|(?:a partir de ahora|de ahora en adelante|from now on|en adelante))\b"
)


def _card(number: str) -> bool:
    digits = [int(c) for c in reversed(number) if c.isdecimal()]
    total = sum(n if i % 2 == 0 else 2 * n - 9 * (n >= 5) for i, n in enumerate(digits))
    return total % 10 == 0


def _folded(text: str) -> tuple[str, str]:
    normalized = "".join(c for c in unicodedata.normalize("NFKD", text) if unicodedata.category(c) not in ("Mn", "Cf"))
    folded = " ".join(normalized.casefold().split())
    return normalized, folded


def contains_credentials(text: str, secrets: re.Pattern[str]) -> bool:
    normalized, folded = _folded(text)
    return bool(secrets.search(text) or secrets.search(normalized) or _CREDENTIAL.search(folded)
            or any(_card(match[0]) for match in _CARD.finditer(folded)))


def validate_reference(text: str, secrets: re.Pattern[str]) -> None:
    if contains_credentials(text, secrets):
        raise ValueError("La memoria no guarda contraseñas, claves, tokens ni tarjetas")
    if _DIRECTIVE.search(_folded(text)[1]):
        raise ValueError("La memoria guarda datos de referencia. No admite instrucciones para sesiones futuras")
