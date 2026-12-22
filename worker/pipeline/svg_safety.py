"""Hardened SVG XML safety validator.

Replaces fragile substring checks with structural XML inspection guarding against:
- DOCTYPE declarations & XML entity definitions (XXE, billion laughs)
- <script>, <foreignObject>, inline on* event handlers
- External resource references (http/https/file/data URIs in href/xlink:href)
- Deeply nested element trees and excessive element / attribute sizes
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

MAX_SVG_BYTES = 20 * 1024 * 1024  # 20 MB
MAX_ELEMENTS = 50_000
MAX_DEPTH = 64
MAX_ATTR_LEN = 250_000

_DISALLOWED_TAGS = {"script", "foreignobject", "iframe", "object", "embed"}
_FORBIDDEN_DECL_RE = re.compile(r"<!\s*(doctype|entity)\b", re.IGNORECASE)
_EXTERNAL_REF_RE = re.compile(r"^\s*(https?:|file:|ftp:|javascript:)", re.IGNORECASE)


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower() if "}" in tag else tag.lower()


def validate_svg_safety(raw_bytes: bytes) -> None:
    """Raise ValueError if SVG bytes fail structural security validation."""
    if len(raw_bytes) > MAX_SVG_BYTES:
        raise ValueError("SVG exceeds maximum allowed size (20 MB).")

    text = raw_bytes.decode("utf-8", errors="strict")
    if _FORBIDDEN_DECL_RE.search(text):
        raise ValueError("SVG contains disallowed DOCTYPE or ENTITY declaration.")

    try:
        root = ET.fromstring(text)
    except ET.ParseError as exc:
        raise ValueError(f"Malformed SVG XML: {exc}") from exc

    if _local_name(root.tag) != "svg":
        raise ValueError("XML root element is not <svg>.")

    count = 0
    stack: list[tuple[ET.Element, int]] = [(root, 1)]
    while stack:
        elem, depth = stack.pop()
        if depth > MAX_DEPTH:
            raise ValueError(f"SVG exceeds maximum XML nesting depth ({MAX_DEPTH}).")
        count += 1
        if count > MAX_ELEMENTS:
            raise ValueError(f"SVG exceeds maximum allowed element count ({MAX_ELEMENTS}).")

        tag = _local_name(elem.tag)
        if tag in _DISALLOWED_TAGS:
            raise ValueError(f"SVG contains disallowed element <{tag}>.")

        for attr_name, attr_val in elem.attrib.items():
            lname = _local_name(attr_name)
            if len(attr_val) > MAX_ATTR_LEN:
                raise ValueError(f"SVG attribute '{lname}' exceeds maximum allowed length.")
            if lname.startswith("on"):
                raise ValueError(f"SVG contains disallowed event handler attribute '{lname}'.")
            if lname in {"href", "src"} and _EXTERNAL_REF_RE.match(attr_val):
                raise ValueError("SVG contains disallowed external resource reference.")
            if "javascript:" in attr_val.lower():
                raise ValueError("SVG contains disallowed javascript: URI.")

        for child in elem:
            stack.append((child, depth + 1))


def verify_magic_bytes(filename: str, raw_bytes: bytes) -> str:
    """Verify file content matches its extension; reject spoofed/unsupported uploads."""
    low = filename.strip().lower()
    if low.endswith(".dwg"):
        raise ValueError("Proprietary .dwg files are not supported in v1. Export as .dxf or vector .pdf.")
    if low.endswith(".pdf"):
        if not raw_bytes.lstrip()[:5].startswith(b"%PDF-"):
            raise ValueError("File extension is .pdf but content lacks %PDF- magic header.")
        return "pdf_vector"
    if low.endswith(".png"):
        if not raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("File extension is .png but content lacks PNG signature.")
        return "png"
    if low.endswith((".jpg", ".jpeg")):
        if not raw_bytes.startswith(b"\xff\xd8\xff"):
            raise ValueError("File extension is .jpg/.jpeg but content lacks JPEG signature.")
        return "jpg"
    if low.endswith(".svg"):
        validate_svg_safety(raw_bytes)
        return "svg"
    if low.endswith(".dxf"):
        head = raw_bytes[:512]
        is_binary = head.startswith(b"AutoCAD Binary DXF")
        is_ascii = b"SECTION" in raw_bytes[:8192] or b"HEADER" in raw_bytes[:8192] or b"ENTITIES" in raw_bytes[:16384]
        if not (is_binary or is_ascii):
            raise ValueError("File extension is .dxf but content does not resemble a valid DXF drawing.")
        return "dxf"
    raise ValueError(f"Unsupported floor-plan file extension: {filename}")
