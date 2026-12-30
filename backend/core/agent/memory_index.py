"""Índice FTS5 derivado de memory.json para la búsqueda híbrida de la memoria.

memory.json sigue siendo la fuente de verdad: el índice se reconstruye si falta o cambia de esquema y se
sincroniza por firma de contenido. Si SQLite no trae FTS5 o el índice falla, ``rank`` devuelve None y la
memoria vuelve a la búsqueda por palabras exactas. Los embeddings se activan desde la app o el entorno.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import sqlite3
import urllib.request
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from typing import NamedTuple

from backend.core.agent import memory_embeddings
from backend.core.agent.memory_safety import contains_credentials

logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1
SCHEMA = """
DROP TABLE IF EXISTS memory_fts;
DROP TABLE IF EXISTS memory_vec;
CREATE VIRTUAL TABLE memory_fts USING fts5(
    id UNINDEXED, sig UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
);
CREATE TABLE memory_vec (id TEXT PRIMARY KEY, sig TEXT NOT NULL, vec TEXT NOT NULL);
"""
KIND_WEIGHTS = {"fact": 1.5, "preference": 1.5, "procedure": 1.2, "journal": 1.0}
RRF_K = 60
SEMANTIC_MIN = 0.35
_STOP = frozenset({"los", "las", "del", "una", "uno", "unos", "unas", "para", "por", "con", "que", "como", "este",
                   "esta", "estos", "estas", "ese", "esa", "sus", "mas", "muy", "sin", "sobre", "entre", "the",
                   "and", "for"})

Embedder = Callable[[list[str]], list[list[float]]]


class Doc(NamedTuple):
    kind: str
    title: str
    body: str
    age_days: float
    key: str


@dataclass(frozen=True)
class Provider:
    identity: str
    request: Embedder

    def __call__(self, texts: list[str]) -> list[list[float]]:
        return self.request(texts)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def _embedding_settings(model: str | None, key: str | None) -> tuple[str, str]:
    if model is None:
        model = os.getenv("ANTARES_MEMORY_EMBEDDINGS_MODEL", "")
    if key is None:
        key = os.getenv("ANTARES_MEMORY_EMBEDDINGS_KEY", "")
    return model, key


def _append_embeddings(rows: object, batch_size: int, vectors: list[list[float]]) -> None:
    if not isinstance(rows, list) or len(rows) != batch_size or not all(isinstance(r, dict) for r in rows):
        raise ValueError("Respuesta de embeddings incompleta")
    for i, row in enumerate(sorted(rows, key=lambda r: int(r.get("index", 0)))):
        vector = [float(x) for x in row["embedding"]]
        if (int(row.get("index", i)) != i or not vector or not all(map(math.isfinite, vector))
                or (vectors and len(vector) != len(vectors[0]))):
            raise ValueError("Vector no válido")
        vectors.append(vector)


def _http_embedder(url: str, model: str | None = None, key: str | None = None) -> Embedder:
    model, key = _embedding_settings(model, key)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())

    def embed(texts: list[str]) -> list[list[float]]:
        vectors: list[list[float]] = []
        for offset in range(0, len(texts), 48):
            batch = texts[offset:offset + 48]
            request = urllib.request.Request(
                url, data=json.dumps({"model": model, "input": batch}).encode("utf-8"),
                headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {key}"} if key else {})})
            with opener.open(request, timeout=5) as response:
                rows = json.loads(response.read(16_000_000))["data"]
            _append_embeddings(rows, len(batch), vectors)
        return vectors

    return Provider(hashlib.sha256(f"{url}\0{model}".encode()).hexdigest(), embed)


def active_embedder() -> Embedder | None:
    config = memory_embeddings.configuration()
    if not config["enabled"]:
        return None
    if config.get("environment"):
        return _http_embedder(config["url"])
    return _http_embedder(config["url"], config["model"], config["key"])


def _sig(doc: Doc) -> str:
    return hashlib.sha1(f"{doc.kind}\0{doc.title}\0{doc.body}".encode()).hexdigest()[:16]


def _terms(query_key: str) -> list[str]:
    terms: set[str] = set()
    for word in query_key.split():
        if len(word) < 3 or word in _STOP:
            continue
        if len(word) > 5 and word.endswith("es"):
            word = word[:-2]
        elif len(word) > 4 and word.endswith("s"):
            word = word[:-1]
        terms.add(word)
    return sorted(terms)


def _alternatives(term: str) -> tuple[str, ...]:
    if term in {"inform", "report"}:
        return (term, "reporte" if term == "inform" else "informe")
    for group in (("informe", "reporte"), ("acordamo", "decidimo", "convinimo", "acuerdo", "decision"),
                  ("presupuesto", "cotizacion"), ("correo", "email")):
        if term in group:
            return group
    return (term,)


def _hit(term: str, tokens: list[str]) -> bool:
    return any(token.startswith(term) if len(term) >= 4 else token == term for token in tokens)


def _norm(vector: list[float]) -> float:
    return math.sqrt(sum(value * value for value in vector))


def _cosine(a: list[float], b: list[float]) -> float:
    if len(a) != len(b):
        raise ValueError("Dimensiones de embeddings incompatibles")
    norm = _norm(a) * _norm(b)
    return sum(x * y for x, y in zip(a, b, strict=False)) / norm if norm else 0.0


_session_vectors: OrderedDict[bytes, list[float]] = OrderedDict()
_vector_lock = Lock()


def session_similarity(query: str, texts: list[str]) -> list[float]:
    embed = active_embedder()
    if embed is None:
        return []
    from .memory import _SECRET_RE
    if contains_credentials(query, _SECRET_RE):
        return [0.0] * len(texts)
    masked = re.compile(r"""(?i)\b(?:password|contraseña|clave|token|api[_ -]?key|secret)["']?\s*[:=]\s*["']?\[REDACTADO\]""")
    texts = ["[REDACTADO]" if contains_credentials(masked.sub("", text), _SECRET_RE) else text for text in texts]
    identity = getattr(embed, "identity", "custom")
    keys = [hashlib.sha256(f"{identity}\0{text}".encode()).digest() for text in [query, *texts]]
    with _vector_lock:
        vectors = {key: _session_vectors[key] for key in keys if key in _session_vectors}
        for key in vectors:
            _session_vectors.move_to_end(key)
    missing = {k: t for k, t in zip(keys, [query, *texts], strict=True) if k not in vectors}
    if missing:
        fresh = dict(zip(missing, embed(list(missing.values())), strict=True))
        vectors.update(fresh)
        with _vector_lock:
            _session_vectors.update(fresh)
            while len(_session_vectors) > 512:
                _session_vectors.popitem(last=False)
    scores = [_cosine(vectors[keys[0]], vectors[key]) for key in keys[1:]]
    return [score if text != "[REDACTADO]" and score >= SEMANTIC_MIN else 0.0
            for score, text in zip(scores, texts, strict=True)]


class MemoryIndex:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._conn: sqlite3.Connection | None = None
        self._signatures: dict[str, str] = {}
        self._failed = False

    def close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    def _connect(self) -> sqlite3.Connection | None:
        if self._failed:
            return None
        if self._conn is None:
            conn = None
            try:
                conn = sqlite3.connect(self._path, check_same_thread=False)
                conn.execute("PRAGMA secure_delete = ON")
                if conn.execute("PRAGMA user_version").fetchone()[0] != SCHEMA_VERSION:
                    conn.executescript(SCHEMA)
                    conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                    conn.commit()
                self._signatures = dict(conn.execute("SELECT id, sig FROM memory_fts").fetchall())
                self._conn = conn
            except sqlite3.Error as err:
                logger.warning("Índice FTS5 de memoria no disponible; se usa la búsqueda por palabras: %s", err)
                self._failed = True
                return None
            finally:
                if self._conn is None and conn is not None:
                    conn.close()
        return self._conn

    def purge(self, item_id: str) -> None:
        if not self._path.exists():
            return
        conn = self._connect()
        if conn is None:
            raise ValueError("No se puede limpiar el índice de memoria. El recuerdo se conserva.")
        try:
            with conn:
                conn.execute("DELETE FROM memory_vec WHERE id = ?", (item_id,))
                conn.execute("DELETE FROM memory_fts WHERE id = ?", (item_id,))
                # @external(SQLite) FTS5 conserva términos de versiones anteriores en segmentos hasta reconstruirlos.
                conn.execute("INSERT INTO memory_fts(memory_fts) VALUES('rebuild')")
            self._signatures.pop(item_id, None)
            conn.execute("VACUUM")
        except sqlite3.Error as err:
            raise ValueError("No se pudo limpiar el índice de memoria. El recuerdo se conserva.") from err

    def sync(self, docs: dict[str, Doc]) -> bool:
        conn = self._connect()
        if conn is None:
            return False
        try:
            want = {item_id: _sig(doc) for item_id, doc in docs.items()}
            have = self._signatures
            stale = [(item_id,) for item_id, sig in have.items() if want.get(item_id) != sig]
            fresh = [item_id for item_id, sig in want.items() if have.get(item_id) != sig]
            if stale or fresh:
                with conn:
                    conn.executemany("DELETE FROM memory_fts WHERE id = ?", stale)
                    conn.executemany("DELETE FROM memory_vec WHERE id = ?", stale)
                    conn.executemany("INSERT INTO memory_fts (id, sig, title, body) VALUES (?, ?, ?, ?)",
                                     [(i, want[i], docs[i].title, docs[i].body) for i in fresh])
            self._signatures = want
            return True
        except sqlite3.Error as err:
            logger.warning("No se pudo sincronizar el índice de memoria: %s", err)
            return False

    def _hybrid_rank(self, conn: sqlite3.Connection, query: str, docs: dict[str, Doc], allowed: set[str],
                     lexical: dict[str, tuple[float, str]]) -> dict[str, tuple[float, str]]:
        embed = active_embedder() if allowed else None
        if embed is None:
            return lexical
        try:
            from .memory import _SECRET_RE
            if contains_credentials(query, _SECRET_RE):
                return lexical
            semantic = self._semantic(conn, embed, query, docs, allowed)
        except (OSError, ValueError, KeyError, TypeError, OverflowError, sqlite3.Error) as err:
            logger.warning("Embeddings de memoria no disponibles; se usa solo FTS5: %s", type(err).__name__)
            return lexical
        fused: dict[str, float] = {}
        for order in (sorted(lexical, key=lambda i: -lexical[i][0]), semantic):
            for position, item_id in enumerate(order):
                fused[item_id] = fused.get(item_id, 0.0) + 1 / (RRF_K + position + 1)
        return {item_id: (score, lexical.get(item_id, (0.0, ""))[1]) for item_id, score in fused.items()}

    def rank(self, query: str, query_key: str, docs: dict[str, Doc],
             allowed: set[str]) -> dict[str, tuple[float, str]] | None:
        """Puntúa los recuerdos permitidos: BM25 + cobertura + tipo + recencia, fusionado por RRF con embeddings."""
        terms = _terms(query_key)
        if not terms or not self.sync(docs):
            return None
        conn = self._connect()
        if conn is None:
            return None
        groups = [_alternatives(term) for term in terms]
        expanded = sorted({word for group in groups for word in group})
        match = " OR ".join(f'"{term}"*' if len(term) >= 4 else f'"{term}"' for term in expanded)
        try:
            rows = conn.execute("SELECT id, bm25(memory_fts, 0, 0, 3.0, 1.0), "
                                "snippet(memory_fts, -1, '**', '**', '…', 12) FROM memory_fts "
                                "WHERE memory_fts MATCH ?", (match,)).fetchall()
        except sqlite3.Error as err:
            logger.warning("Falló la consulta FTS5 de memoria: %s", err)
            return None
        phrase = len(query_key.split()) > 1
        lexical: dict[str, tuple[float, str]] = {}
        for item_id, bm25, snippet in rows:
            doc = docs.get(item_id)
            if doc is None or item_id not in allowed:
                continue
            tokens = doc.key.split()
            coverage = sum(any(_hit(term, tokens) for term in group) for group in groups) / len(terms)
            relevance = max(0.0, -float(bm25))
            score = coverage + (0.5 if phrase and query_key in doc.key else 0.0) + 0.5 * relevance / (relevance + 1)
            score *= KIND_WEIGHTS.get(doc.kind, 1.0) * (0.6 + 0.4 / (1 + doc.age_days / 30))
            lexical[item_id] = (score, str(snippet or ""))
        return self._hybrid_rank(conn, query, docs, allowed, lexical)

    def _semantic(self, conn: sqlite3.Connection, embed: Embedder, query: str, docs: dict[str, Doc],
                  allowed: set[str]) -> list[str]:
        ids = sorted(i for i in allowed if i in docs)
        identity = getattr(embed, "identity", "custom")
        sigs = {i: identity + _sig(docs[i]) for i in ids}
        vectors = {i: json.loads(vec) for i, sig, vec in conn.execute("SELECT id, sig, vec FROM memory_vec")
                   if sigs.get(i) == sig}
        missing = [i for i in ids if i not in vectors]
        if missing:
            fresh = embed([f"{docs[i].title}\n{docs[i].body}" for i in missing])
            with conn:
                conn.executemany("INSERT OR REPLACE INTO memory_vec (id, sig, vec) VALUES (?, ?, ?)",
                                 [(i, sigs[i], json.dumps(v)) for i, v in zip(missing, fresh, strict=True)])
            vectors.update(zip(missing, fresh, strict=True))
        target = embed([query])[0]
        scored = [(_cosine(target, vectors[i]), i) for i in ids]
        return [i for similarity, i in sorted(scored, reverse=True) if similarity >= SEMANTIC_MIN]
