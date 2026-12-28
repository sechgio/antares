from __future__ import annotations

import re

import tinycss2
from lxml import etree
from lxml import html as html_parser

CSP_META = (
    '<meta http-equiv="Content-Security-Policy" '
    'content="default-src \'none\'; style-src \'unsafe-inline\'; '
    'img-src data: file:; font-src data:;">'
)

_IMAGE = r"data:image/(?:png|jpe?g|gif|bmp|webp|x-icon)"
_SRCSET = re.compile(_IMAGE + r";base64,[a-z0-9+/=]+(?:\s+[\d.]+[wx])?", re.I)
_DROP = {
    "script", "iframe", "object", "embed", "base", "frame", "frameset", "noscript", "template", "link",
    "animate", "set", "animatetransform", "animatemotion", "discard",
}
_URL_ATTRS = {"href", "src", "poster", "action", "formaction", "background", "cite", "longdesc", "xlink:href"}
_CSS_ATTRS = {"style", "fill", "stroke", "filter", "clip-path", "mask", "cursor", "marker-start", "marker-mid", "marker-end"}


def is_safe_data_url(url: str) -> bool:
    return bool(re.match(_IMAGE + "[;,]", str(url).strip(), re.I))


def _safe_resource(value: str) -> bool:
    return value.strip().startswith("#") or is_safe_data_url(value)


def _unsafe_css(token) -> bool:
    if token.type == "url":
        return not _safe_resource(token.value)
    if token.type != "function":
        return False
    if token.lower_name == "url":
        args = [arg for arg in token.arguments if arg.type not in ("whitespace", "comment")]
        return len(args) != 1 or args[0].type != "string" or not _safe_resource(args[0].value)
    return token.lower_name in ("image", "image-set", "-webkit-image-set", "src", "expression")


def _css_tokens(items):
    tokens = iter(items)
    for token in tokens:
        if token.type == "at-keyword" and token.lower_value == "import":
            for part in tokens:
                if part.type == "literal" and part.value == ";":
                    break
            continue
        if _unsafe_css(token) or (token.type == "error" and token.kind == "bad-url"):
            yield tinycss2.ast.URLToken(token.source_line, token.source_column, "", "url('')")
            continue
        if token.type == "error":
            continue
        if token.type == "function":
            token.arguments = list(_css_tokens(token.arguments))
        elif hasattr(token, "content"):
            token.content = list(_css_tokens(token.content))
        yield token


def _sanitize_css(css: str) -> str:
    return str(tinycss2.serialize(_css_tokens(tinycss2.parse_component_value_list(css))))


def _keep_attribute(name: str, value: str) -> bool:
    if "&" in name or name.startswith("on") or name in ("srcdoc", "ping", "imagesrcset"):
        return False
    if name == "srcset":
        return all(_SRCSET.fullmatch(item.strip()) for item in re.split(r",\s*(?=data:)", value, flags=re.I))
    if name in _URL_ATTRS:
        return _safe_resource(value) or (name in ("src", "href") and value.strip().lower().startswith("blob:"))
    return True


def _sanitize_elements(root: etree._Element) -> None:
    for node in list(root.iter()):
        if not isinstance(node, html_parser.HtmlElement) or not isinstance(node.tag, str):
            continue
        if node.tag in _DROP or (node.tag == "meta" and "http-equiv" in node.attrib):
            node.drop_tree()
            continue
        for name, value in node.items():
            if not _keep_attribute(name, value):
                if name == "src":
                    node.set(name, "")
                else:
                    del node.attrib[name]
            elif name in _CSS_ATTRS:
                node.set(name, _sanitize_css(value))
        if node.tag == "style" and node.text:
            node.text = _sanitize_css(node.text)


def sanitize_html_for_pdf(html: str) -> str:
    parser = html_parser.HTMLParser(no_network=True, remove_comments=True)
    root = etree.fromstring(str(html), parser=parser)
    if root is None:
        return CSP_META
    _sanitize_elements(root)
    return CSP_META + str(html_parser.tostring(root, encoding="unicode"))
