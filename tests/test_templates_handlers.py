import hashlib
import os
import subprocess
from pathlib import Path

import pytest

from backend.handlers import templates


def test_flat_catalog_discovers_roots_once_and_updates_on_next_request(tmp_path: Path, monkeypatch) -> None:
    calls = []

    def bundled_dirs():
        calls.append(True)
        return [tmp_path, tmp_path]

    monkeypatch.setattr(templates, "_bundled_template_dirs", bundled_dirs)
    monkeypatch.setattr(templates, "user_data_path", lambda _rel: tmp_path / "missing")
    shared = tmp_path / "_shared"
    shared.mkdir()
    (shared / "header.html").write_text("partial", encoding="utf-8")
    assert templates.templates_list({})["templates"] == []
    assert len(calls) == 1
    (tmp_path / "new.html").write_text("new", encoding="utf-8")
    assert [item["name"] for item in templates.templates_list({})["templates"]] == ["new.html"]
    assert len(calls) == 2
    assert [item["name"] for item in templates.templates_list({"recursive": True})["templates"]] == ["new.html"]


def test_template_get_keeps_nested_reads_inside_root(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "templates"
    nested = root / "nested"
    nested.mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    (nested / "report.html").write_text("local", encoding="utf-8")
    (outside / "report.html").write_text("outside", encoding="utf-8")
    junction = root / "linked"
    if os.name == "nt":
        subprocess.run(["cmd.exe", "/c", "mklink", "/J", str(junction), str(outside)], check=True, capture_output=True)
    else:
        junction.symlink_to(outside, target_is_directory=True)
    monkeypatch.setattr(templates, "_preview_template_dirs", lambda: [root])
    assert templates.template_get({"name": "nested/report.html"})["content"] == "local"
    with pytest.raises(ValueError, match="Template not found"):
        templates.template_get({"name": "linked/report.html"})


def test_templates_list_and_get_across_multiple_dirs(tmp_path: Path, monkeypatch) -> None:
    dir1 = tmp_path / "user_templates"
    dir2 = tmp_path / "bundled_templates"
    dir1.mkdir()
    dir2.mkdir()

    (dir1 / "custom_user.html").write_text("<h1>Custom User Template</h1>", encoding="utf-8")
    (dir2 / "bundled_report.html").write_text("<h1>Bundled Report</h1>", encoding="utf-8")
    (dir2 / "custom_user.html").write_text("<h1>Overridden Bundled</h1>", encoding="utf-8")

    monkeypatch.setattr(templates, "_preview_template_dirs", lambda: [dir1, dir2])

    res = templates.templates_list({})
    tmpl_list = res.get("templates", [])

    names = [t["name"] for t in tmpl_list]
    assert "custom_user.html" in names
    assert "bundled_report.html" in names
    assert all(t["source"] == "html" for t in tmpl_list)

    get_user = templates.template_get({"name": "custom_user.html"})
    assert "Custom User Template" in get_user["content"]

    get_bundled = templates.template_get({"name": "bundled_report.html"})
    assert "Bundled Report" in get_bundled["content"]


def test_empty_user_templates_dir_does_not_hide_bundled(tmp_path: Path, monkeypatch) -> None:
    user = tmp_path / "user_templates"
    bundled = tmp_path / "bundled"
    user.mkdir()
    bundled.mkdir()
    (bundled / "report.html").write_text("<html></html>", encoding="utf-8")

    monkeypatch.setattr(templates, "user_data_path", lambda _rel: user)
    monkeypatch.setattr(
        templates,
        "resource_path",
        lambda rel: bundled if rel.endswith("templates") or rel.endswith("templates/") else tmp_path / "nope",
    )

    dirs = templates._preview_template_dirs()
    assert all(d.resolve() != user.resolve() for d in dirs)
    assert any(d.resolve() == bundled.resolve() for d in dirs)

    names = [t["name"] for t in templates.templates_list({})["templates"]]
    assert "report.html" in names


BUNDLED_SNAPSHOTS = {
    "aniegos chorrillos.html": (
        "905a1c263ced94c994a1459cfacef4a4135c4a5dee7afe0f98ebb3ea753d3c0b",
        "13959988de7e7365d0d2c72a9b628ca4123526b50355f98cfc057e465778d58c",
    ),
    "aniegos villa.html": (
        "b4a0029e18cb0ccacde8d4740c74f83e3cabae9697116435ab26a84c2758beda",
        "13959988de7e7365d0d2c72a9b628ca4123526b50355f98cfc057e465778d58c",
    ),
    "Certificado-sanidad-lugo.html": (
        "0b12a63241d975b7026b36cebf9abea019c04b8b440c1693ad0f26052331cea8",
        "42fa08b5066b48acd721a1521a646a8bf645482b5239344cee4bd35c50a86800",
    ),
    "certificados-sjl-blanco.html": (
        "ac3e13a3ea0dec41944e401e4b38dc9efbcc4467fb7dcd65ebcc92a9a94d073f",
        "c4c04bb68ada7ecbe551f6824f9e1f70fe4d910b7b5cdac083961b490b85800a",
    ),
    "certificados-sjl-guardamino.html": (
        "f8aa09981c3926890f1d0ad9daa457691c8c2e5c8b7d0d4831a0bc50b7adb62b",
        "bc67a34e13dfdc996ea2b2483a4cfcdefb500cd1c189b6c4d612c69d271d00a6",
    ),
    "emergencias.html": (
        "8b18471dbda0393fe0bd627078c7eba606fc19de958d75da49efe7a2c3de2463",
        "f6d11f3f0a0b3e94bf528497efc661f1f21d0b5c8cd5c2a45cb5a6232b62fbb1",
    ),
    "evidencia-volanteo.html": (
        "48946c004a088f05ba4030655911cf70e2825e335ceec648abb6989558d63dc0",
        "1d97ad8395647e1289c59762f231a71562490d529ab2f623f9844da4dcde6b2a",
    ),
    "fichas_tecnicas/ficha_tecnica.html": (
        "7efc0ed6ed5796c86a20a065d9a07c18a687dacad5828a8f018240e5938527bd",
        "45388d9ac6a73f17c3d65aff89896fac4805b684be727dc2a5142776f6dc7e61",
    ),
    "format_etapas.html": (
        "ac359f7de16f08448882b1d221c86489215c1c093fd388cd947938531aa71b8a",
        "6086274c7c4b11a4da50e03585fafbd1038b4cf88664a41a018333613574d70a",
    ),
    "format_reservorios.html": (
        "066c8129c386ffb4cb71edc5727859d1ad7a29873c700bc279573a97933d6fa4",
        "c308b17dfb4643489bf2744b9cf9e28aa2b49414621cf75ff03968ef9464cedd",
    ),
    "informes_v2/informe_v2.html": (
        "2ca2bf087d34ef7a2ccd55d8992e84b6698004513588b6c7cc65e73fee86b7f5",
        "b17fabe105eb0240250d0f11d6a3fe4c1b1d743d9c160242caffddd8f97482df",
    ),
    "informes_v2/reservorios_2.html": (
        "99b55edb7f869e539e70ad963fcc4095df45e630ff803051343b594514e41397",
        "bc6a64a97111db6bc858f64ad313505d9db0c61909db529dcac05163c2807b52",
    ),
    "maquina-balde.html": (
        "a88acece36619df2ab33dee44bbad7bff4acc2cfff1173fb275196e07d0a95cb",
        "01d4069f242fd927e7906264c95129adc9356b3d4ffe5104c494da08c3d7f4b9",
    ),
    "panel-aviso-corte.html": (
        "68e34e15eaf860a3be0edcc8c09ed1a8b470d416061d4fdb7aa46037e4e90ad8",
        "4bbb3bb1c0da118209f90aed9b0b1779baab6d3c3400c0f45c38d8b82e3e31ae",
    ),
    "panel-reservorios.html": (
        "38c45880ab65b92c59ef990d7135767cbcfb16735509b8bfd69adbf64cb3866f",
        "4aafae19cedf2b61bb6648d2e461bac8cb97a67b8425e1d9d157c8324c83b59a",
    ),
    "panel-volanteo.html": (
        "9489d8a0801b24e39bf0070bef74fa13b49f14985dbe67821218cee296b89f12",
        "c9fa7553ac27559f54301dba4b3d102627aa616ef8192c6a9147f3dd5baa47d5",
    ),
    "report.html": (
        "1134596a8bf9b32774eec976d9b1af030f0d4cd7bbdb05c97d25a84e9f149c8b",
        "1d4a9c01160a6d6018fc2a7994e63d74c1e8d5073285d7222524f272627d3a5e",
    ),
    "reservorios-lurigancho-sgio.html": (
        "833e5e79e577a4a411937c1e309c9691a1fdb1295ee8a3fe0d905535f45af195",
        "a8b36dd34f73d8b33cfc51a8e578c0409dd684d8b4c7397c962282c6e38e34c7",
    ),
    "reservorios-lurigancho-v2.html": (
        "024fe663db8393fe6e7ea2e5458571b4e8521ab70ec245aabbfac0883f85b8d9",
        "e5ae39480548a4ec14f330e27a21a63e05ac9b6a89efc726265560502229705d",
    ),
    "reservorios-villa-sunass.html": (
        "7c6938e3645f74f8f25ef9cbddd647fcd47f6b74096c0832f50c4a7a012f48ab",
        "97b1483b44a047dd04733af4b239ab13e5bdd2f82ec4046e517460203c0ae735",
    ),
    "technical_reports/informe_tecnico.html": (
        "029c3f4ac721e105929ed882217790617cceafd6fb68ca7a7b29c729bd5d511d",
        "da6b01a1a73b3197b404c3451512026bbaca50d6d2fd18b8e29e735771de5392",
    ),
    "volan maq balde sjl.html": (
        "d479dd904d13fabe882f4ea4035bfbcc784978515ee47a856f53acfa863e5305",
        "4796601cca6bdfcd513e00d2d7a8d9fead3707ccebcdf7af143bc6bcbc32f510",
    ),
}


def test_bundled_catalog_preserves_names_and_hides_layouts() -> None:
    top_level = {item["name"] for item in templates.templates_list({})["templates"]}
    nested = {item["name"] for item in templates.templates_list({"recursive": True})["templates"]}
    assert top_level == {name for name in BUNDLED_SNAPSHOTS if "/" not in name}
    assert nested == set(BUNDLED_SNAPSHOTS)
    for name in ("_shared/base.html", "_shared/_styles.css"):
        with pytest.raises(ValueError, match="Template not found"):
            templates.template_get({"name": name})


def test_user_template_override_keeps_its_original_source(tmp_path: Path, monkeypatch) -> None:
    user = tmp_path / "templates"
    user.mkdir()
    source = '{% extends "_shared/base.html" %}\n{{ title }}\n'
    (user / "report.html").write_text(source, encoding="utf-8")
    monkeypatch.setattr(templates, "user_data_path", lambda _rel: user)

    assert templates.template_get({"name": "report.html"})["content"] == source


@pytest.mark.parametrize("name", BUNDLED_SNAPSHOTS)
def test_bundled_template_snapshots(name: str) -> None:
    from jinja2.sandbox import SandboxedEnvironment

    from backend.core.fichas_tecnicas.models import create_empty_ficha
    from backend.core.fichas_tecnicas.rendering import render_ficha_html
    from backend.core.informes_v2.models import create_empty_report as create_empty_informe
    from backend.core.informes_v2.rendering import render_report_html as render_informe
    from backend.core.technical_reports.models import create_empty_report
    from backend.core.technical_reports.rendering import render_report_html

    source = templates.template_get({"name": name})["content"]
    expected_source, expected_html = BUNDLED_SNAPSHOTS[name]
    assert hashlib.sha256(source.encode()).hexdigest() == expected_source

    if name == "report.html":
        fixture = Path(__file__).parent / "fixtures" / "report-preview.html"
        assert source == fixture.read_text(encoding="utf-8")

    if name == "technical_reports/informe_tecnico.html":
        report = create_empty_report(1)
        report["metadata"].update(dia=30, anio=2026)
        rendered = render_report_html(report)
    elif name.startswith("informes_v2/"):
        variant = "reservorios2" if name.endswith("reservorios_2.html") else "clasica"
        rendered = render_informe({**create_empty_informe(1), "plantilla": variant})
    elif name == "fichas_tecnicas/ficha_tecnica.html":
        rendered = render_ficha_html(create_empty_ficha(1))
    else:
        data = {"OT": "123", "FECHA_TRABAJO": "2026-11-30", "DIRECCION": "Av. A & B"}
        photo = {"path": "data:image/png;base64,AAAA", "name": "A & B", "coords": "", "date": "30/11/2026"}
        reports = [{"data": data, "images": [photo] * count} for count in (0, 1, 6, 7)]
        rendered = SandboxedEnvironment(autoescape=True).from_string(source).render(
            title="Prueba & fotos",
            reports=reports,
            logo_left="logo-left",
            logo_center=None,
            logo_right="logo-right",
            pages=[],
            panels=[],
        )
    assert hashlib.sha256(rendered.encode()).hexdigest() == expected_html
