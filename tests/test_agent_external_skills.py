import os
from pathlib import Path

import pytest

from backend.core.agent import skills
from tests.test_agent_skills import install, run
from tests.test_agent_skills import store as store


def _link_folder(link: Path, target: Path) -> None:
    link.parent.mkdir(parents=True, exist_ok=True)
    try:
        link.symlink_to(target, target_is_directory=True)
    except OSError:
        if os.name != "nt":
            pytest.skip("No se pueden crear enlaces")
        import _winapi
        _winapi.CreateJunction(str(target), str(link))


def test_external_home_links_to_another_home_list_once_without_warnings(store, tmp_path, monkeypatch):
    agents_home, claude_home = tmp_path / "agents-home", tmp_path / "claude-home"
    real = install(agents_home, "animate").parent
    _link_folder(claude_home / "animate", real)
    outside = install(tmp_path / "outside", "foreign").parent
    _link_folder(claude_home / "foreign", outside)
    monkeypatch.setenv("SKILLS_EXTERNAL_HOMES", os.pathsep.join((str(agents_home), str(claude_home))))
    result = skills.management_catalog(store.base_dir / "skills", {})
    assert [(item["name"], Path(item["location"]).parent) for item in result["skills"]] == [("animate", real)]
    assert not any(warning.startswith("animate:") for warning in result["warnings"])
    assert any(warning.startswith("foreign:") for warning in result["warnings"])


def test_external_skill_over_64_kib_is_listed_and_readable(store, tmp_path):
    home = tmp_path / "external-skills"
    install(home, "extensa", body="x" * (100 * 1024))
    listed = {item["name"]: item["id"] for item in run(store, "skills_list")["skills"]}
    assert "extensa" in listed
    assert run(store, "skills_read", skill_id=listed["extensa"])["content"].rstrip().endswith("xxxx")
    install(home, "enorme", body="x" * (300 * 1024))
    result = skills.library_catalog(store.base_dir / "skills")
    assert "enorme" not in {item["name"] for item in result["skills"]}
    assert any("256 KiB" in warning for warning in result["warnings"])
