"""Concrete license-cleared floor-plan parsers using ezdxf, svgelements, pdfplumber, pypdfium2, and OpenCV."""

from __future__ import annotations

import math
import re
from pathlib import Path

import cv2
import ezdxf
import numpy as np
import pdfplumber
import pypdfium2 as pdfium
from svgelements import Line, Path as SvgPath, Polygon as SvgPolygon, Polyline, Rect, SimpleLine, SVG, Text as SvgText

from worker.adapters.base import enforce_commercial_license
from worker.pipeline.geometry import RawOpening, RawParseBundle, RawSegment, RawTextLabel

_DOOR_NAME_RE = re.compile(r"(door|\bdr\b|swing|opening|a-door|a-glaz-door)", re.IGNORECASE)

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
    openings: list[RawOpening] = []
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
        elif etype == "ARC":
            radius_m = float(entity.dxf.radius) * scale
            start_a = float(entity.dxf.start_angle) % 360.0
            end_a = float(entity.dxf.end_angle) % 360.0
            sweep = (end_a - start_a) % 360.0
            # Classic architectural door swing arc: ~65°–125° sweep and 0.55–1.85 m radius.
            if (65.0 <= sweep <= 125.0) and (0.55 <= radius_m <= 1.85):
                c = entity.dxf.center
                mid_rad = math.radians(start_a + sweep * 0.5)
                cx = float(c.x) + math.cos(mid_rad) * float(entity.dxf.radius) * 0.5
                cy = float(c.y) + math.sin(mid_rad) * float(entity.dxf.radius) * 0.5
                openings.append(
                    RawOpening(
                        x=cx,
                        y=cy,
                        width_m=round(radius_m, 3),
                        angle_deg=(start_a + 90.0) % 360.0,
                        kind="double_door" if radius_m >= 1.35 else "door",
                        layer=layer,
                        confidence=0.78 if _DOOR_NAME_RE.search(layer) else 0.62,
                    )
                )
        elif etype == "INSERT":
            bname = str(entity.dxf.name) if entity.dxf.hasattr("name") else ""
            if _DOOR_NAME_RE.search(bname) or _DOOR_NAME_RE.search(layer):
                ins = entity.dxf.insert
                rot = float(entity.dxf.rotation) if entity.dxf.hasattr("rotation") else 0.0
                sx = abs(float(entity.dxf.xscale)) if entity.dxf.hasattr("xscale") else 1.0
                est_w = max(0.75, min(2.4, sx * 0.9 if sx <= 3.0 else sx * scale))
                openings.append(
                    RawOpening(
                        x=float(ins.x),
                        y=float(ins.y),
                        width_m=round(est_w, 3),
                        angle_deg=rot % 360.0,
                        kind="double_door" if est_w >= 1.4 else "door",
                        layer=layer,
                        confidence=0.74,
                    )
                )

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
        openings=openings,
        warnings=warnings,
        raw_metadata={
            "insunits": insunits,
            "entity_count": len(segments) + len(labels) + len(openings),
            "door_candidates": len(openings),
        },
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
    openings: list[RawOpening] = []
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


def _merge_collinear_segments(
    segments: list[RawSegment],
    *,
    angle_tol_deg: float = 6.0,
    perp_tol_px: float = 14.0,
    gap_tol_px: float = 22.0,
    min_merged_len_px: float = 24.0,
) -> list[RawSegment]:
    """
    Deterministically cluster & merge fragmented/double-edge HoughLinesP segments
    into clean architectural wall centerlines.
    """
    if len(segments) <= 1:
        return segments

    # Split into horizontal-ish, vertical-ish, and diagonal buckets for stable merging.
    items: list[tuple[float, float, float, float, float, float]] = []
    for s in segments:
        dx = s.x2 - s.x1
        dy = s.y2 - s.y1
        length = math.hypot(dx, dy)
        if length < 6.0:
            continue
        ang = math.degrees(math.atan2(dy, dx)) % 180.0
        items.append((s.x1, s.y1, s.x2, s.y2, ang, length))

    used = [False] * len(items)
    merged: list[RawSegment] = []

    for i in range(len(items)):
        if used[i]:
            continue
        used[i] = True
        x1, y1, x2, y2, ang_i, _ = items[i]
        rad = math.radians(ang_i)
        ux, uy = math.cos(rad), math.sin(rad)
        nx, ny = -uy, ux

        def proj(px: float, py: float) -> tuple[float, float]:
            return px * ux + py * uy, px * nx + py * ny

        t1, n1 = proj(x1, y1)
        t2, n2 = proj(x2, y2)
        t_min, t_max = min(t1, t2), max(t1, t2)
        n_sum = (n1 + n2) * 0.5
        count = 1

        # Greedy iterative expansion to catch transitive collinear overlaps/gaps.
        changed = True
        while changed:
            changed = False
            n_avg = n_sum / count
            for j in range(len(items)):
                if used[j]:
                    continue
                jx1, jy1, jx2, jy2, ang_j, _ = items[j]
                adiff = abs(ang_j - ang_i)
                adiff = min(adiff, 180.0 - adiff)
                if adiff > angle_tol_deg:
                    continue
                jt1, jn1 = proj(jx1, jy1)
                jt2, jn2 = proj(jx2, jy2)
                jn_avg = (jn1 + jn2) * 0.5
                if abs(jn_avg - n_avg) > perp_tol_px:
                    continue
                jt_min, jt_max = min(jt1, jt2), max(jt1, jt2)
                if jt_max < t_min - gap_tol_px or jt_min > t_max + gap_tol_px:
                    continue
                used[j] = True
                t_min = min(t_min, jt_min)
                t_max = max(t_max, jt_max)
                n_sum += jn_avg
                count += 1
                changed = True

        if t_max - t_min < min_merged_len_px:
            continue
        n_final = n_sum / count
        mx1 = ux * t_min + nx * n_final
        my1 = uy * t_min + ny * n_final
        mx2 = ux * t_max + nx * n_final
        my2 = uy * t_max + ny * n_final
        merged.append(RawSegment(mx1, my1, mx2, my2, layer="RASTER-MERGED", confidence=min(0.75, 0.55 + count * 0.03)))

    return merged


def _snap_and_extend_junctions(
    segments: list[RawSegment],
    *,
    max_extend_px: float = 18.0,
    min_angle_deg: float = 25.0,
) -> list[RawSegment]:
    """
    Close tiny T-junction and L-corner gaps between merged raster wall centerlines
    by extending/snapping each endpoint along its segment axis onto the nearest
    intersecting non-parallel wall within `max_extend_px`.
    """
    if len(segments) <= 1:
        return segments

    sin_min = math.sin(math.radians(min_angle_deg))
    out: list[RawSegment] = []

    for i, s in enumerate(segments):
        dx = s.x2 - s.x1
        dy = s.y2 - s.y1
        length = math.hypot(dx, dy)
        if length < 1e-6:
            out.append(s)
            continue
        ux, uy = dx / length, dy / length

        def snap_end(ex: float, ey: float, dir_x: float, dir_y: float) -> tuple[float, float]:
            best_pt: tuple[float, float] | None = None
            best_score = max_extend_px + 1.0
            for j, t in enumerate(segments):
                if i == j:
                    continue
                tdx = t.x2 - t.x1
                tdy = t.y2 - t.y1
                tlen = math.hypot(tdx, tdy)
                if tlen < 1e-6:
                    continue
                tux, tuy = tdx / tlen, tdy / tlen
                cross = dir_x * tuy - dir_y * tux
                if abs(cross) < sin_min:
                    continue
                # Solve: (ex, ey) + a * (dir_x, dir_y) = (t.x1, t.y1) + b * (tux, tuy)
                rx = t.x1 - ex
                ry = t.y1 - ey
                a = (rx * tuy - ry * tux) / cross
                b = (rx * dir_y - ry * dir_x) / cross
                # Accept forward gap closing (0 <= a <= max_extend_px) or tiny overshoot (-8 <= a < 0).
                if a > max_extend_px or a < -8.0:
                    continue
                if b < -max_extend_px or b > tlen + max_extend_px:
                    continue
                score = abs(a)
                if score < best_score:
                    best_score = score
                    best_pt = (ex + dir_x * a, ey + dir_y * a)
            return best_pt if best_pt is not None else (ex, ey)

        nx1, ny1 = snap_end(s.x1, s.y1, -ux, -uy)
        nx2, ny2 = snap_end(s.x2, s.y2, ux, uy)
        out.append(RawSegment(nx1, ny1, nx2, ny2, layer=s.layer, confidence=s.confidence))

    return out


def _extract_ocr_labels(gray: np.ndarray) -> tuple[list[RawTextLabel], str]:
    """
    Commercial-license-safe optional OCR hook for raster blueprints.
    Tries RapidOCR (Apache-2.0) first, then Tesseract/pytesseract (Apache-2.0).
    Returns (labels, engine_name); degrades gracefully with empty list if neither is installed.
    """
    h = gray.shape[0]
    labels: list[RawTextLabel] = []

    try:
        from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]

        engine = RapidOCR()
        result, _ = engine(gray)
        if result:
            for box, text, conf in result:
                clean = str(text).strip()
                if not clean or float(conf) < 0.45:
                    continue
                cx = sum(pt[0] for pt in box) / len(box)
                cy = sum(pt[1] for pt in box) / len(box)
                labels.append(RawTextLabel(text=clean, x=float(cx), y=float(h) - float(cy), layer="OCR-RAPID"))
        return labels, "rapidocr-onnxruntime"
    except Exception:
        pass

    try:
        import pytesseract  # type: ignore[import-not-found]
        from pytesseract import Output  # type: ignore[import-not-found]

        data = pytesseract.image_to_data(gray, output_type=Output.DICT)
        n = len(data.get("text", []))
        for i in range(n):
            clean = str(data["text"][i]).strip()
            try:
                conf = float(data["conf"][i])
            except (TypeError, ValueError):
                conf = -1.0
            if not clean or conf < 45.0:
                continue
            cx = float(data["left"][i]) + float(data["width"][i]) * 0.5
            cy = float(data["top"][i]) + float(data["height"][i]) * 0.5
            labels.append(RawTextLabel(text=clean, x=cx, y=float(h) - cy, layer="OCR-TESSERACT"))
        return labels, "pytesseract"
    except Exception:
        pass

    return [], "none"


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

    raw_segments: list[RawSegment] = []
    if lines is not None:
        for line in lines:
            x1, y1, x2, y2 = [float(v) for v in np.asarray(line).reshape(-1)[:4]]
            # Flip image Y so +Y points North/Up.
            raw_segments.append(
                RawSegment(x1, float(h) - y1, x2, float(h) - y2, layer="RASTER-HOUGH", confidence=0.58)
            )

    merged_segments = _snap_and_extend_junctions(_merge_collinear_segments(raw_segments))
    ocr_labels, ocr_engine = _extract_ocr_labels(gray)

    warnings = [
        "Raster OpenCV extraction merges collinear wall lines and snaps T-junctions/L-corners; verify walls, doors, labels, and scale manually."
    ]
    if ocr_engine == "none":
        warnings.append(
            "No optional Apache-2.0 OCR engine (rapidocr-onnxruntime or pytesseract) is installed; raster room labels were not extracted."
        )

    return RawParseBundle(
        source_id=source_id,
        source_kind="raster_cv",
        adapter_id=adapter_id,
        source_units="px",
        scale_to_m=0.025,  # uncalibrated placeholder
        calibration_verified=False,
        segments=merged_segments,
        labels=ocr_labels,
        warnings=warnings,
        raw_metadata={
            "image_width": w,
            "image_height": h,
            "hough_lines": len(raw_segments),
            "merged_walls": len(merged_segments),
            "ocr_engine": ocr_engine,
            "ocr_labels": len(ocr_labels),
        },
    )
