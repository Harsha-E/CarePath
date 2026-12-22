"""Concrete license-cleared floor-plan parsers using ezdxf, svgelements, pdfplumber, pypdfium2, and OpenCV."""

from __future__ import annotations

import math
from pathlib import Path

import cv2
import ezdxf
import numpy as np
import pdfplumber
import pypdfium2 as pdfium
from svgelements import Line, Path as SvgPath, Polygon as SvgPolygon, Polyline, Rect, SimpleLine, SVG, Text as SvgText

from worker.adapters.base import enforce_commercial_license
from worker.pipeline.geometry import RawParseBundle, RawSegment, RawTextLabel

# DXF $INSUNITS -> meters mapping (AutoCAD standard codes).
DXF_INSUNITS_TO_M: dict[int, tuple[str, float, bool]] = {
    1: ("in", 0.0254, True),
    2: ("ft", 0.3048, True),
    4: ("mm", 0.001, True),
    5: ("cm", 0.01, True),
    6: ("m", 1.0, True),
}


def parse_dxf_file(file_path: Path, source_id: str) -> RawParseBundle:
    enforce_commercial_license("parser-ezdxf")
    doc = ezdxf.readfile(str(file_path))
    msp = doc.modelspace()

    insunits = int(doc.header.get("$INSUNITS", 0) or 0)
    if insunits in DXF_INSUNITS_TO_M:
        units, scale, verified = DXF_INSUNITS_TO_M[insunits]
    else:
        units, scale, verified = ("mm", 0.001, False)

    segments: list[RawSegment] = []
    labels: list[RawTextLabel] = []
    warnings: list[str] = []

    for entity in msp:
        etype = entity.dxftype()
        layer = str(entity.dxf.layer) if entity.dxf.hasattr("layer") else "0"
        if etype == "LINE":
            s = entity.dxf.start
            e = entity.dxf.end
            segments.append(RawSegment(s.x, s.y, e.x, e.y, layer=layer, confidence=0.96))
        elif etype == "LWPOLYLINE":
            pts = list(entity.get_points("xy"))
            closed = bool(entity.closed)
            count = len(pts) if closed else max(0, len(pts) - 1)
            for i in range(count):
                x1, y1 = pts[i]
                x2, y2 = pts[(i + 1) % len(pts)]
                segments.append(RawSegment(x1, y1, x2, y2, layer=layer, confidence=0.95))
        elif etype == "POLYLINE":
            pts = [(v.dxf.location.x, v.dxf.location.y) for v in entity.vertices]
            closed = bool(entity.is_closed)
            count = len(pts) if closed else max(0, len(pts) - 1)
            for i in range(count):
                x1, y1 = pts[i]
                x2, y2 = pts[(i + 1) % len(pts)]
                segments.append(RawSegment(x1, y1, x2, y2, layer=layer, confidence=0.94))
        elif etype == "TEXT":
            ins = entity.dxf.insert
            labels.append(RawTextLabel(text=str(entity.dxf.text), x=ins.x, y=ins.y, layer=layer))
        elif etype == "MTEXT":
            ins = entity.dxf.insert
            labels.append(RawTextLabel(text=str(entity.plain_text()), x=ins.x, y=ins.y, layer=layer))

    if not verified:
        warnings.append("DXF $INSUNITS header not set; assumed millimeters (requires scale verification).")

    return RawParseBundle(
        source_id=source_id,
        source_kind="dxf",
        adapter_id="parser-ezdxf",
        source_units=units,  # type: ignore[arg-type]
        scale_to_m=scale,
        calibration_verified=verified,
        segments=segments,
        labels=labels,
        warnings=warnings,
        raw_metadata={"insunits": insunits, "entity_count": len(segments) + len(labels)},
    )


def parse_svg_file(file_path: Path, source_id: str, scale_to_m: float = 0.05) -> RawParseBundle:
    enforce_commercial_license("parser-svgelements")
    raw_text = file_path.read_text(encoding="utf-8", errors="ignore")
    lower = raw_text.lower()
    if "<script" in lower or "<!entity" in lower:
        raise ValueError("SVG contains disallowed <script> or XML entity declarations.")

    svg = SVG.parse(str(file_path))
    # Flip Y so SVG screen coordinates (+Y down) map to authoritative +Y North/Up.
    segments: list[RawSegment] = []
    labels: list[RawTextLabel] = []

    for el in svg.elements():
        layer = str(el.values.get("id") or "SVG")
        if isinstance(el, (Line, SimpleLine)):
            if el.x1 is not None and el.y1 is not None and el.x2 is not None and el.y2 is not None:
                segments.append(RawSegment(float(el.x1), -float(el.y1), float(el.x2), -float(el.y2), layer=layer, confidence=0.92))
        elif isinstance(el, Rect):
            x, y = float(el.x), -float(el.y)
            w, h = float(el.width), float(el.height)
            # Top-left (x, y) down to (x+w, y-h)
            segments.extend([
                RawSegment(x, y, x + w, y, layer=layer, confidence=0.9),
                RawSegment(x + w, y, x + w, y - h, layer=layer, confidence=0.9),
                RawSegment(x + w, y - h, x, y - h, layer=layer, confidence=0.9),
                RawSegment(x, y - h, x, y, layer=layer, confidence=0.9),
            ])
        elif isinstance(el, (SvgPolygon, Polyline)):
            pts = list(el.points)
            closed = isinstance(el, SvgPolygon)
            count = len(pts) if closed else max(0, len(pts) - 1)
            for i in range(count):
                p1, p2 = pts[i], pts[(i + 1) % len(pts)]
                segments.append(RawSegment(float(p1.x), -float(p1.y), float(p2.x), -float(p2.y), layer=layer, confidence=0.88))
        elif isinstance(el, SvgPath):
            for seg in el.segments(transformed=True):
                if seg.start is not None and seg.end is not None:
                    segments.append(
                        RawSegment(
                            float(seg.start.x),
                            -float(seg.start.y),
                            float(seg.end.x),
                            -float(seg.end.y),
                            layer=layer,
                            confidence=0.82,
                        )
                    )
        elif isinstance(el, SvgText) and el.text:
            labels.append(RawTextLabel(text=str(el.text), x=float(el.x), y=-float(el.y), layer=layer))

    return RawParseBundle(
        source_id=source_id,
        source_kind="svg",
        adapter_id="parser-svgelements",
        source_units="px",
        scale_to_m=scale_to_m,
        calibration_verified=False,
        segments=segments,
        labels=labels,
        warnings=["SVG scale is uncalibrated; verify meters-per-unit using a known corridor or door."],
        raw_metadata={"segment_count": len(segments), "label_count": len(labels)},
    )


def parse_pdf_file(file_path: Path, source_id: str, page_index: int = 0) -> RawParseBundle:
    """Extract vector lines/rects/text with pdfplumber (MIT); fall back to pypdfium2 + OpenCV for raster PDFs."""
    enforce_commercial_license("parser-pdfplumber")
    segments: list[RawSegment] = []
    labels: list[RawTextLabel] = []
    warnings: list[str] = []

    with pdfplumber.open(str(file_path)) as pdf:
        if page_index >= len(pdf.pages):
            raise ValueError(f"PDF page_index {page_index} out of range (pages={len(pdf.pages)})")
        page = pdf.pages[page_index]
        page_h = float(page.height)

        for line in page.lines or []:
            x1, y1 = float(line["x0"]), page_h - float(line["top"])
            x2, y2 = float(line["x1"]), page_h - float(line["bottom"])
            segments.append(RawSegment(x1, y1, x2, y2, layer="PDF-LINE", confidence=0.86))

        for rect in page.rects or []:
            x0, x1 = float(rect["x0"]), float(rect["x1"])
            y0, y1 = page_h - float(rect["bottom"]), page_h - float(rect["top"])
            segments.extend([
                RawSegment(x0, y0, x1, y0, layer="PDF-RECT", confidence=0.84),
                RawSegment(x1, y0, x1, y1, layer="PDF-RECT", confidence=0.84),
                RawSegment(x1, y1, x0, y1, layer="PDF-RECT", confidence=0.84),
                RawSegment(x0, y1, x0, y0, layer="PDF-RECT", confidence=0.84),
            ])

        for word in page.extract_words() or []:
            cx = (float(word["x0"]) + float(word["x1"])) / 2.0
            cy = page_h - (float(word["top"]) + float(word["bottom"])) / 2.0
            labels.append(RawTextLabel(text=str(word["text"]), x=cx, y=cy, layer="PDF-TEXT"))

    if len(segments) >= 4:
        return RawParseBundle(
            source_id=source_id,
            source_kind="pdf_vector",
            adapter_id="parser-pdfplumber",
            source_units="pt",
            scale_to_m=0.035,  # uncalibrated preview scale (1 pt ≈ 0.35 mm * 100 for 1:100 plans)
            calibration_verified=False,
            segments=segments,
            labels=labels,
            warnings=["PDF vector scale assumes ~1:100; calibrate with a known dimension before publish."],
            raw_metadata={"page_index": page_index, "mode": "vector"},
        )

    # No vector geometry detected -> rasterize with pypdfium2 (Apache-2.0) and process with OpenCV.
    enforce_commercial_license("parser-pypdfium2")
    enforce_commercial_license("geom-opencv")
    pdf_doc = pdfium.PdfDocument(str(file_path))
    bitmap = pdf_doc[page_index].render(scale=2.0)
    pil_img = bitmap.to_pil().convert("L")
    gray = np.array(pil_img)
    bundle = _extract_raster_hough(gray, source_id=source_id, adapter_id="parser-pypdfium2+geom-opencv")
    bundle.warnings.insert(0, "PDF had no vector lines; rasterized via pypdfium2 and extracted via OpenCV HoughLinesP.")
    return bundle


def parse_raster_image(file_path: Path, source_id: str) -> RawParseBundle:
    enforce_commercial_license("geom-opencv")
    gray = cv2.imread(str(file_path), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        raise ValueError("Unable to decode raster image file.")
    return _extract_raster_hough(gray, source_id=source_id, adapter_id="geom-opencv")


def _extract_raster_hough(gray: np.ndarray, *, source_id: str, adapter_id: str) -> RawParseBundle:
    h, w = gray.shape[:2]
    # Denoise + adaptive threshold for scanned blueprints.
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    binary = cv2.adaptiveThreshold(
        blur, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 15, 6
    )
    # Remove tiny speckle noise.
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    cleaned = cv2.morphologyEx(binary, cv2.MORPH_OPEN, kernel)

    lines = cv2.HoughLinesP(
        cleaned,
        rho=1,
        theta=math.pi / 180.0,
        threshold=60,
        minLineLength=max(24, min(w, h) // 25),
        maxLineGap=10,
    )

    segments: list[RawSegment] = []
    if lines is not None:
        for line in lines:
            x1, y1, x2, y2 = [float(v) for v in np.asarray(line).reshape(-1)[:4]]
            # Flip image Y so +Y points North/Up.
            segments.append(
                RawSegment(x1, float(h) - y1, x2, float(h) - y2, layer="RASTER-HOUGH", confidence=0.58)
            )

    return RawParseBundle(
        source_id=source_id,
        source_kind="raster_cv",
        adapter_id=adapter_id,
        source_units="px",
        scale_to_m=0.025,  # uncalibrated placeholder
        calibration_verified=False,
        segments=segments,
        labels=[],
        warnings=[
            "Raster OpenCV extraction emits wall-line hints only — verify walls, doors, labels, and scale manually."
        ],
        raw_metadata={"image_width": w, "image_height": h, "hough_lines": len(segments)},
    )
