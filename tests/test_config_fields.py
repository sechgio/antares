import pytest

from backend.core.config_fields import (
    DEFAULT_FIELDS,
    get_field_names,
    load_fields,
    save_fields,
)
from backend.core.exceptions import DatabaseError


class TestConfigFields:
    def test_load_fields_retorna_defaults_sin_archivo(self, monkeypatch, tmp_path) -> None:
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: tmp_path / "no_existe.json",
        )
        fields = load_fields()
        assert len(fields) == len(DEFAULT_FIELDS)
        assert fields[0]["name"] == "codigo"

    def test_save_y_load_roundtrip(self, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )

        custom = [
            {"name": "sku", "type": "TEXT", "required": True, "unique": True},
            {"name": "titulo", "type": "TEXT", "required": False, "unique": False},
        ]
        save_fields(custom)

        assert config_path.exists()
        assert not config_path.with_suffix(config_path.suffix + ".tmp").exists()
        loaded = load_fields()
        assert loaded[0]["name"] == "sku"
        assert loaded[0]["required"] is True
        assert loaded[1]["name"] == "titulo"

    def test_get_field_names(self, monkeypatch, tmp_path) -> None:
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: tmp_path / "fields_config.json",
        )
        save_fields([{"name": "a", "type": "TEXT"}, {"name": "b", "type": "INTEGER"}])
        assert get_field_names() == ["a", "b"]

    @pytest.mark.parametrize("payload", ['NO ES JSON', '{"version":999,"fields":[]}', '{"fields":[{"name":"a","type":"TEXT"},{"name":"x","type":"FUTURE"}]}'])
    def test_config_incompatible_no_se_reemplaza(self, monkeypatch, tmp_path, payload) -> None:
        config_path = tmp_path / "fields_config.json"
        config_path.write_text(payload)
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        with pytest.raises(DatabaseError):
            load_fields()
        assert config_path.read_text() == payload

    def test_legacy_empty_fields_config_recovers_defaults(self, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        config_path.write_text('{"fields": []}', encoding="utf-8")
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        assert load_fields() == DEFAULT_FIELDS

    def test_normaliza_nombres_minusculas(self, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        save_fields([{"name": "CODIGO", "type": "text"}])
        loaded = load_fields()
        assert loaded[0]["name"] == "codigo"
        assert loaded[0]["type"] == "TEXT"

    def test_rechaza_nombre_reservado_id(self, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        saved = save_fields([
            {"name": "id", "type": "TEXT"},
            {"name": "nombre", "type": "TEXT"},
        ])
        assert [f["name"] for f in saved] == ["nombre"]
        assert get_field_names() == ["nombre"]

    def test_load_ignora_id_en_disco(self, monkeypatch, tmp_path) -> None:
        import json

        config_path = tmp_path / "fields_config.json"
        config_path.write_text(
            json.dumps({
                "fields": [
                    {"name": "id", "type": "TEXT"},
                    {"name": "nombre", "type": "TEXT"},
                ],
            }),
            encoding="utf-8",
        )
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )
        assert [f["name"] for f in load_fields()] == ["nombre"]

    @pytest.mark.parametrize("invalid", [[], [{"name": "id", "type": "TEXT"}],
                                          [{"name": "a", "type": "TEXT"}, {"name": "A", "type": "text"}]])
    def test_rejects_unusable_fields_before_writing(self, monkeypatch, tmp_path, invalid) -> None:
        path = tmp_path / "fields.json"
        monkeypatch.setattr("backend.core.config_fields._config_file", lambda: path)
        save_fields(DEFAULT_FIELDS)
        original = path.read_bytes()
        with pytest.raises(ValueError):
            save_fields(invalid)
        assert path.read_bytes() == original
        assert load_fields() == DEFAULT_FIELDS
