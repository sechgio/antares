import json
from types import SimpleNamespace

import pytest

from backend.core.agent import agent_chat, skills
from backend.core.technical_reports.diameter_totals import sum_diameter_columns, sum_diameter_row
from backend.handlers import spreadsheet
from backend.utils.image_data import (
    build_image_uris,
    contain_fit_cm,
    data_uri_from_b64,
    data_uri_from_bytes,
    prepare_logos,
)
from backend.utils.secondary_errors import report_secondary_failure


def test_reports_cleanup_without_leaking_data_or_replacing_the_primary_error(caplog):
    with pytest.raises(ValueError, match="primary"):
        try:
            raise ValueError("primary")
        finally:
            with report_secondary_failure("cleanup"):
                raise PermissionError("private data")
    assert "cleanup (PermissionError)" in caplog.text
    assert "private data" not in caplog.text
    with pytest.raises(TypeError), report_secondary_failure("cleanup"):
        raise TypeError("unexpected")


def test_cannot_replace_future_or_damaged_skill_reviews(tmp_path):
    library = tmp_path / "library"
    target = skills._review_file(library, "abc")
    assert skills._read_review(library, "abc") is None
    record = {"version": 1, "hash": "a", "entries": [], "files": {}}
    skills._write_review(library, "abc", record)
    assert skills._read_review(library, "abc") == record
    for invalid in ("{", "[]", json.dumps({**record, "version": 2})):
        target.write_text(invalid, encoding="utf-8")
        with pytest.raises(ValueError):
            skills._write_review(library, "abc", record)
        assert target.read_text(encoding="utf-8") == invalid


def test_totals_cannot_skip_invalid_amounts():
    with pytest.raises(ValueError):
        sum_diameter_columns([{"2": "x"}], ["2"])
    with pytest.raises(ValueError):
        sum_diameter_row({"2": "x"}, ["2"])


def test_unreadable_files_and_malformed_images_do_not_look_valid(tmp_path):
    with pytest.raises(OSError):
        spreadsheet._validate_zip_bomb(tmp_path)
    with pytest.raises(OSError):
        spreadsheet._detect_format_from_content(tmp_path)
    with pytest.raises(ValueError):
        data_uri_from_bytes(b"broken")
    with pytest.raises(ValueError):
        data_uri_from_b64("!!")


def test_missing_optional_images_are_distinct_from_broken_sources(tmp_path):
    assert prepare_logos({}) == (None, None)
    assert build_image_uris({}, None) == {}
    with pytest.raises(FileNotFoundError):
        build_image_uris({}, {"photo": str(tmp_path / "missing")})
    with pytest.raises(ValueError):
        prepare_logos({"left": "YnJva2Vu"})
    with pytest.raises(ValueError):
        build_image_uris({"photo": "YnJva2Vu"}, None)
    with pytest.raises(ValueError):
        contain_fit_cm(b"broken", 3, 4)


def test_provider_cannot_ignore_timeout_configuration_failure():
    def fail(seconds):
        raise OSError("closed")

    response = SimpleNamespace(fp=SimpleNamespace(raw=SimpleNamespace(_sock=SimpleNamespace(settimeout=fail))))
    with pytest.raises(OSError):
        agent_chat._set_read_timeout(response, 2)
