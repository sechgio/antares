from __future__ import annotations

import os
import sys
from pathlib import Path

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


