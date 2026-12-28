from __future__ import annotations

from backend.core.fichas_tecnicas.models import create_empty_ficha
from backend.core.fichas_tecnicas.rendering import render_ficha_html


def test_render_ficha_html_only_embeds_supplied_logos() -> None:
    ficha = create_empty_ficha()
    ficha["cliente"] = "Cliente Logo"

    without_logos = render_ficha_html(ficha)
    assert 'alt="Logo"' not in without_logos
    assert 'alt="Logo derecho"' not in without_logos
    assert "data:image/" not in without_logos

    html = render_ficha_html(
        ficha,
        logo_left="data:image/png;base64,LEFTFICHA",
        logo_right="data:image/webp;base64,RIGHTFICHA",
    )

    assert "Cliente Logo" in html
    assert 'src="data:image/png;base64,LEFTFICHA"' in html
    assert 'src="data:image/webp;base64,RIGHTFICHA"' in html
    assert 'alt="Logo"' in html
    assert 'alt="Logo derecho"' in html
