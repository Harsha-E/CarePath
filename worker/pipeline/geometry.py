"""Canonical intermediate primitives and Shapely planar geometry normalization."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Literal

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import polygonize, unary_union

from contracts.python.models import (
    AccessibilityAttrs,
    Bounds2D,
    CoordinateTransform,
    Floor,
    Opening,
    POI,
    Provenance,
    Space,
    VerificationEntityRef,
    VerificationIssue,
    Wall,
)

SourceKind = Literal["dxf", "svg", "pdf_vector", "raster_cv", "manual"]


@dataclass
class RawSegment:
    x1: float
    y1: float
    x2: float
    y2: float
    layer: str = "0"
    confidence: float = 0.9


@dataclass
class RawTextLabel:
    text: str
    x: float
    y: float
    layer: str = "TEXT"


@dataclass
class RawParseBundle:
    source_id: str
    source_kind: SourceKind
    adapter_id: str
    source_units: Literal["mm", "cm", "m", "in", "ft", "pt", "px", "unknown"]
    scale_to_m: float
    calibration_verified: bool
    segments: list[RawSegment] = field(default_factory=list)
    labels: list[RawTextLabel] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    raw_metadata: dict[str, object] = field(default_factory=dict)


def _r3(v: float) -> float:
    return round(float(v), 3)


def _snap_val(v: float, tol: float) -> float:
    return round(v / tol) * tol


def _classify_space_type(name: str) -> Literal[
    "room", "corridor", "lobby", "waiting", "elevator_shaft", "stairwell", "ramp", "restroom", "restricted", "outdoor", "service"
]:
    low = name.lower()
    if "corridor" in low or "hall" in low or "passage" in low:
        return "corridor"
    if "lobby" in low or "reception" in low or "foyer" in low:
        return "lobby"
    if "waiting" in low:
        return "waiting"
    if "elevator" in low or "lift" in low:
        return "elevator_shaft"
    if "stair" in low:
        return "stairwell"
    if "ramp" in low:
        return "ramp"
    if "restroom" in low or "toilet" in low or "wc" in low or "washroom" in low:
        return "restroom"
    if "restrict" in low or "icu" in low or "ot " in low or "sterile" in low:
        return "restricted"
    return "room"


def normalize_and_polygonize(
    bundle: RawParseBundle,
    *,
    floor_id: str,
    floor_index: int,
    floor_label: str,
    snap_tol_m: float = 0.05,
    min_wall_len_m: float = 0.2,
    min_space_area_m2: float = 1.5,
) -> tuple[Floor, list[VerificationIssue], list[str]]:
    """Convert raw segments/labels into canonical metric Walls, Spaces, and VerificationIssues."""
    warnings = list(bundle.warnings)
    scale = bundle.scale_to_m if bundle.scale_to_m > 0 else 1.0

    # Transform to meters and snap endpoints to close microscopic CAD gaps.
    metric_lines: list[tuple[LineString, RawSegment]] = []
    min_x = min_y = float("inf")
    max_x = max_y = float("-inf")

    for seg in bundle.segments:
        x1 = _snap_val(seg.x1 * scale, snap_tol_m)
        y1 = _snap_val(seg.y1 * scale, snap_tol_m)
        x2 = _snap_val(seg.x2 * scale, snap_tol_m)
        y2 = _snap_val(seg.y2 * scale, snap_tol_m)
        if not all(math.isfinite(c) for c in (x1, y1, x2, y2)):
            continue
        length = math.hypot(x2 - x1, y2 - y1)
        if length < min_wall_len_m:
            continue
        line = LineString([(x1, y1), (x2, y2)])
        metric_lines.append((line, seg))
        min_x = min(min_x, x1, x2)
        min_y = min(min_y, y1, y2)
        max_x = max(max_x, x1, x2)
        max_y = max(max_y, y1, y2)

    if not metric_lines:
        min_x, min_y, max_x, max_y = 0.0, 0.0, 24.0, 14.0
        warnings.append("No wall segments >= 0.2m detected; created empty calibrated draft bounds.")

    # Normalize origin so building footprint starts near (0, 0) in positive local meters.
    offset_x = min_x if math.isfinite(min_x) else 0.0
    offset_y = min_y if math.isfinite(min_y) else 0.0

    walls: list[Wall] = []
    shifted_lines: list[LineString] = []
    for idx, (line, seg) in enumerate(metric_lines, start=1):
        (x1, y1), (x2, y2) = list(line.coords)[0], list(line.coords)[-1]
        sx1, sy1 = _r3(x1 - offset_x), _r3(y1 - offset_y)
        sx2, sy2 = _r3(x2 - offset_x), _r3(y2 - offset_y)
        shifted_lines.append(LineString([(sx1, sy1), (sx2, sy2)]))
        walls.append(
            Wall(
                id=f"wl_{floor_index}_{idx}",
                centerline=[(sx1, sy1), (sx2, sy2)],
                thickness_m=0.2,
                height_m=3.2,
                is_exterior=False,
                provenance=Provenance(
                    source=bundle.source_kind,
                    source_id=bundle.source_id,
                    source_layer=seg.layer,
                    confidence=min(1.0, max(0.0, seg.confidence)),
                    status="unverified",
                ),
            )
        )

    # Polygonize closed loops using Shapely (real planar topology extraction).
    spaces: list[Space] = []
    pois: list[POI] = []
    issues: list[VerificationIssue] = []

    shifted_labels = [
        RawTextLabel(
            text=lbl.text.strip(),
            x=_r3(lbl.x * scale - offset_x),
            y=_r3(lbl.y * scale - offset_y),
            layer=lbl.layer,
        )
        for lbl in bundle.labels
        if lbl.text.strip()
    ]

    if shifted_lines:
        noded = unary_union(shifted_lines)
        raw_polys = [p for p in polygonize(noded) if isinstance(p, Polygon) and p.area >= min_space_area_m2]
        # Exclude duplicate outer envelope polygon if it contains multiple child rooms.
        if len(raw_polys) > 2:
            raw_polys.sort(key=lambda p: p.area, reverse=True)
            largest = raw_polys[0]
            rest_union = unary_union(raw_polys[1:])
            if rest_union.area > largest.area * 0.75:
                raw_polys = raw_polys[1:]

        # Keep largest-to-smallest order for deterministic IDs.
        raw_polys.sort(key=lambda p: (round(p.centroid.y, 1), round(p.centroid.x, 1)))

        for idx, poly in enumerate(raw_polys, start=1):
            # Match any extracted text label inside this polygon.
            inside_labels = [lbl.text for lbl in shifted_labels if poly.contains(Point(lbl.x, lbl.y))]
            name = inside_labels[0] if inside_labels else f"Space {idx}"
            space_type = _classify_space_type(name)
            rep = poly.representative_point()
            exterior = [(_r3(px), _r3(py)) for px, py in poly.exterior.coords]
            if exterior[0] != exterior[-1]:
                exterior.append(exterior[0])

            sp_id = f"spc_{floor_index}_{idx}"
            spaces.append(
                Space(
                    id=sp_id,
                    name=name,
                    room_code=f"{floor_label}-{idx:02d}",
                    type=space_type,
                    department_id=None,
                    polygon=[exterior],
                    holes=[],
                    label_point=(_r3(rep.x), _r3(rep.y)),
                    is_navigable=space_type != "restricted",
                    accessibility=AccessibilityAttrs(
                        wheelchair_accessible=False,
                        stretcher_accessible=False,
                        verified=False,
                    ),
                    provenance=Provenance(
                        source=bundle.source_kind,
                        source_id=bundle.source_id,
                        source_layer="POLYGONIZE",
                        confidence=0.82 if inside_labels else 0.65,
                        status="unverified",
                    ),
                )
            )
            issues.append(
                VerificationIssue(
                    id=f"iss_acc_{sp_id}",
                    severity="blocking",
                    code="MISSING_ACCESSIBILITY",
                    floor_id=floor_id,
                    entity_ref=VerificationEntityRef(kind="space", id=sp_id),
                    location=(_r3(rep.x), _r3(rep.y)),
                    message=f"{name} extracted via Shapely polygonize — verify door opening and accessibility flags.",
                )
            )

    if not bundle.calibration_verified:
        cx = _r3((max_x - offset_x) / 2)
        cy = _r3((max_y - offset_y) / 2)
        issues.append(
            VerificationIssue(
                id=f"iss_scale_{floor_id}",
                severity="warning",
                code="UNCALIBRATED_SCALE",
                floor_id=floor_id,
                entity_ref=VerificationEntityRef(kind="floor", id=floor_id),
                location=(cx, cy),
                message=f"Verify extracted scale ({bundle.source_units} -> m, factor={scale}).",
            )
        )

    bounds = Bounds2D(
        min_x=0.0,
        min_y=0.0,
        max_x=_r3(max(1.0, max_x - offset_x)),
        max_y=_r3(max(1.0, max_y - offset_y)),
    )

    transform = CoordinateTransform(
        source_units=bundle.source_units,
        scale_x=scale,
        scale_y=scale,
        rotation_deg=0.0,
        translate_x=_r3(-offset_x),
        translate_y=_r3(-offset_y),
        calibration_method="cad_header" if bundle.calibration_verified else "uncalibrated",
        calibration_verified=bundle.calibration_verified,
    )

    floor = Floor(
        id=floor_id,
        floor_index=floor_index,
        floor_label=floor_label,
        elevation_m=_r3(floor_index * 4.0),
        floor_to_floor_height_m=4.0,
        bounds_m=bounds,
        transform=transform,
        walls=walls,
        spaces=spaces,
        openings=[],  # Never silently invent doors.
        pois=pois,
    )
    return floor, issues, warnings
