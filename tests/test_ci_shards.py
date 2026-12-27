from unittest.mock import Mock

import pytest

from tests.conftest import pytest_collection_modifyitems


def test_ci_shards_cover_each_item_once(monkeypatch):
    items = [Mock(spec=pytest.Item, path=str(i % 8)) for i in range(11)]
    for item in items:
        item.get_closest_marker.return_value = None
    items[8].get_closest_marker.side_effect = lambda name: name == "ci_stress" or None
    combined = []
    for index in range(1, 5):
        monkeypatch.setenv("ANTARES_PYTEST_SHARD", f"{index}/4")
        subset = items.copy()
        config = Mock()
        pytest_collection_modifyitems(config, subset)
        if index == 1:
            assert subset[0] is items[8]
        assert all(item in subset for item in items if item.path in {test.path for test in subset})
        config.hook.pytest_deselected.assert_called_once_with(items=[item for item in items if item not in subset])
        combined.extend(subset)
    assert len(combined) == len(items)
    assert set(combined) == set(items)

    monkeypatch.delenv("ANTARES_PYTEST_SHARD")
    unsharded = items.copy()
    pytest_collection_modifyitems(Mock(), unsharded)
    assert unsharded == items


@pytest.mark.parametrize("shard", ["0/4", "5/4", "1/0", "1/12"])
def test_invalid_ci_shard_fails(monkeypatch, shard):
    monkeypatch.setenv("ANTARES_PYTEST_SHARD", shard)
    with pytest.raises(pytest.UsageError, match="Invalid backend shard"):
        pytest_collection_modifyitems(Mock(), [Mock(spec=pytest.Item, path=str(i)) for i in range(11)])
