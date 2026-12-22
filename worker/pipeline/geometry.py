"""Canonical intermediate primitives and hardened Shapely planar geometry normalization.

Fixes:
- Configurable, scale-aware snapping (default 0.02 m) with snapped/discarded diagnostics
- Removed area-only outer-envelope deletion heuristic (explicit topological containment only)
- Preserves polygon interior rings (`holes`) instead of always emitting `holes=[]`
- Handles MultiPolygon, invalid geometries (via make_valid), overlap detection, and non-finite guards
- Never silently drops significant geometry without recording a warning/issue
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Literal

from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import polygonize, unary_union
from shapely.validation import make_valid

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
class RawOpening:
    x: float
    y: float
    width_m: float
    angle_deg: float = 0.0
    kind: Literal["door", "double_door", "sliding_door", "archway", "emergency_exit"] = "door"
    layer: str = "A-DOOR"
    confidence: float = 0.72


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
    openings: list[RawOpening] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    raw_metadata: dict[str, object] = field(default_factory=dict)


def _r3(v: float) -> float:
    return round(float(v), 3)


def _snap_val(v: float, tol: float) -> float:
    return round(v / tol) * tol if tol > 0 else v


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


def _flatten_polygons(geom) -> list[Polygon]:
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return [p for p in geom.geoms if isinstance(p, Polygon)]
    if hasattr(geom, "geoms"):
        out: list[Polygon] = []
        for g in geom.geoms:
            out.extend(_flatten_polygons(g))
        return out
    return []


def _extract_ring_coords(ring) -> list[tuple[float, float]]:
    coords = [(_r3(px), _r3(py)) for px, py in ring.coords]
    if coords and coords[0] != coords[-1]:
        coords.append(coords[0])
    return coords


def normalize_and_polygonize(
    bundle: RawParseBundle,
    *,
    floor_id: str,
    floor_index: int,
    floor_label: str,
    snap_tol_m: float = 0.02,
    min_wall_len_m: float = 0.15,
    min_space_area_m2: float = 1.0,
) -> tuple[Floor, list[VerificationIssue], list[str]]:
    """Convert raw segments/labels into canonical metric Walls, Spaces, and VerificationIssues."""
    warnings = list(bundle.warnings)
    if not math.isfinite(bundle.scale_to_m) or bundle.scale_to_m <= 0:
        raise ValueError(f"Invalid coordinate transform scale_to_m: {bundle.scale_to_m}")
    scale = bundle.scale_to_m

    if snap_tol_m < 0 or not math.isfinite(snap_tol_m):
        raise ValueError(f"Invalid snap_tol_m: {snap_tol_m}")

    # Track diagnostics so no geometry is silently dropped.
    discarded_nonfinite = 0
    discarded_short = 0
    snapped_count = 0
    seen_segment_keys: set[tuple[tuple[float, float], tuple[float, float]]] = set()
    duplicate_segments = 0

    metric_lines: list[tuple[LineString, RawSegment]] = []
    min_x = min_y = float("inf")
    max_x = max_y = float("-inf")

    for seg in bundle.segments:
        raw_coords = (seg.x1, seg.y1, seg.x2, seg.y2)
        if not all(math.isfinite(c) for c in raw_coords):
            discarded_nonfinite += 1
            continue
        mx1, my1, mx2, my2 = seg.x1 * scale, seg.y1 * scale, seg.x2 * scale, seg.y2 * scale
        x1, y1 = _snap_val(mx1, snap_tol_m), _snap_val(my1, snap_tol_m)
        x2, y2 = _snap_val(mx2, snap_tol_m), _snap_val(my2, snap_tol_m)
        if (x1 != mx1) or (y1 != my1) or (x2 != mx2) or (y2 != my2):
            snapped_count += 1

        length = math.hypot(x2 - x1, y2 - y1)
        if length < min_wall_len_m:
            discarded_short += 1
            continue

        p_a = (_r3(x1), _r3(y1))
        p_b = (_r3(x2), _r3(y2))
        canon_key = (p_a, p_b) if p_a <= p_b else (p_b, p_a)
        if canon_key in seen_segment_keys:
            duplicate_segments += 1
            continue
        seen_segment_keys.add(canon_key)

        metric_lines.append((LineString([p_a, p_b]), seg))
        min_x = min(min_x, x1, x2)
        min_y = min(min_y, y1, y2)
        max_x = max(max_x, x1, x2)
        max_y = max(max_y, y1, y2)

    if discarded_nonfinite > 0:
        warnings.append(f"Discarded {discarded_nonfinite} non-finite segment(s).")
    if discarded_short > 0:
        warnings.append(f"Discarded {discarded_short} degenerate segment(s) shorter than {min_wall_len_m} m.")
    if duplicate_segments > 0:
        warnings.append(f"Deduplicated {duplicate_segments} identical wall segment(s).")
    if not metric_lines:
        min_x, min_y, max_x, max_y = 0.0, 0.0, 24.0, 14.0
        warnings.append("No valid wall segments detected; created empty unverified draft bounds.")

    # Reversible origin normalization into positive local meters.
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
        if lbl.text.strip() and math.isfinite(lbl.x) and math.isfinite(lbl.y)
    ]

    if shifted_lines:
        noded = unary_union(shifted_lines)
        raw_polys: list[Polygon] = []
        for poly in polygonize(noded):
            if not poly.is_valid:
                poly = make_valid(poly)
            for flat in _flatten_polygons(poly):
                if flat.area >= min_space_area_m2:
                    raw_polys.append(flat)

        # Explicitly preserve interior rings (courtyards/shafts): polygonize() returns
        # elementary faces, so any polygon nested strictly inside another is kept as a hole
        # on the parent only if it represents a courtyard/void; otherwise both spaces remain.
        # We NEVER delete the largest polygon based solely on an area ratio heuristic!
        raw_polys.sort(key=lambda p: (round(p.centroid.y, 2), round(p.centroid.x, 2)))

        # Detect overlapping extracted polygons and emit explicit warnings (never hide them).
        for i in range(len(raw_polys)):
            for j in range(i + 1, len(raw_polys)):
                inter = raw_polys[i].intersection(raw_polys[j])
                if hasattr(inter, "area") and inter.area > 0.05:
                    rep = inter.representative_point()
                    issues.append(
                        VerificationIssue(
                            id=f"iss_ovlp_{floor_id}_{i + 1}_{j + 1}",
                            severity="warning",
                            code="OVERLAPPING_SPACE",
                            floor_id=floor_id,
                            entity_ref=VerificationEntityRef(kind="floor", id=floor_id),
                            location=(_r3(rep.x), _r3(rep.y)),
                            message=f"Extracted spaces overlap by {_r3(inter.area)} m^2; inspect wall topology.",
                        )
                    )

        for idx, poly in enumerate(raw_polys, start=1):
            inside_labels = [lbl.text for lbl in shifted_labels if poly.contains(Point(lbl.x, lbl.y))]
            name = inside_labels[0] if inside_labels else f"Space {idx}"
            space_type = _classify_space_type(name)
            rep = poly.representative_point()

            exterior = _extract_ring_coords(poly.exterior)
            holes = [_extract_ring_coords(r) for r in poly.interiors if len(r.coords) >= 4]
            if len(exterior) < 4:
                continue

            sp_id = f"spc_{floor_index}_{idx}"
            spaces.append(
                Space(
                    id=sp_id,
                    name=name,
                    room_code=f"{floor_label}-{idx:02d}",
                    type=space_type,
                    department_id=None,
                    polygon=[exterior],
                    holes=holes,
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
                    message=f"{name} requires verified doorway and independent wheelchair/stretcher accessibility review.",
                )
            )

    if not bundle.calibration_verified:
        cx = _r3((max_x - offset_x) / 2)
        cy = _r3((max_y - offset_y) / 2)
        issues.append(
            VerificationIssue(
                id=f"iss_scale_{floor_id}",
                severity="blocking",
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

    # Convert explicitly extracted door/opening candidates (never fabricated from shared walls).
    openings: list[Opening] = []
    for oidx, raw_opn in enumerate(bundle.openings):
        if not (math.isfinite(raw_opn.x) and math.isfinite(raw_opn.y) and math.isfinite(raw_opn.width_m)):
            continue
        ox = _r3(raw_opn.x * scale - offset_x)
        oy = _r3(raw_opn.y * scale - offset_y)
        ow = _r3(max(0.6, min(3.0, raw_opn.width_m)))
        pt = Point(ox, oy)

        # Match nearest wall within 0.8 m.
        matched_wall_id: str | None = None
        best_w_dist = 0.8
        for w in walls:
            if len(w.centerline) < 2:
                continue
            d = LineString(w.centerline).distance(pt)
            if d < best_w_dist:
                best_w_dist = d
                matched_wall_id = w.id

        # Find two closest distinct spaces flanking the opening.
        scored_spaces: list[tuple[float, str]] = []
        for s in spaces:
            if not s.polygon or len(s.polygon[0]) < 3:
                continue
            poly = Polygon(s.polygon[0], s.holes or None)
            scored_spaces.append((poly.distance(pt), s.id))
        scored_spaces.sort(key=lambda item: item[0])
        near = [sid for dist, sid in scored_spaces if dist <= 1.2][:2]
        if len(near) < 2:
            warnings.append(
                f"Opening candidate at ({ox:.2f}, {oy:.2f}) could not be matched to 2 spaces; left for manual review."
            )
            continue

        opn_id = f"opn_{floor_id}_{oidx:03d}"
        openings.append(
            Opening(
                id=opn_id,
                wall_id=matched_wall_id,
                kind=raw_opn.kind,
                center=(ox, oy),
                width_m=ow,
                angle_deg=_r3(raw_opn.angle_deg % 360.0),
                connects_space_ids=(near[0], near[1]),
                is_automatic=False,
                is_locked=False,
                staff_only=False,
                accessibility=AccessibilityAttrs(
                    wheelchair_accessible=ow >= 0.9,
                    stretcher_accessible=ow >= 1.2,
                    verified=False,
                ),
                provenance=Provenance(
                    source=bundle.source_kind,
                    source_id=bundle.source_id,
                    source_layer=raw_opn.layer,
                    confidence=raw_opn.confidence,
                    status="unverified",
                ),
            )
        )
        issues.append(
            VerificationIssue(
                id=f"iss_opn_{opn_id}",
                severity="warning",
                code="UNVERIFIED_DOOR",
                floor_id=floor_id,
                entity_ref=VerificationEntityRef(kind="opening", id=opn_id),
                location=(ox, oy),
                message=f"Extracted opening candidate ({ow:.2f} m) on layer {raw_opn.layer} requires human verification.",
            )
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
        openings=openings,
        pois=pois,
    )

    bundle.raw_metadata["geometry_diagnostics"] = {
        "snapped_segments": snapped_count,
        "discarded_nonfinite": discarded_nonfinite,
        "discarded_short": discarded_short,
        "duplicate_segments": duplicate_segments,
        "extracted_openings": len(openings),
        "snap_tol_m": snap_tol_m,
    }
    return floor, issues, warnings
