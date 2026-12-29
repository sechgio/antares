from __future__ import annotations

import ctypes
from contextlib import nullcontext

import pytest

from backend.core import print_quality


def _ticket(options, feature="PageOutputQuality", root="PrintCapabilities"):
    return (f'<psf:{root} xmlns:psf="urn:framework" xmlns:vendor="urn:my driver">'
            f'<psf:Feature name="psk:{feature}">{options}</psf:Feature></psf:{root}>').encode()


def test_driver_qualities_skip_constraints_duplicates_and_silent_replacements(monkeypatch):
    class Provider:
        def ticket(self, mode):
            return _ticket(f'<psf:Option name="vendor:{mode.value.decode()}"/>', root="PrintTicket")

        def capabilities(self, base):
            return _ticket('<psf:Option name="vendor:Draft" constrained="psk:DeviceSettings"/>'
                           '<psf:Option name="vendor:Standard" constrained="psk:None"/>'
                           '<psf:Option name="vendor:Standard"/>'
                           '<psf:Option name="vendor:HighQuality"/>'
                           '<psf:Option name="vendor:Other"/>')

        def merge(self, base, change):
            assert b"PrintTicket" in change and b"constrained" not in change and b"Draft" not in change
            return change

        def devmode(self, ticket):
            return ctypes.create_string_buffer(b"HighQuality" if b"HighQuality" in ticket else b"Standard")

    monkeypatch.setattr(print_quality, "_provider", lambda name: nullcontext(Provider()))
    base = ctypes.create_string_buffer(b"Standard")
    options = print_quality.driver_qualities("Prueba", base)
    assert [(q.key, q.label, q.default) for q in options] == [
        ("quality-Standard", "Estándar", True), ("quality-HighQuality", "Alta", False),
    ]
    assert not print_quality.driver_qualities("Prueba", base, "quality-Other")
    assert not print_quality.driver_qualities("Prueba", base, "quality-Draft")


def test_resolution_keeps_both_axes_in_delta_and_round_trip():
    data = _ticket('<psf:Option name="vendor:Photo">'
                   '<psf:ScoredProperty name="psk:ResolutionX"><psf:Value>600</psf:Value></psf:ScoredProperty>'
                   '<psf:ScoredProperty name="psk:ResolutionY"><psf:Value>1200</psf:Value></psf:ScoredProperty>'
                   '</psf:Option>', "PageResolution")
    with print_quality._xml(data) as root:
        [(feature, option, key)] = print_quality._candidates(root)
        assert key == "dpi-600x1200"
        assert print_quality._label(option, key) == "600 x 1200 ppp"
        assert print_quality._selected(print_quality._delta(root, feature, option), "PageResolution") == key


def test_rejects_driver_xml_with_doctype():
    with pytest.raises(ValueError, match="no válido"), print_quality._xml(b"<!DOCTYPE html><html/>"):
        pytest.fail("El documento se aceptó")
