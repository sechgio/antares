import pytest

from backend.core.config_fields import (
    DEFAULT_FIELDS,
    get_field_names,
    load_fields,
    save_fields,
)
from backend.core.exceptions import DatabaseError


class TestConfigFields:
    def test_defaults_y_persistencia_de_campos_normalizados(self, monkeypatch, tmp_path) -> None:
        config_path = tmp_path / "fields_config.json"
        monkeypatch.setattr(
            "backend.core.config_fields._config_file",
            lambda: config_path,
        )

        defaults = load_fields()
        assert defaults == DEFAULT_FIELDS
        assert defaults[0]["name"] == "codigo"

        custom = [
            {"name": "SKU", "type": "text", "required": True, "unique": True},
            {"name": "titulo", "type": "INTEGER", "required": False, "unique": False},
        ]
        save_fields(custom)

        assert config_path.exists()
        assert not config_path.with_suffix(config_path.suffix + ".tmp").exists()
        loaded = load_fields()
        assert loaded[0]["name"] == "sku"
        assert loaded[0]["type"] == "TEXT"
        assert loaded[0]["required"] is True
        assert loaded[1]["name"] == "titulo"
        assert loaded[1]["type"] == "INTEGER"
        assert get_field_names() == ["sku", "titulo"]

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
