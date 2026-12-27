from __future__ import annotations

from backend.core.mapping_index import MappingIndex


class TestMappingIndex:
    def test_compute_stats_orphan_parity_stem_and_case(self) -> None:
        index = MappingIndex({
            "photo.jpg": "a",
            "STEM_ONLY": "b",
            "Mixed.JPG": "c",
            "orphan_id": "d",
            "orphan.jpg": "e",
        })
        files = ["C:/in/photo.jpg", "C:/in/stem_only.png", "C:/in/mixed.jpg", "C:/in/missing.jpg"]
        stats = index.compute_stats(files)
        assert stats["orphanEntries"] == ["orphan_id", "orphan.jpg"]
        assert stats["unmatchedFiles"] == ["missing.jpg"]
        assert stats["matchedFiles"] == 3

    def test_stem_conflict_does_not_last_write_wins(self) -> None:
        index = MappingIndex({
            "123.jpg": "a",
            "123": "b",
        })
        assert index.lookup("123.jpg") == "a"
        assert index.lookup("123") == "b"
        assert index.lookup("123.png") is None
        assert "123" in index.stem_conflicts or any(c.lower() == "123" for c in index.stem_conflicts)
