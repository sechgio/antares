from __future__ import annotations

from backend.core import config_patterns
from backend.core.config_patterns import DEFAULT_PATTERNS, load_patterns, save_patterns


def test_patterns_distinguish_missing_custom_and_empty_after_reload(tmp_path, monkeypatch) -> None:
    config_path = tmp_path / "rename_patterns.json"
    monkeypatch.setattr(config_patterns, "_config_file", lambda: config_path)
    monkeypatch.setattr(config_patterns, "get_field_names", lambda: ["codigo", "nombre"])
    config_patterns._store.invalidate()
    assert load_patterns() == DEFAULT_PATTERNS

    custom = [{"id": "custom", "label": "Custom", "pattern": "{codigo}_{seq}{ext}"}]
    save_patterns(custom)
    assert config_path.exists()
    assert not list(tmp_path.glob("rename_patterns.json*.tmp"))
    config_patterns._store.invalidate()
    assert load_patterns() == custom

    monkeypatch.setattr(config_patterns, "get_field_names", lambda: [])
    save_patterns([])
    config_patterns._store.invalidate()
    assert load_patterns() == []
    assert config_patterns.reset_to_defaults() == DEFAULT_PATTERNS
    config_patterns._store.invalidate()
    assert load_patterns() == DEFAULT_PATTERNS
