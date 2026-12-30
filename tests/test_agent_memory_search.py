import sqlite3
from contextlib import closing
from datetime import date, datetime, time, timedelta

import pytest

from backend.core.agent import agent, memory, memory_index

VERSIONS = {"document_generate": "v1"}
pytestmark = [
    pytest.mark.filterwarnings("error::ResourceWarning"),
    pytest.mark.filterwarnings("error::pytest.PytestUnraisableExceptionWarning"),
]


@pytest.fixture()
def store(tmp_path, monkeypatch, request):
    instance = agent.AgentStore(tmp_path)
    monkeypatch.setattr(agent, "get_agent_store", lambda: instance)
    monkeypatch.setattr(memory, "_stores", {})
    monkeypatch.delenv("ANTARES_MEMORY_EMBEDDINGS", raising=False)
    request.addfinalizer(memory.close_memory_stores)
    return instance


@pytest.fixture()
def reopen_memory(tmp_path, request):
    def reopen():
        reopened = memory.MemoryStore(tmp_path)
        request.addfinalizer(reopened.close)
        return reopened

    return reopen


def _ids(results):
    return [item["id"] for item in results]


def _indexed(tmp_path):
    with closing(sqlite3.connect(tmp_path / "memory_index.sqlite")) as conn:
        return {row[0] for row in conn.execute("SELECT id FROM memory_fts")}


def test_entity_aliases_are_indexed_and_follow_edits(store, reopen_memory):
    mem = memory.memory_for(store)
    entity = mem.remember("s1", {"kind": "entity", "title": "La Ribera", "content": "Sector cuatro",
                                 "entity_type": "OBRA", "aliases": ["Reservório", "R4"]})
    for query in ("reservorio", "R4"):
        assert _ids(mem.search(query, kind="entity")) == [entity["id"]]
    assert "**Reservório**" in mem.search("reservorio")[0]["snippet"]
    assert mem.search("reservorio", kind="fact") == []
    edited = mem.update(entity["id"], {"action": "edit", "aliases": ["Cisterna"]})
    reopened = reopen_memory()
    assert reopened.search("reservorio") == []
    assert _ids(reopened.search("cisterna")) == [edited["id"]]


@pytest.mark.parametrize("fallback", [False, True])
def test_workstream_needs_follow_search_scope_and_status(store, reopen_memory, monkeypatch, fallback):
    mem = memory.memory_for(store)
    mem.context("s1", "", {}, profile_id="owner")
    work = mem.remember("s1", {"kind": "workstream", "title": "Entrega", "content": "Montaje",
                               "status": "necesita_usuario", "needs": "Tornillo azul", "next_step": "Ensamblar"})
    reopened = reopen_memory()
    if fallback:
        monkeypatch.setattr(reopened._index, "_failed", True)
    results = reopened.search("tornillo", session_id="s1", profile_id="owner")
    assert _ids(results) == [work["id"]]
    if not fallback:
        assert "**Tornillo**" in results[0]["snippet"]
    assert reopened.search("tornillo", session_id="s2", profile_id="other") == []
    assert not reopened.context("s2", "tornillo", {}, profile_id="other")["matched"]
    reopened.update(work["id"], {"action": "edit", "workstream_status": "activo"})
    assert reopened.search("tornillo") == []
    assert _ids(reopened.search("ensamblar")) == [work["id"]]


def test_workstream_match_uses_only_the_visible_summary(store, monkeypatch):
    mem = memory.memory_for(store)
    work = mem.remember("s1", {"kind": "workstream", "title": "Entrega", "content": "Montaje",
                               "status": "necesita_usuario", "needs": "Tornillo azul", "next_step": "Ensamblar"})
    assert mem.context("s1", "tornillo", {})["matched"]
    assert mem.context("s1", "entrega", {})["matched"]
    for query in ("montaje", "ensamblar", "usuario"):
        assert not mem.context("s1", query, {})["matched"]
    mem.update(work["id"], {"action": "edit", "workstream_status": "activo"})
    assert mem.context("s1", "ensamblar", {})["matched"]
    assert not mem.context("s1", "tornillo", {})["matched"]
    monkeypatch.setattr(memory, "WORKSTREAM_CHARS", 1)
    omitted = mem.context("s1", "ensamblar", {})
    assert omitted["items"] == [] and not omitted["matched"]


def test_search_tolerates_accents_plurals_prefixes_and_highlights(store):
    mem = memory.memory_for(store)
    billing = mem.remember("s1", {"kind": "fact", "title": "Facturación electrónica",
                                  "content": "El RUC se valida antes de emitir"})
    report = mem.remember("s1", {"kind": "fact", "title": "Reporte mensual", "content": "Se envía el día 5"})
    assert _ids(mem.search("facturacion", session_id="s1")) == [billing["id"]]
    assert _ids(mem.search("FACTURAS", session_id="s1")) == [billing["id"]]
    assert _ids(mem.search("reportes", session_id="s1")) == [report["id"]]
    assert _ids(mem.search("electr", session_id="s1")) == [billing["id"]]
    found = mem.search("facturación", session_id="s1")[0]
    assert "**Facturación**" in found["snippet"]


def test_phrase_and_kind_weights_order_results(store):
    mem = memory.memory_for(store)
    old = date.today() - timedelta(days=3)
    journal = mem.remember("s1", {"kind": "journal", "title": "Informe mensual de cortes",
                                  "content": "Se revisó el informe mensual", "date": old.isoformat()})
    scattered = mem.remember("s1", {"kind": "fact", "title": "Cortes", "content": "El informe va con anexo mensual"})
    phrase = mem.remember("s1", {"kind": "fact", "title": "Informe mensual", "content": "Plantilla de cortes A4"})
    pref = mem.remember("s1", {"kind": "preference", "title": "Viñetas", "content": "Sin relación"})
    results = _ids(mem.search("informe mensual", session_id="s1"))
    assert results[0] == phrase["id"]
    assert results.index(scattered["id"]) < results.index(journal["id"])
    assert pref["id"] not in results


def test_index_follows_edit_expiry_delete_and_supersede(store, tmp_path):
    mem = memory.memory_for(store)
    fact = mem.remember("s1", {"kind": "fact", "title": "Proveedor", "content": "Papelera Andina"})
    gone = mem.remember("s1", {"kind": "fact", "title": "Temporal", "content": "Clave de obra caducable"})
    old = mem.remember("s1", {"kind": "fact", "title": "Precio", "content": "Tarifa vieja"})
    assert _indexed(tmp_path) == {fact["id"], gone["id"], old["id"]}
    mem.update(fact["id"], {"action": "edit", "content": "Imprenta Sol"})
    assert mem.search("andina", session_id="s1") == []
    assert _ids(mem.search("imprenta", session_id="s1")) == [fact["id"]]
    mem._items[gone["id"]]["expires_at"] = 1
    assert mem.search("caducable", session_id="s1") == []
    assert gone["id"] not in _indexed(tmp_path)
    new = mem.remember("s1", {"kind": "fact", "title": "Precio nuevo", "content": "Tarifa actual",
                              "supersedes": old["id"]})
    assert _ids(mem.search("tarifa", session_id="s1")) == [new["id"]]
    mem.delete(fact["id"])
    assert fact["id"] not in _indexed(tmp_path)
    assert _indexed(tmp_path) == {new["id"]}


def test_migration_rebuilds_the_index_from_memory_json(store, tmp_path, reopen_memory):
    mem = memory.memory_for(store)
    fact = mem.remember("s1", {"kind": "fact", "title": "Sucursal", "content": "Arequipa"})
    with closing(sqlite3.connect(tmp_path / "memory_index.sqlite")) as conn, conn:
        conn.execute("DELETE FROM memory_fts")
        conn.execute("PRAGMA user_version = 0")
    reloaded = reopen_memory()
    assert _ids(reloaded.search("arequipa", session_id="s1")) == [fact["id"]]
    assert _indexed(tmp_path) == {fact["id"]}
    with closing(sqlite3.connect(tmp_path / "memory_index.sqlite")) as conn, conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == memory_index.SCHEMA_VERSION


def test_closing_memory_stores_releases_the_index_and_persists_memory(store):
    mem = memory.memory_for(store)
    fact = mem.remember("s1", {"kind": "fact", "title": "Sucursal", "content": "Arequipa"})
    conn = mem._index._conn
    assert conn is not None
    memory.close_memory_stores()
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        conn.execute("SELECT 1")
    memory.close_memory_stores()

    reopened = memory.memory_for(store)
    assert reopened is not mem
    assert _ids(reopened.search("arequipa", session_id="s1")) == [fact["id"]]


def test_falls_back_to_word_search_without_fts5(store, monkeypatch, tmp_path, request):
    conn = sqlite3.connect(tmp_path / "memory_index.sqlite", check_same_thread=False)
    request.addfinalizer(conn.close)
    monkeypatch.setattr(memory_index.sqlite3, "connect", lambda *args, **kwargs: conn)
    monkeypatch.setattr(memory_index, "SCHEMA", memory_index.SCHEMA.replace("fts5(", "fts_missing("))
    mem = memory.memory_for(store)
    report = mem.remember("s1", {"kind": "fact", "title": "Reporte mensual", "content": "Se envía el día 5"})
    found = mem.search("reporte", session_id="s1")
    assert _ids(found) == [report["id"]] and "snippet" not in found[0]
    assert mem.search("reportes", session_id="s1") == []
    assert report["id"] in mem.context("s1", "reporte mensual", VERSIONS)["items"]
    with pytest.raises(sqlite3.ProgrammingError, match="closed"):
        conn.execute("SELECT 1")


def test_mmr_reuses_words_and_keeps_stable_ties(monkeypatch):
    words = memory._words
    calls = []

    def counted(text):
        calls.append(text)
        return words(text)

    monkeypatch.setattr(memory, "_words", counted)
    candidates = [
        (10, {"title": "Informe de obra", "updated_at": 1}),
        (10, {"title": "Obra informe", "updated_at": 2}),
        (9, {"title": "Informe de obra semanal"}),
        (8, {"title": "Plano"}),
        (8, {"title": "Costo"}),
        (1, {"title": "a"}),
        (1, {"title": "b"}),
    ]
    ordered = list(memory._mmr_order(candidates))
    assert ordered == [candidates[i] for i in (1, 3, 4, 2, 5, 6)]
    assert len(calls) <= len(candidates)


def test_withdrawn_reuses_hashes_but_rechecks_access_and_versions(store, monkeypatch):
    mem = memory.memory_for(store)
    mem.context("s1", "", {}, profile_id="first")
    item = mem.remember("s1", {"kind": "fact", "title": "Proyecto", "content": "Código privado ABC-123"})
    original = memory._fingerprints
    calls = []

    def counted(version):
        calls.append(version["version"])
        return original(version)

    def blocked(profile):
        return set(mem.context("s1", "", {}, profile_id=profile, memory_scope="own")["withdrawn"])

    monkeypatch.setattr(memory, "_fingerprints", counted)
    first = original({"content": "Código privado ABC-123"})
    assert blocked("other") == first
    assert not blocked("first")
    assert blocked("other") == first
    assert calls == [1]
    mem.update(item["id"], {"action": "edit", "content": "Dato vigente"})
    assert blocked("first") == first
    second = original({"content": "Dato vigente"})
    assert blocked("other") == first | second
    mem.update(item["id"], {"action": "revert", "version": 1})
    assert blocked("first") == second
    mem.delete(item["id"])
    assert blocked("first") == first | second


def test_context_uses_the_ranking_within_limits(store):
    mem = memory.memory_for(store)
    report = mem.remember("s1", {"kind": "fact", "title": "Reporte mensual", "content": "Se envía el día 5"})
    pref = mem.remember("s1", {"kind": "preference", "title": "Tono", "content": "Formal"})
    unrelated = mem.remember("s1", {"kind": "fact", "title": "Sucursal", "content": "Arequipa"})
    context = mem.context("s1", "prepara los reportes", VERSIONS)
    assert context["items"] == [report["id"]] and unrelated["id"] not in context["items"]
    assert pref["content"] not in context["context"] and "Preferencias (1)" in context["context"]
    for n in range(20):
        mem.remember("s1", {"kind": "fact", "title": f"Reporte {n}", "content": "x" * 900})
    crowded = mem.context("s1", "reportes", VERSIONS)
    assert len(crowded["items"]) <= memory.CONTEXT_ITEMS
    assert len(crowded["context"]) <= memory.CONTEXT_CHARS + 400


def test_temporal_context_excludes_later_decisions(store, monkeypatch):
    mem = memory.memory_for(store)
    monday = date.today() - timedelta(days=date.today().weekday())
    with monkeypatch.context() as patch:
        previous = datetime.combine(monday - timedelta(days=2), time(12))
        patch.setattr(memory, "_now", lambda: int(previous.timestamp() * 1000))
        fact = mem.remember("s1", {"kind": "fact", "title": "Acuerdo de exportación", "content": "Acordamos PDF"})
    mem.remember("s1", {"kind": "fact", "title": "Acuerdo de entrega", "content": "Acordamos CSV"})
    assert mem.context("s1", "¿Qué acordamos la semana pasada?", {})["items"] == [fact["id"]]


def test_lexical_synonyms_and_local_dates_apply_before_limit(store):
    mem = memory.memory_for(store)
    monday = date.today() - timedelta(days=date.today().weekday())
    previous = mem.remember("s1", {"kind": "journal", "title": "Reporte de entrega",
                                  "content": "Decidimos usar PDF", "date": (monday - timedelta(days=1)).isoformat()})
    current = mem.remember("s1", {"kind": "journal", "title": "Informe semanal",
                                 "content": "Acordamos usar CSV", "date": monday.isoformat()})
    assert set(_ids(mem.search("informe"))) == {previous["id"], current["id"]}
    assert _ids(mem.search("¿Qué acordamos la semana pasada?", limit=1)) == [previous["id"]]
    assert _ids(mem.search("el informe de la última vez")) == [current["id"]]


def test_optional_embeddings_fuse_semantic_matches(store, monkeypatch):
    mem = memory.memory_for(store)
    car = mem.remember("s1", {"kind": "fact", "title": "Vehículo de reparto", "content": "Placa ABC-123"})
    mem.remember("s1", {"kind": "fact", "title": "Sucursal", "content": "Arequipa"})

    def embed(texts):
        return [[1.0, 0.0] if ("auto" in t or "Vehículo" in t) else [0.0, 1.0] for t in texts]

    monkeypatch.setenv("ANTARES_MEMORY_EMBEDDINGS_URL", "http://127.0.0.1/embeddings")
    monkeypatch.setattr(memory_index, "_http_embedder", lambda _url: embed)
    assert mem.search("auto", session_id="s1") == []
    monkeypatch.setenv("ANTARES_MEMORY_EMBEDDINGS", "1")
    assert _ids(mem.search("auto", session_id="s1")) == [car["id"]]

    def broken(texts):
        raise OSError("sin red")

    monkeypatch.setattr(memory_index, "_http_embedder", lambda _url: broken)
    assert _ids(mem.search("vehiculo", session_id="s1")) == [car["id"]]


def test_share_confirmed_memory_to_selected_profiles_and_revoke_after_restart(store, reopen_memory):
    mem = memory.memory_for(store)
    mem.context("owner", "", VERSIONS, profile_id="source")
    item = mem.remember("owner", {"kind": "fact", "title": "Unidades", "content": "Presentar en metros"})
    with pytest.raises(ValueError, match="Confirma"):
        mem.share(item["id"], item["version"], ["recipient"])
    mem.update(item["id"], {"action": "confirm"})
    saved = mem.share(item["id"], item["version"], ["recipient"])
    assert saved["shared_with_profiles"] == ["recipient"]
    revision = mem.revision
    assert mem.share(item["id"], item["version"], ["recipient"]) == saved
    assert mem.revision == revision

    reopened = reopen_memory()
    assert "Unidades" in reopened.context("dest", "Unidades", VERSIONS, profile_id="recipient")["context"]
    assert reopened.context("other", "Unidades", VERSIONS, profile_id="other")["context"] == ""
    assert reopened.context("own", "Unidades", VERSIONS, profile_id="recipient", memory_scope="own")["context"] == ""
    found = reopened.search("Unidades", session_id="dest")[0]
    assert found["content"] == "Presentar en metros"
    assert "source" not in found and "versions" not in found
    assert reopened.explain(item["id"], session_id="dest")["explanation"] == {"why": "El usuario compartió este recuerdo."}
    with pytest.raises(ValueError, match="ya no existe"):
        reopened.remember("dest", {"kind": "fact", "title": "Unidades", "content": "Cambio", "supersedes": item["id"]})
    reopened.share(item["id"], item["version"], [])
    assert reopened.search("Unidades", session_id="dest") == []
    reopened.share(item["id"], item["version"], ["recipient"])
    revised = reopened.update(item["id"], {"action": "edit", "content": "Presentar en kilómetros"})
    assert "shared_with_profiles" not in revised
    assert reopened.search("Unidades", session_id="dest") == []
    with pytest.raises(ValueError, match="cambió"):
        reopened.share(item["id"], item["version"], ["recipient"])


def test_turn_selection_withdraws_expired_and_revoked_versions(store, monkeypatch, reopen_memory):
    now = 1000
    monkeypatch.setattr(memory, "_now", lambda: now)
    mem = memory.memory_for(store)
    mem.context("source", "", VERSIONS, profile_id="owner")
    item = mem.remember("source", {"kind": "fact", "title": "San Martín", "content": "Código SM-17", "expires_in_days": 1})
    selected = mem.context("source", "San Martín", VERSIONS, profile_id="owner")
    assert selected["valid_until"] == now + 86400000
    unrelated = mem.context("source", "Pronóstico del clima", VERSIONS, profile_id="owner")
    assert item["id"] not in unrelated["items"]
    assert unrelated["valid_until"] == selected["valid_until"]
    now = selected["valid_until"]
    expired = mem.context("source", "San Martín", VERSIONS, profile_id="owner")
    assert expired["context"] == ""
    assert expired["withdrawn"]
    assert "SM-17" not in str(expired)
    mem.update(item["id"], {"action": "confirm"})
    mem.share(item["id"], item["version"], ["recipient"])
    shared = mem.context("destination", "San Martín", VERSIONS, profile_id="recipient")
    assert "SM-17" not in shared["context"] and "San Martín" in shared["context"]
    assert "SM-17" in mem.search("San Martín", session_id="destination")[0]["content"]
    mem.context("destination", "San Martín", VERSIONS, profile_id="recipient", incognito=True)
    assert mem.search("San Martín", session_id="destination", profile_id="recipient") == []
    with pytest.raises(ValueError, match="ya no existe"):
        mem.explain(item["id"], session_id="destination", profile_id="recipient")
    assert "San Martín" in mem.context("destination", "San Martín", VERSIONS, profile_id="recipient", incognito=False)["context"]
    assert "SM-17" in mem.search("San Martín", session_id="destination")[0]["content"]
    mem.share(item["id"], item["version"], [])
    revoked = mem.context("destination", "San Martín", VERSIONS, profile_id="recipient")
    assert revoked["revision"] > shared["revision"]
    assert revoked["context"] == ""
    assert revoked["withdrawn"] == expired["withdrawn"]
    mem.delete(item["id"])
    deleted = reopen_memory().context("source", "San Martín", VERSIONS, profile_id="owner")
    assert deleted["withdrawn"] == expired["withdrawn"]


def test_permanent_delete_purges_old_terms_and_vectors(store, tmp_path, reopen_memory):
    mem = memory.memory_for(store)
    item = mem.remember("s1", {"kind": "fact", "title": "Obra", "content": "xilofonoverde"})
    mem.update(item["id"], {"action": "edit", "content": "zafiroazul"})
    assert mem.search("zafiroazul")
    index = tmp_path / "memory_index.sqlite"
    with closing(sqlite3.connect(index)) as conn, conn:
        conn.execute("INSERT INTO memory_vec VALUES (?, 'signature', 'vectorprivado')", (item["id"],))
    mem.update(item["id"], {"action": "discard"})
    assert mem.delete(item["id"])
    mem.close()
    reopened = reopen_memory()
    assert not reopened.search("zafiroazul") and not reopened.search("xilofonoverde")
    assert not reopened.history_items()
    for path in (index, tmp_path / "memory.json", *(tmp_path / "memory").rglob("*.md")):
        assert all(term not in path.read_bytes() for term in (b"xilofonoverde", b"zafiroazul", b"vectorprivado"))
