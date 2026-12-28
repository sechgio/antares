from __future__ import annotations

import base64

import pytest

from backend.handlers.optimizer import image_optimizer_save_files


def test_image_optimizer_save_files_writes_safe_basenames_to_chosen_folder(tmp_path) -> None:
    sources = [
        ("C:/clientes/lote-a/foto.jpg", "foto.jpg", b"jpg"),
        (r"D:\clientes\lote-b\logo.png", "logo.png", b"png"),
        ("../temporal/icono.webp", "icono.webp", b"webp"),
        ("../../etc/passwd", "passwd", b"x"),
        ("valid.png", "valid.png", b"ok"),
        ("CON.txt", "_CON.txt", b"con"),
        ("aux.png", "_aux.png", b"aux"),
    ]
    output = tmp_path / "destino" / "imagenes"
    files = [
        {"filename": name, "content_b64": base64.b64encode(data).decode("ascii")}
        for name, _, data in sources
    ]
    result = image_optimizer_save_files({"output_folder": str(output), "files": files})

    assert result["saved_count"] == len(sources)
    assert result["skipped_count"] == 0
    assert result["saved_path"] == str(output.resolve())
    assert {entry["filename"] for entry in result["saved"]} == {name for _, name, _ in sources}
    for _, name, data in sources:
        assert (output / name).read_bytes() == data
    assert not (tmp_path / "etc" / "passwd").exists()


def test_image_optimizer_save_files_streams_resolved_file_tokens(tmp_path) -> None:
    staged = tmp_path / "staged-input.jpg"
    staged.write_bytes(b"staged-jpg")
    output = tmp_path / "output"

    result = image_optimizer_save_files(
        {
            "output_folder": str(output),
            "files": [{"filename": "foto.jpg", "file_token": str(staged)}],
        }
    )

    assert result["saved_count"] == 1
    assert result["skipped_count"] == 0
    assert (output / "foto.jpg").read_bytes() == b"staged-jpg"
    assert staged.read_bytes() == b"staged-jpg"


def test_image_optimizer_save_files_never_overwrites_existing_files(tmp_path) -> None:
    (tmp_path / "foto.jpg").write_bytes(b"old")

    for pair in [(b"new", b"new2"), (b"new-a", b"new-b")]:
        files = [{"filename": "foto.jpg", "content_b64": base64.b64encode(data).decode("ascii")} for data in pair]
        result = image_optimizer_save_files({"output_folder": str(tmp_path), "files": files})
        assert result["saved_count"] == 2
        assert result["skipped_count"] == 0

    assert (tmp_path / "foto.jpg").read_bytes() == b"old"
    assert (tmp_path / "foto-2.jpg").read_bytes() == b"new"
    assert (tmp_path / "foto-3.jpg").read_bytes() == b"new2"
    assert (tmp_path / "foto-4.jpg").read_bytes() == b"new-a"
    assert (tmp_path / "foto-5.jpg").read_bytes() == b"new-b"


def test_image_optimizer_save_files_rejects_missing_output_folder() -> None:
    payload = {"files": [{"filename": "x.jpg", "content_b64": "eA=="}]}
    with pytest.raises(ValueError, match="output_folder"):
        image_optimizer_save_files(payload)


def test_image_optimizer_save_files_skips_when_too_many_collisions_preexist(tmp_path) -> None:
    from backend.handlers.optimizer import MAX_DEDUP_ATTEMPTS

    for index in range(MAX_DEDUP_ATTEMPTS + 1):
        suffix = "" if index == 0 else f"-{index + 1}"
        (tmp_path / f"foto{suffix}.jpg").write_bytes(b"old")

    payload = {
        "output_folder": str(tmp_path),
        "files": [
            {"filename": "foto.jpg", "content_b64": base64.b64encode(b"new").decode("ascii")},
        ],
    }

    result = image_optimizer_save_files(payload)

    assert result["saved_count"] == 0
    assert result["skipped_count"] == 1
    assert result["skipped"][0]["reason"] == "no_free_slot"
    assert (tmp_path / "foto.jpg").read_bytes() == b"old"


def test_image_optimizer_save_files_skips_malformed_base64_instead_of_aborting(tmp_path) -> None:
    payload = {
        "output_folder": str(tmp_path),
        "files": [
            {"filename": "good.jpg", "content_b64": base64.b64encode(b"ok").decode("ascii")},
            {"filename": "bad.jpg", "content_b64": "!!!not-base64!!!"},
            {"filename": "also-good.jpg", "content_b64": base64.b64encode(b"also-ok").decode("ascii")},
        ],
    }

    result = image_optimizer_save_files(payload)

    assert result["saved_count"] == 2
    assert result["skipped_count"] == 1
    skipped_names = {entry["filename"] for entry in result["skipped"]}
    assert skipped_names == {"bad.jpg"}
    assert (tmp_path / "good.jpg").read_bytes() == b"ok"
    assert (tmp_path / "also-good.jpg").read_bytes() == b"also-ok"
    assert not (tmp_path / "bad.jpg").exists()


@pytest.mark.parametrize("subfolder", ["", "salidas"], ids=["output", "ancestor"])
def test_image_optimizer_rejects_symlinked_output_path(tmp_path, subfolder) -> None:
    real = tmp_path / "real-destino"
    real.mkdir()
    link = tmp_path / "atajo"
    try:
        link.symlink_to(real, target_is_directory=True)
    except OSError:
        pytest.skip("crear symlink requiere privilegio en este entorno")

    with pytest.raises(ValueError, match="symlink"):
        image_optimizer_save_files({
            "output_folder": str(link / subfolder),
            "files": [{"filename": "foto.jpg", "content_b64": base64.b64encode(b"jpg").decode("ascii")}],
        })
    assert not list(real.iterdir())
