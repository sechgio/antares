from scripts.lint_silent_errors import python_issues, unchanged_issues


def test_silent_errors_detects_hidden_python_failures():
    for handler, expected in [
        ("pass", "except-empty"),
        ("return []", "except-fallback"),
        ('return {"success": True}', "except-false-success"),
        ("return mock_data", "mock"),
    ]:
        source = f"def run():\n    try: save()\n    except Exception: {handler}"
        assert python_issues("run.py", source) == [(3, expected)]


def test_silent_errors_accepts_reported_failure():
    assert not python_issues("run.py", "try: save()\nexcept Exception: raise")
    assert not python_issues("run.py", "try: save()\nexcept OSError: notify_failure()")


def test_silent_errors_detects_contextlib_suppress():
    assert python_issues("run.py", "with contextlib.suppress(Exception): save()") == [(1, "suppress")]
    assert not python_issues("run.py", "with acquire_lock(): save()")
    assert python_issues("run.py", "shutil.rmtree(folder, ignore_errors=True)") == [(1, "ignore-errors")]
    assert not python_issues("run.py", "shutil.rmtree(folder)")


def test_removed_handler_does_not_pay_for_a_new_one():
    old = "read().catch(() => {})"
    issue = [(1, "promise-empty")]
    assert unchanged_issues(old, "save().catch(() => {})", issue) == set()
    assert unchanged_issues(old, "start()\n" + old, issue) == {(2, "promise-empty")}
