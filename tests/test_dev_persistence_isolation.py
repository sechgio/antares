from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path
from typing import BinaryIO

import pytest

from backend.core.fichas_tecnicas.database import DEFAULT_DB_PATH as FT_PATH
from backend.core.informes_v2.database import DEFAULT_DB_PATH as INF_PATH
from backend.core.technical_reports.database import DEFAULT_DB_PATH as TR_PATH
from backend.utils.paths import resource_path, user_data_path


def test_user_data_store_is_redirected_away_from_real_user_profile() -> None:
    if sys.platform == "win32":
        redirected = Path(os.environ.get("LOCALAPPDATA", "")).resolve()
        real_profile_store = (Path.home() / "AppData" / "Local").resolve()
    else:
        redirected = Path(os.environ.get("XDG_DATA_HOME", "")).resolve()
        real_profile_store = (Path.home() / ".local" / "share").resolve()

    assert redirected != real_profile_store
    assert "antares-test-userdata-" in redirected.name
    assert user_data_path("probe").resolve().is_relative_to(redirected)


def test_default_db_paths_use_user_data_path() -> None:
    data_dir = resource_path("data").resolve()

    assert FT_PATH.resolve() == user_data_path("fichas_tecnicas.json").resolve()
    assert INF_PATH.resolve() == user_data_path("informes_v2.json").resolve()
    assert TR_PATH.resolve() == user_data_path("technical_reports.json").resolve()

    assert not FT_PATH.resolve().is_relative_to(data_dir)
    assert not INF_PATH.resolve().is_relative_to(data_dir)
    assert not TR_PATH.resolve().is_relative_to(data_dir)


def test_formatos_storage_uses_user_data_path() -> None:
    from backend.core import formatos

    data_dir = resource_path("data").resolve()

    assert formatos._DATA_DIR.resolve() == user_data_path("formatos").resolve()
    assert formatos._UPLOADS_DIR.resolve() == user_data_path("formatos/uploads").resolve()
    assert formatos._CATALOG_PATH.resolve() == user_data_path("formatos/catalog.json").resolve()

    assert not formatos._DATA_DIR.resolve().is_relative_to(data_dir)
    assert not formatos._UPLOADS_DIR.resolve().is_relative_to(data_dir)
    assert not formatos._CATALOG_PATH.resolve().is_relative_to(data_dir)


def test_formatos_legacy_catalog_migrates_once(tmp_path: Path, monkeypatch) -> None:
    from backend.core import formatos

    legacy_dir = tmp_path / "legacy" / "formatos"
    legacy_uploads = legacy_dir / "uploads"
    legacy_uploads.mkdir(parents=True)
    (legacy_dir / "catalog.json").write_text("[]", encoding="utf-8")
    (legacy_uploads / "upload-abc_template.pdf").write_bytes(b"%PDF-legacy")

    data_dir = tmp_path / "user" / "formatos"
    uploads_dir = data_dir / "uploads"
    uploads_dir.mkdir(parents=True)

    monkeypatch.setattr(formatos, "_LEGACY_DATA_DIR", legacy_dir)
    monkeypatch.setattr(formatos, "_DATA_DIR", data_dir)
    monkeypatch.setattr(formatos, "_UPLOADS_DIR", uploads_dir)
    monkeypatch.setattr(formatos, "_CATALOG_PATH", data_dir / "catalog.json")

    formatos._migrate_legacy_data_dir()

    assert (data_dir / "catalog.json").is_file()
    assert (uploads_dir / "upload-abc_template.pdf").read_bytes() == b"%PDF-legacy"
    assert (legacy_dir / "catalog.json").is_file(), "la migración no debe destruir el origen"

    (data_dir / "catalog.json").write_text('[{"id": "nuevo"}]', encoding="utf-8")
    (legacy_dir / "catalog.json").write_text('[{"id": "viejo"}]', encoding="utf-8")
    formatos._migrate_legacy_data_dir()
    assert json.loads((data_dir / "catalog.json").read_text(encoding="utf-8")) == [{"id": "nuevo"}]


@pytest.fixture
def legacy_formatos(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from backend.core import formatos

    legacy = tmp_path / "legacy"
    profile = tmp_path / "profile"
    for directory in (legacy, profile):
        (directory / "uploads").mkdir(parents=True)
    monkeypatch.setattr(formatos, "_LEGACY_DATA_DIR", legacy)
    monkeypatch.setattr(formatos, "_DATA_DIR", profile)
    monkeypatch.setattr(formatos, "_UPLOADS_DIR", profile / "uploads")
    monkeypatch.setattr(formatos, "_CATALOG_PATH", profile / "catalog.json")
    return formatos, legacy, profile


@pytest.mark.parametrize("interrupted", ["template.pdf", "catalog.json"])
def test_formatos_retries_interrupted_copy(legacy_formatos, monkeypatch: pytest.MonkeyPatch, interrupted: str) -> None:
    formatos, legacy, profile = legacy_formatos
    catalog = b'[{"id":"upload-legacy","nombre":"Legacy","origen":"uploaded","storage_path":"template.pdf"}]\n'
    (legacy / "catalog.json").write_bytes(catalog)
    source = legacy / "uploads" / "template.pdf"
    source.write_bytes(b"%PDF-legacy")
    real_copy = shutil.copyfileobj

    def copy(source_handle: BinaryIO, destination_handle: BinaryIO) -> None:
        if Path(source_handle.name).name == interrupted:
            destination_handle.write(b"partial")
            raise OSError("interrupted copy")
        real_copy(source_handle, destination_handle)

    with monkeypatch.context() as patch:
        patch.setattr(shutil, "copyfileobj", copy)
        with pytest.raises(OSError, match="interrupted copy"):
            formatos._migrate_legacy_data_dir()
    assert not (profile / "catalog.json").exists()
    assert not list(profile.rglob(".legacy-*"))
    template = profile / "uploads" / "template.pdf"
    if interrupted == "template.pdf":
        assert not template.exists()
    else:
        assert template.read_bytes() == b"%PDF-legacy"

    formatos._migrate_legacy_data_dir()
    assert (profile / "catalog.json").read_bytes() == catalog
    assert template.read_bytes() == b"%PDF-legacy"
    monkeypatch.setattr(formatos, "_formats", {})
    formatos._load_catalog()
    assert formatos.get_template_pdf("upload-legacy")[0] == b"%PDF-legacy"
    assert (legacy / "catalog.json").read_bytes() == catalog
    assert source.read_bytes() == b"%PDF-legacy"


def test_formatos_migration_preserves_existing_upload(legacy_formatos) -> None:
    formatos, legacy, profile = legacy_formatos
    (legacy / "catalog.json").write_bytes(b"[]")
    (legacy / "uploads" / "template.pdf").write_bytes(b"%PDF-legacy")
    template = profile / "uploads" / "template.pdf"
    template.write_bytes(b"%PDF-local")

    formatos._migrate_legacy_data_dir()

    assert template.read_bytes() == b"%PDF-local"
    assert (profile / "catalog.json").read_bytes() == b"[]"


def test_formatos_migration_only_runs_if_legacy_catalog_exists(legacy_formatos) -> None:
    formatos, legacy, profile = legacy_formatos
    (legacy / "uploads" / "orphan.pdf").write_bytes(b"%PDF-orphan")

    formatos._migrate_legacy_data_dir()
    assert not (profile / "catalog.json").exists()
    assert not list((profile / "uploads").iterdir())

    (legacy / "uploads" / "orphan.pdf").unlink()
    (legacy / "uploads").rmdir()
    (legacy / "catalog.json").write_bytes(b"[]\r\n")
    formatos._migrate_legacy_data_dir()
    assert (profile / "catalog.json").read_bytes() == b"[]\r\n"


def test_pending_formatos_migration_does_not_allow_new_catalog(legacy_formatos, monkeypatch: pytest.MonkeyPatch) -> None:
    formatos, legacy, profile = legacy_formatos
    (legacy / "catalog.json").write_bytes(b"[]")
    monkeypatch.setattr(formatos, "_formats", {})
    formatos._load_catalog()
    monkeypatch.setattr(formatos, "_legacy_migration_failed", True)

    with pytest.raises(RuntimeError, match="Migración"):
        formatos.delete_format("template-d")
    with pytest.raises(RuntimeError, match="Migración"):
        formatos.update_mapping("template-d", {"page": 0})
    with pytest.raises(RuntimeError, match="Migración"):
        formatos.add_uploaded_format("test", "test.pdf", b"")
    assert not (profile / "catalog.json").exists()
    assert not list((profile / "uploads").iterdir())
    assert formatos.get_format("template-d")["enabled"] is True


def test_formatos_migration_does_not_replace_a_concurrent_catalog(legacy_formatos, monkeypatch: pytest.MonkeyPatch) -> None:
    formatos, legacy, profile = legacy_formatos
    (legacy / "catalog.json").write_bytes(b"[]")
    catalog = profile / "catalog.json"
    real_copy = shutil.copyfileobj

    def copy(source_handle: BinaryIO, destination_handle: BinaryIO) -> None:
        real_copy(source_handle, destination_handle)
        catalog.write_bytes(b'[{"id":"local"}]')

    monkeypatch.setattr(shutil, "copyfileobj", copy)
    formatos._migrate_legacy_data_dir()

    assert catalog.read_bytes() == b'[{"id":"local"}]'
    assert not list(profile.rglob(".legacy-*"))
