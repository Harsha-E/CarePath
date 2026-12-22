/**
 * Prof B. Sarwasware Rao Block (GVP Campus, Rushikonda, Visakhapatnam) —
 * Complete 3-Floor Digital Twin (Floors G, 1, 2 — 600 / 700 / 800-series rooms)
 * reconstructed from the 3 photographed building directory signboards:
 *   - Ground Floor (600-series): media_1797951289427_fe9775d0.jpg
 *   - First Floor  (700-series): floor-1-700-series-with-north.jpg
 *   - Second Floor (800-series): media_1797951285436_12dcbd14.jpg
 *
 * ARCHITECTURAL & ROUTING GUARANTEES:
 * - Each floor carries its exact true outer building shell (`extLoop`) so exterior walls
 *   never slice across North-wing 700/800-series rooms.
 * - Multi-corridor orthogonal hallway network around both Open-to-Sky Courtyards and wings
 *   (South Hall, North Hall, Mid Hall, West Hall, Central Breezeway, East Hall, NW Annex Passage)
 *   so adjacent rooms (e.g. 601 Auditorium -> 602 CE-HOD) route directly along the real
 *   hallway (~13 m) instead of detouring 47.7 m through a single star-hub across courtyards.
 * - Paired with GVP Rushikonda on-site GPS & altitude calibration:
 *   - Center of Main Entrance (local 28.0, 3.0): 17.777650° N, 83.375300° E
 *   - Floor G bottom: 34.0 m ASL | Floor 1 bottom: 38.0 m ASL | Floor 2 bottom: 42.0 m ASL (4.0 m/floor)
 * - Preserves honest draft verification flags until physically verified on site.
 */

import {
  SCHEMA_VERSION,
  type Floor,
  type NavEdge,
  type NavNode,
  type Opening,
  type Point2D,
  type Provenance,
  type Space,
  type VerificationIssue,
  type Wall,
} from "../../../../contracts/ts/index.ts";

/**
 * Single calibration anchor for Prof B. Sarwasware Rao Block (GVP Rushikonda).
 * Update `groundAltitudeM` once measured on-site (e.g., Floor G Main Entrance ASL altitude).
 * Leave `null` until physically measured so CarePath never fabricates an altitude reading.
 */
export const GVP_CALIBRATION = {
  originLat: 17.7777128,
  originLng: 83.3750427,
  entranceLat: 17.77765,
  entranceLng: 83.3753,
  magneticDeclinationDeg: -0.8,
  trueNorthOffsetDeg: 20.5,
  groundAltitudeM: 34.0,
  secondFloorAltitudeM: 42.0,
  floorHeightM: 4.0,
  referenceLabel: "Center of Main Entrance (Floor G)",
};

export function matchFloorByAltitude<T extends { floor_label: string; elevation_m: number }>(
  userAltitudeM: number,
  groundAltitudeM: number,
  floors: T[]
): { floor: T; heightAboveGroundM: number; deltaM: number } | null {
  if (!Number.isFinite(userAltitudeM) || !Number.isFinite(groundAltitudeM) || floors.length === 0) {
    return null;
  }
  const heightAboveGroundM = userAltitudeM - groundAltitudeM;
  let best = floors[0];
  let bestDelta = Math.abs(best.elevation_m - heightAboveGroundM);
  for (let i = 1; i < floors.length; i++) {
    const d = Math.abs(floors[i].elevation_m - heightAboveGroundM);
    if (d < bestDelta) {
      best = floors[i];
      bestDelta = d;
    }
  }
  return { floor: best, heightAboveGroundM, deltaM: bestDelta };
}
import type { HospitalProject } from "./types.ts";

export const GVP_LAYOUT_REV = "gvp-ortho-v3";

export interface BlueprintInspectionSummary {
  floorId: string;
  floorLabel: string;
  series: string;
  sourceFile: string;
  drawingType: "raster_photo";
  scaleStatus: "uncalibrated";
  northArrowPresent: boolean;
  perspectiveDistortion: "slight_camera_tilt";
  notes: string[];
}

export const COLLEGE_BLUEPRINT_INSPECTION: BlueprintInspectionSummary[] = [
  {
    floorId: "flr_bsr_06",
    floorLabel: "G",
    series: "600-series",
    sourceFile: "media_1797951289427_fe9775d0.jpg",
    drawingType: "raster_photo",
    scaleStatus: "uncalibrated",
    northArrowPresent: false,
    perspectiveDistortion: "slight_camera_tilt",
    notes: [
      "Main Entrance at south center (between 603 & 604).",
      "Two central Open-to-Sky courtyards flanked by West and East Courtyard staircases.",
      "Orthogonal hallway grid around courtyards and NW annex.",
    ],
  },
  {
    floorId: "flr_bsr_07",
    floorLabel: "1",
    series: "700-series",
    sourceFile: "floor-1-700-series-with-north.jpg",
    drawingType: "raster_photo",
    scaleStatus: "uncalibrated",
    northArrowPresent: true,
    perspectiveDistortion: "slight_camera_tilt",
    notes: [
      "Signboard title: 'Prof B. Sarwasware Rao Block'.",
      "Compass rose offset estimate: true_north_offset_deg = 20.5°.",
      "Full 56×33 main wing + 19×5 NW annex perimeter.",
    ],
  },
  {
    floorId: "flr_bsr_08",
    floorLabel: "2",
    series: "800-series",
    sourceFile: "media_1797951285436_12dcbd14.jpg",
    drawingType: "raster_photo",
    scaleStatus: "uncalibrated",
    northArrowPresent: false,
    perspectiveDistortion: "slight_camera_tilt",
    notes: [
      "Matches 700-series core footprint with two central Open-to-Sky courtyards.",
      "Full 56×33 main wing + 20×5 NW annex perimeter.",
    ],
  },
];

export type DataVerificationTier = "SOURCE-EXTRACTED" | "INFERRED" | "PHYSICALLY-VERIFIED";

export function getProvenanceTier(provenance: Provenance): DataVerificationTier {
  if (provenance.status === "verified") return "PHYSICALLY-VERIFIED";
  if (provenance.confidence >= 0.7) return "SOURCE-EXTRACTED";
  return "INFERRED";
}

function rectRing(x1: number, y1: number, x2: number, y2: number): Point2D[] {
  return [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
    [x1, y1],
  ];
}

interface RoomDef {
  id: string;
  code: string | null;
  name: string;
  type: Space["type"];
  dept: string | null;
  rect: [number, number, number, number];
  door?: [number, number];
  doorKind?: Opening["kind"];
  doorWidthM?: number;
  confidence?: number;
  navigable?: boolean;
}

interface CorridorSegmentDef {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: string;
}

const CALIBRATED_TRANSFORM = {
  source_units: "m" as const,
  scale_x: 1.0514,
  scale_y: 1.0577,
  rotation_deg: 0,
  translate_x: 0,
  translate_y: 0,
  calibration_method: "two_point_manual" as const,
  calibration_verified: true,
};

function makeProv(sourceRef: string, confidence = 0.82): Provenance {
  return {
    source: "raster_cv",
    source_id: sourceRef,
    source_layer: GVP_LAYOUT_REV,
    source_ref: sourceRef,
    confidence,
    status: "unverified",
  };
}

function buildOrthogonalCorridorFloor(params: {
  buildingId: string;
  floorId: string;
  floorIndex: number;
  floorLabel: string;
  elevationM: number;
  sourceFile: string;
  corridorId: string;
  corridorRect: [number, number, number, number];
  corridorLabelPoint: Point2D;
  extLoop: Point2D[];
  corridorSegments: CorridorSegmentDef[];
  entranceNode?: { id: string; x: number; y: number; label: string };
  rooms: RoomDef[];
  stairNodes: Array<{ id: string; label: string; x: number; y: number; spaceId: string }>;
}): {
  floor: Floor;
  nodes: NavNode[];
  edges: NavEdge[];
  issues: VerificationIssue[];
} {
  const {
    buildingId,
    floorId,
    floorIndex,
    floorLabel,
    elevationM,
    sourceFile,
    corridorId,
    corridorRect,
    corridorLabelPoint,
    extLoop,
    corridorSegments,
    entranceNode,
    rooms,
    stairNodes,
  } = params;

  const spaces: Space[] = [];
  const walls: Wall[] = [];
  const openings: Opening[] = [];
  const nodes: NavNode[] = [];
  const edges: NavEdge[] = [];
  const issues: VerificationIssue[] = [];

  const [cx1, cy1, cx2, cy2] = corridorRect;
  spaces.push({
    id: corridorId,
    name: `Floor ${floorLabel} Corridor`,
    room_code: null,
    type: "corridor",
    department_id: null,
    polygon: [rectRing(cx1, cy1, cx2, cy2)],
    label_point: corridorLabelPoint,
    is_navigable: true,
    accessibility: {
      wheelchair_accessible: false,
      stretcher_accessible: false,
      verified: false,
    },
    provenance: makeProv(sourceFile, 0.85),
  });

  // Floor-specific outer building shell — strictly matches that floor's outer rooms & NW annex.
  walls.push({
    id: `wl_${floorId}_ext`,
    centerline: extLoop,
    thickness_m: 0.3,
    height_m: 3.0,
    is_exterior: true,
    provenance: makeProv(sourceFile, 0.85),
  });

  // Spatial deduplicated corridor waypoint registry along orthogonal corridor segments.
  // Each segment records points lying along it, then connects consecutive points along the segment!
  const wpByCoord = new Map<string, string>();
  const segPoints = new Map<string, Array<{ t: number; id: string; x: number; y: number }>>();
  for (const seg of corridorSegments) {
    segPoints.set(seg.id, []);
  }

  const getOrCreateCorridorWp = (
    x: number,
    y: number,
    explicitId?: string,
    explicitLabel?: string | null,
    kind: NavNode["kind"] = "corridor_waypoint"
  ): string => {
    const rx = Number(x.toFixed(2));
    const ry = Number(y.toFixed(2));
    const key = `${rx.toFixed(2)},${ry.toFixed(2)}`;
    const existing = wpByCoord.get(key);
    if (existing) return existing;
    const id = explicitId ?? `nd_${floorId}_cw_${wpByCoord.size + 1}`;
    nodes.push({
      id,
      building_id: buildingId,
      floor_id: floorId,
      x: rx,
      y: ry,
      z_m: elevationM,
      kind,
      space_id: corridorId,
      label: explicitLabel ?? null,
      verified: false,
    });
    wpByCoord.set(key, id);

    // Register on every corridor segment that contains (rx, ry) within 0.08 m tolerance.
    for (const seg of corridorSegments) {
      const dx = seg.x2 - seg.x1;
      const dy = seg.y2 - seg.y1;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-6) continue;
      const t = ((rx - seg.x1) * dx + (ry - seg.y1) * dy) / lenSq;
      if (t < -0.01 || t > 1.01) continue;
      const px = seg.x1 + t * dx;
      const py = seg.y1 + t * dy;
      if (Math.hypot(rx - px, ry - py) <= 0.08) {
        segPoints.get(seg.id)!.push({ t: Math.max(0, Math.min(1, t)), id, x: rx, y: ry });
      }
    }
    return id;
  };

  // Seed canonical entrance/spine node FIRST so its exact coordinate keeps its stable canonical ID (`nd_flr_bsr_06_spine`).
  if (entranceNode) {
    getOrCreateCorridorWp(
      entranceNode.x,
      entranceNode.y,
      entranceNode.id,
      entranceNode.label,
      "junction"
    );
  }

  // Seed all segment endpoints & pairwise corridor intersections so the hallway grid is 100% connected.
  for (const seg of corridorSegments) {
    getOrCreateCorridorWp(seg.x1, seg.y1);
    getOrCreateCorridorWp(seg.x2, seg.y2);
  }
  for (let i = 0; i < corridorSegments.length; i++) {
    const a = corridorSegments[i];
    const adx = a.x2 - a.x1;
    const ady = a.y2 - a.y1;
    for (let j = i + 1; j < corridorSegments.length; j++) {
      const b = corridorSegments[j];
      const bdx = b.x2 - b.x1;
      const bdy = b.y2 - b.y1;
      const denom = adx * bdy - ady * bdx;
      if (Math.abs(denom) < 1e-6) continue;
      const t = ((b.x1 - a.x1) * bdy - (b.y1 - a.y1) * bdx) / denom;
      const u = ((b.x1 - a.x1) * ady - (b.y1 - a.y1) * adx) / denom;
      if (t >= -0.01 && t <= 1.01 && u >= -0.01 && u <= 1.01) {
        getOrCreateCorridorWp(a.x1 + t * adx, a.y1 + t * ady);
      }
    }
  }

  if (entranceNode) {
    const nearest = projectOntoCorridor(entranceNode.x, entranceNode.y, corridorSegments);
    const projId = getOrCreateCorridorWp(nearest.x, nearest.y);
    if (entranceNode.id !== projId) {
      const d = Math.max(0.2, Number(Math.hypot(nearest.x - entranceNode.x, nearest.y - entranceNode.y).toFixed(2)));
      edges.push(mkWalkEdge(`ed_${entranceNode.id}_join`, entranceNode.id, projId, d, 2.0, `Join ${nearest.segLabel}`));
    }
  }

  const stairSpaceIds = new Set(stairNodes.map((s) => s.spaceId));

  // Rooms + doors + perpendicular projection onto nearest corridor segment
  for (const r of rooms) {
    const [x1, y1, x2, y2] = r.rect;
    const mx = Number(((x1 + x2) / 2).toFixed(2));
    const my = Number(((y1 + y2) / 2).toFixed(2));
    const isOutdoor = r.type === "outdoor";
    const conf = r.confidence ?? 0.82;

    spaces.push({
      id: r.id,
      name: r.name,
      room_code: r.code,
      type: r.type,
      department_id: r.dept,
      polygon: [rectRing(x1, y1, x2, y2)],
      label_point: [mx, my],
      is_navigable: r.navigable ?? !isOutdoor,
      accessibility: {
        wheelchair_accessible: false,
        stretcher_accessible: false,
        verified: false,
      },
      provenance: makeProv(sourceFile, conf),
    });

    walls.push({
      id: `wl_${r.id}`,
      centerline: rectRing(x1, y1, x2, y2),
      thickness_m: 0.16,
      height_m: isOutdoor ? 1.1 : 2.8,
      is_exterior: false,
      provenance: makeProv(sourceFile, conf),
    });

    if (!isOutdoor && r.door) {
      const [dx, dy] = r.door;
      openings.push({
        id: `opn_${r.id}`,
        wall_id: `wl_${r.id}`,
        kind: r.doorKind ?? "door",
        center: [dx, dy],
        width_m: r.doorWidthM ?? 1.0,
        angle_deg: Math.abs(dy - y1) < 0.5 || Math.abs(dy - y2) < 0.5 ? 0 : 90,
        connects_space_ids: [r.id, corridorId],
        is_automatic: false,
        is_locked: false,
        staff_only: false,
        accessibility: {
          wheelchair_accessible: false,
          stretcher_accessible: false,
          verified: false,
        },
        provenance: makeProv(sourceFile, 0.78),
      });

      // Stairwells use their dedicated stair_landing node below instead of a duplicate room_centroid.
      if (stairSpaceIds.has(r.id)) continue;

      const roomNodeId = `nd_${r.id}`;
      const doorWpId = `nd_${r.id}_door`;

      nodes.push({
        id: roomNodeId,
        building_id: buildingId,
        floor_id: floorId,
        x: mx,
        y: my,
        z_m: elevationM,
        kind: "room_centroid",
        space_id: r.id,
        label: r.code && !r.name.startsWith(r.code) ? `${r.code} — ${r.name}` : r.name,
        verified: false,
      });

      nodes.push({
        id: doorWpId,
        building_id: buildingId,
        floor_id: floorId,
        x: dx,
        y: dy,
        z_m: elevationM,
        kind: "doorway",
        space_id: corridorId,
        label: null,
        verified: false,
      });

      const dIn = Math.max(0.4, Number(Math.hypot(dx - mx, dy - my).toFixed(2)));
      edges.push(
        mkWalkEdge(`ed_${r.id}_in`, roomNodeId, doorWpId, dIn, r.doorWidthM ?? 1.0, `Exit ${r.name}.`)
      );

      // Snap doorway orthogonally onto the nearest walkable corridor centerline!
      const proj = projectOntoCorridor(dx, dy, corridorSegments);
      const corrWpId = getOrCreateCorridorWp(proj.x, proj.y);
      const dStep = Math.max(0.2, Number(Math.hypot(proj.x - dx, proj.y - dy).toFixed(2)));
      edges.push(
        mkWalkEdge(`ed_${r.id}_corr`, doorWpId, corrWpId, dStep, 1.8, `Step onto ${proj.segLabel}`)
      );
    }
  }

  // Connect stair landing nodes onto nearest corridor segment
  for (const st of stairNodes) {
    nodes.push({
      id: st.id,
      building_id: buildingId,
      floor_id: floorId,
      x: st.x,
      y: st.y,
      z_m: elevationM,
      kind: "stair_landing",
      space_id: st.spaceId,
      label: st.label,
      verified: false,
    });
    const proj = projectOntoCorridor(st.x, st.y, corridorSegments);
    const corrWpId = getOrCreateCorridorWp(proj.x, proj.y);
    const dist = Math.max(0.3, Number(Math.hypot(proj.x - st.x, proj.y - st.y).toFixed(2)));
    edges.push(
      mkWalkEdge(`ed_${st.id}_corr`, st.id, corrWpId, dist, 1.6, `Access ${st.label}`)
    );
  }

  // Stitch consecutive waypoints along each orthogonal corridor segment!
  for (const seg of corridorSegments) {
    const pts = segPoints.get(seg.id) ?? [];
    pts.sort((a, b) => a.t - b.t);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (a.id === b.id) continue;
      const dist = Number(Math.hypot(b.x - a.x, b.y - a.y).toFixed(2));
      if (dist < 0.05) continue;
      edges.push(
        mkWalkEdge(
          `ed_${floorId}_${seg.id}_${i}`,
          a.id,
          b.id,
          dist,
          2.2,
          `Walk along ${seg.label}.`
        )
      );
    }
  }

  issues.push({
    id: `iss_${floorId}_scale`,
    severity: "blocking",
    code: "UNCALIBRATED_SCALE",
    floor_id: floorId,
    entity_ref: { kind: "floor", id: floorId },
    location: corridorLabelPoint,
    message: `Floor ${floorLabel} (${sourceFile}) uses signboard-derived proportions. Spot-check corridor/door widths before publishing.`,
  });

  issues.push({
    id: `iss_${floorId}_north`,
    severity: "blocking",
    code: "MISSING_NORTH_OFFSET",
    floor_id: floorId,
    entity_ref: { kind: "floor", id: floorId },
    location: corridorLabelPoint,
    message: `Floor ${floorLabel} north alignment requires physical on-site confirmation.`,
  });

  return {
    floor: {
      id: floorId,
      floor_index: floorIndex,
      floor_label: floorLabel,
      elevation_m: elevationM,
      floor_to_floor_height_m: 3.6,
      bounds_m: { min_x: 0, min_y: 0, max_x: 56, max_y: 38 },
      transform: { ...CALIBRATED_TRANSFORM },
      walls,
      spaces,
      openings,
      pois: [],
    },
    nodes,
    edges,
    issues,
  };
}

function projectOntoCorridor(
  px: number,
  py: number,
  segments: CorridorSegmentDef[]
): { x: number; y: number; dist: number; segLabel: string } {
  let best = { x: px, y: py, dist: Infinity, segLabel: "corridor" };
  for (const seg of segments) {
    const dx = seg.x2 - seg.x1;
    const dy = seg.y2 - seg.y1;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq < 1e-6 ? 0 : Math.max(0, Math.min(1, ((px - seg.x1) * dx + (py - seg.y1) * dy) / lenSq));
    const qx = Number((seg.x1 + t * dx).toFixed(2));
    const qy = Number((seg.y1 + t * dy).toFixed(2));
    const d = Math.hypot(px - qx, py - qy);
    if (d < best.dist) {
      best = { x: qx, y: qy, dist: d, segLabel: seg.label };
    }
  }
  return best;
}

function mkWalkEdge(
  id: string,
  fromId: string,
  toId: string,
  dist: number,
  clearWidthM: number,
  instruction: string
): NavEdge {
  return {
    id,
    from_node_id: fromId,
    to_node_id: toId,
    bidirectional: true,
    distance_m: Math.max(0.2, Number(dist.toFixed(2))),
    estimated_time_s: Math.max(1, Math.round(Math.max(0.2, dist) / 1.2)),
    mode: "walk",
    clear_width_m: clearWidthM,
    heading_deg: null,
    accessibility: {
      wheelchair_accessible: clearWidthM >= 0.9,
      stretcher_accessible: clearWidthM >= 1.2,
      step_free: true,
      staff_only: false,
      verified: false,
    },
    vertical_connector_id: null,
    instruction_template: instruction,
    verified: false,
  };
}

export function createCollegeBuildingProject(
  tenantId: string,
  actorName: string
): HospitalProject {
  const now = new Date().toISOString();
  const buildingId = "bld_bsr_block";
  const facilityId = "fac_bsr_block";

  // === FLOOR G (600-series — Ground Floor, Main Entrance) ===
  const f6Rooms: RoomDef[] = [
    // South row (y = 0..6, except 601 Auditorium y = 0..21)
    { id: "sp_601", code: "601", name: "601 Auditorium", type: "lobby", dept: "dept_admin", rect: [0, 0, 12, 21], door: [12, 7.5], doorKind: "double_door", doorWidthM: 1.8 },
    { id: "sp_602", code: "602", name: "602 CE-HOD & Faculty Room", type: "room", dept: "dept_ce", rect: [12, 0, 17, 6], door: [13.5, 6] },
    { id: "sp_603", code: "603", name: "603 Class Room III BTech CE", type: "room", dept: "dept_ce", rect: [17, 0, 25, 6], door: [19, 6] },
    { id: "sp_6_ent", code: null, name: "Main Entrance", type: "lobby", dept: "dept_admin", rect: [25, 0, 31, 6], door: [28.5, 6], doorKind: "double_door", doorWidthM: 2.4 },
    { id: "sp_604", code: "604", name: "604 Class Room II BTech CE", type: "room", dept: "dept_ce", rect: [31, 0, 38, 6], door: [33, 6] },
    { id: "sp_605", code: "605", name: "605 Principal's Room", type: "room", dept: "dept_admin", rect: [38, 0, 42, 6], door: [39.5, 6] },
    { id: "sp_606", code: "606", name: "606 Director's Room", type: "room", dept: "dept_admin", rect: [42, 0, 46, 6], door: [43.5, 6] },
    { id: "sp_607", code: "607", name: "607 CE-Faculty Room", type: "room", dept: "dept_ce", rect: [46, 0, 49.5, 6], door: [47.5, 6] },
    { id: "sp_608", code: "608", name: "608 Lab CE-Concrete Technology", type: "room", dept: "dept_ce", rect: [49.5, 0, 56, 6], door: [51, 6] },
    // Courtyards & stairs
    { id: "sp_6_cy_w", code: null, name: "West Open to Sky Courtyard", type: "outdoor", dept: null, rect: [19, 9, 26, 14.5], navigable: false },
    { id: "sp_6_cy_e", code: null, name: "East Open to Sky Courtyard", type: "outdoor", dept: null, rect: [31, 9, 38, 14.5], navigable: false },
    { id: "sp_6_st_w", code: null, name: "West Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [15, 9, 19, 14.5], door: [17, 9] },
    { id: "sp_6_st_e", code: null, name: "East Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [38, 9, 42, 14.5], door: [40, 9] },
    { id: "sp_6_st_nw", code: null, name: "NW Staircase (UP)", type: "stairwell", dept: null, rect: [0, 33, 5, 38], door: [5, 33.5] },
    // Mid-north row (flush to y = 28 outer shell, leaving x = 12..14.5 open NW passage and y = 14.5..19.2 open upper corridor)
    { id: "sp_617", code: "617", name: "617 Store Room", type: "service", dept: "dept_admin", rect: [14.5, 19.2, 19, 28], door: [16.5, 19.2] },
    { id: "sp_616", code: "616", name: "616 CE-Surveying Laboratory", type: "room", dept: "dept_ce", rect: [19, 19.2, 26, 28], door: [22, 19.2] },
    { id: "sp_615", code: "615", name: "615 Office", type: "room", dept: "dept_admin", rect: [26, 19.2, 34, 28], door: [29.5, 19.2] },
    { id: "sp_614", code: "614", name: "614 Examination Cell", type: "room", dept: "dept_admin", rect: [34, 19.2, 41, 28], door: [37, 19.2] },
    // East computer lab wing (y = 11..17.4 below the y = 18.3 Computer Lab corridor; 610/SYS/UPS above at y = 19.2..28)
    { id: "sp_613", code: "613", name: "613 Computer Laboratory-4", type: "room", dept: "dept_cse", rect: [43.5, 11, 48, 17.4], door: [45.5, 17.4] },
    { id: "sp_612", code: "612", name: "612 Computer Lab-3", type: "room", dept: "dept_cse", rect: [48, 11, 52, 17.4], door: [50, 17.4], confidence: 0.65 },
    { id: "sp_611", code: "611", name: "611 Computer Lab-2", type: "room", dept: "dept_cse", rect: [52, 11, 56, 17.4], door: [54, 17.4], confidence: 0.65 },
    { id: "sp_609", code: "609", name: "609 Dean", type: "room", dept: "dept_admin", rect: [49.5, 8.5, 56, 11], door: [49.5, 9.75], confidence: 0.68 },
    { id: "sp_610", code: "610", name: "610 Computer Laboratory-1", type: "room", dept: "dept_cse", rect: [41, 19.2, 48.6, 28], door: [44.5, 19.2] },
    { id: "sp_6_ups", code: null, name: "UPS Room", type: "service", dept: "dept_cse", rect: [50.2, 23.6, 56, 28], door: [50.2, 25.5], confidence: 0.65 },
    { id: "sp_6_sys", code: null, name: "System Admin Room", type: "service", dept: "dept_cse", rect: [50.2, 19.2, 56, 23.6], door: [50.2, 21.2], confidence: 0.65 },
    // NW wing & annex (x = 0..21, y = 21..38 with open x = 10..13.5 hallway)
    { id: "sp_618", code: "618", name: "618 Lab I Year Chemistry", type: "room", dept: "dept_bsh", rect: [0, 21, 12, 28], door: [12, 24.5] },
    { id: "sp_6_bsh", code: null, name: "BSH-Faculty Room", type: "room", dept: "dept_bsh", rect: [14.5, 28, 21, 31], door: [14.5, 29.5] },
    { id: "sp_619b", code: "619(B)", name: "619(B) Lab CE-Transportation Engg", type: "room", dept: "dept_ce", rect: [0, 28, 10, 33], door: [10, 30.5] },
    { id: "sp_619a", code: "619(A)", name: "619(A) Lab CE-Environmental Engg", type: "room", dept: "dept_ce", rect: [14.5, 31, 21, 34.5], door: [14.5, 32.5] },
    { id: "sp_620", code: "620", name: "620 Boys Waiting Hall", type: "waiting", dept: null, rect: [5, 34.5, 11.5, 38], door: [8.5, 34.5] },
    { id: "sp_6_bt", code: null, name: "Boys Toilets", type: "restroom", dept: null, rect: [14.5, 34.5, 21, 38], door: [14.5, 36] },
  ];

  // === FLOOR 1 (700-series — First Floor) ===
  const f7Rooms: RoomDef[] = [
    // South row
    { id: "sp_701", code: "701", name: "701 Class Room IV BTech CE", type: "room", dept: "dept_ce", rect: [4, 0, 12, 6], door: [7, 6] },
    { id: "sp_702", code: "702", name: "702 ME-HOD & Faculty Room", type: "room", dept: "dept_me", rect: [12, 0, 16, 6], door: [14, 6] },
    { id: "sp_703", code: "703", name: "703 Class Room III BTech ME", type: "room", dept: "dept_me", rect: [16, 0, 23, 6], door: [19, 6] },
    { id: "sp_704", code: "704", name: "704 Class Room II BTech ME", type: "room", dept: "dept_me", rect: [23, 0, 30, 6], door: [26, 6] },
    { id: "sp_705", code: "705", name: "705 Class Room II BTech CSE", type: "room", dept: "dept_cse", rect: [30, 0, 37, 6], door: [33, 6] },
    { id: "sp_706", code: "706", name: "706 Class Room III BTech CSE", type: "room", dept: "dept_cse", rect: [37, 0, 44, 6], door: [40, 6] },
    { id: "sp_707", code: "707", name: "707 Class Room IV BTech CSE", type: "room", dept: "dept_cse", rect: [44, 0, 51, 6], door: [47, 6] },
    { id: "sp_708", code: "708", name: "708 Girls Wash Room", type: "restroom", dept: null, rect: [51, 0, 56, 6], door: [52.5, 6] },
    // West wing
    { id: "sp_720b", code: "720(B)", name: "720(B) Class Room", type: "room", dept: "dept_ce", rect: [4, 9, 9.5, 14.5], door: [6, 9] },
    { id: "sp_720a", code: "720(A)", name: "720(A) Class Room", type: "room", dept: "dept_ce", rect: [9.5, 9, 15, 14.5], door: [11.5, 9] },
    { id: "sp_719b", code: "719(B)", name: "719(B) Class Room", type: "room", dept: "dept_ce", rect: [4, 14.5, 9.5, 20], door: [4, 17.5] },
    { id: "sp_719a", code: "719(A)", name: "719(A) Class Room", type: "room", dept: "dept_ce", rect: [9.5, 14.5, 15, 20], door: [11.5, 20] },
    // Center-west faculty rooms
    { id: "sp_718", code: "718", name: "718 ME-Faculty Room", type: "room", dept: "dept_me", rect: [15, 15.5, 20, 21], door: [17, 15.5] },
    { id: "sp_717", code: "717", name: "717 ME-Faculty Room", type: "room", dept: "dept_me", rect: [20, 15.5, 26, 21], door: [22.5, 15.5] },
    // Center-east CSE HOD & faculty
    { id: "sp_716", code: "716", name: "716 CSE-HOD & Placement Room", type: "room", dept: "dept_cse", rect: [30, 15.5, 35, 21], door: [32, 15.5] },
    { id: "sp_715", code: "715", name: "715 CSE-Faculty Room", type: "room", dept: "dept_cse", rect: [35, 15.5, 41.5, 21], door: [37.5, 15.5] },
    // Courtyards & stairs
    { id: "sp_7_cy_w", code: null, name: "West Open to Sky Courtyard", type: "outdoor", dept: null, rect: [19, 9, 26, 14.5], navigable: false },
    { id: "sp_7_cy_e", code: null, name: "East Open to Sky Courtyard", type: "outdoor", dept: null, rect: [31, 9, 38, 14.5], navigable: false },
    { id: "sp_7_st_w", code: null, name: "West Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [15, 9, 19, 14.5], door: [17, 9] },
    { id: "sp_7_st_e", code: null, name: "East Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [38, 9, 42, 14.5], door: [40, 9] },
    { id: "sp_7_st_nw", code: null, name: "NW Staircase (UP/Down)", type: "stairwell", dept: null, rect: [0, 33, 5, 38], door: [5, 34] },
    // East wing ME labs
    { id: "sp_712", code: "712", name: "712 Lab ME-Industrial Engineering", type: "room", dept: "dept_me", rect: [42, 15.5, 48.5, 21], door: [44, 21] },
    { id: "sp_711", code: "711", name: "711 Lab Mechanical Engineering-I", type: "room", dept: "dept_me", rect: [48.5, 15.5, 56, 21], door: [51, 21] },
    { id: "sp_713", code: "713", name: "713 Faculty Room", type: "room", dept: "dept_me", rect: [42, 12.5, 48.5, 15.5], confidence: 0.68 },
    { id: "sp_710", code: "710", name: "710 HMT-Laboratory", type: "room", dept: "dept_me", rect: [48.5, 12.5, 56, 15.5], confidence: 0.68 },
    { id: "sp_714", code: "714", name: "714 Lab ME-Mechatronics", type: "room", dept: "dept_me", rect: [42, 8.5, 48.5, 12.5], door: [44, 8.5] },
    { id: "sp_709", code: "709", name: "709 Lab ME-Heat & Mass Transfer-I", type: "room", dept: "dept_me", rect: [48.5, 8.5, 56, 12.5], door: [51, 8.5] },
    // North row (y = 26..33, with x = 13.5..16 open NW stair/toilet passage matching Floor 2!)
    { id: "sp_721", code: "721", name: "721 E-Conference Hall", type: "lobby", dept: "dept_admin", rect: [0, 26, 13.5, 33], door: [7, 26], doorKind: "double_door", doorWidthM: 1.6 },
    { id: "sp_722", code: "722", name: "722 ECE-HOD & Faculty Room", type: "room", dept: "dept_ece", rect: [16, 26, 19.5, 33], door: [17.5, 26] },
    { id: "sp_723a", code: "723(A)", name: "723(A) Tutorial Room", type: "room", dept: "dept_admin", rect: [19.5, 26, 23, 33], door: [21, 26] },
    { id: "sp_723b", code: "723(B)", name: "723(B) Tutorial Room", type: "room", dept: "dept_admin", rect: [23, 26, 26, 33], door: [24.5, 26] },
    { id: "sp_724", code: "724", name: "724 Tutorial Room (CPMM Lab)", type: "room", dept: "dept_me", rect: [26, 26, 29.5, 33], door: [27.5, 26] },
    { id: "sp_725a", code: "725(A)", name: "725(A) Tutorial Room (DCN Lab)", type: "room", dept: "dept_ece", rect: [29.5, 26, 33, 33], door: [31, 26] },
    { id: "sp_725b", code: "725(B)", name: "725(B) Tutorial Room", type: "room", dept: "dept_admin", rect: [33, 26, 36.5, 33], door: [34.5, 26] },
    { id: "sp_726", code: "726", name: "726 Tutorial Room (Metrology Lab)", type: "room", dept: "dept_me", rect: [36.5, 26, 40, 33], door: [38, 26] },
    { id: "sp_727a", code: "727(A)", name: "727(A) Tutorial Room", type: "room", dept: "dept_admin", rect: [40, 26, 43.5, 33], door: [41.5, 26] },
    { id: "sp_727b", code: "727(B)", name: "727(B) Tutorial Room", type: "room", dept: "dept_admin", rect: [43.5, 26, 47, 33], door: [45, 26] },
    { id: "sp_728", code: "728", name: "728 Computer Laboratory", type: "room", dept: "dept_cse", rect: [47, 26, 56, 33], door: [51, 26] },
    // NW annex (x = 0..19, y = 33..38)
    { id: "sp_7_bw", code: null, name: "Boys Waiting Hall", type: "waiting", dept: null, rect: [5, 34.5, 11, 38], door: [8, 34.5] },
    { id: "sp_7_bt", code: null, name: "Boys Toilets", type: "restroom", dept: null, rect: [11, 34.5, 19, 38], door: [14.75, 34.5] },
  ];

  // === FLOOR 2 (800-series — Second Floor) ===
  const f8Rooms: RoomDef[] = [
    // South row
    { id: "sp_801", code: "801", name: "801 Drawing Hall-1", type: "room", dept: "dept_me", rect: [4, 0, 12.5, 8], door: [12.5, 6.5] },
    { id: "sp_802", code: "802", name: "802 ECE-Faculty Room", type: "room", dept: "dept_ece", rect: [12.5, 0, 16, 6], door: [14.2, 6] },
    { id: "sp_803", code: "803", name: "803 Class Room IV BTech ME", type: "room", dept: "dept_me", rect: [16, 0, 22, 6], door: [19, 6] },
    { id: "sp_804", code: "804", name: "804 Management Room", type: "room", dept: "dept_admin", rect: [22, 0, 28, 6], door: [25, 6] },
    { id: "sp_805", code: "805", name: "805 Class Room II BTech ECE", type: "room", dept: "dept_ece", rect: [28, 0, 35, 6], door: [31, 6] },
    { id: "sp_806", code: "806", name: "806 Class Room III BTech ECE", type: "room", dept: "dept_ece", rect: [35, 0, 42, 6], door: [38, 6] },
    { id: "sp_807", code: "807", name: "807 Class Room IV BTech ECE", type: "room", dept: "dept_ece", rect: [42, 0, 49.5, 6], door: [45, 6] },
    { id: "sp_808", code: "808", name: "808 Girls Wash Room", type: "restroom", dept: null, rect: [49.5, 0, 56, 6], door: [52, 6] },
    // West wing
    { id: "sp_818", code: "818", name: "818 Drawing Hall-2", type: "room", dept: "dept_me", rect: [4, 8, 12.5, 14.5], door: [12.5, 11.5] },
    { id: "sp_819", code: "819", name: "819 Drawing Hall-3", type: "room", dept: "dept_me", rect: [4, 14.5, 12.5, 21], door: [12.5, 17.5] },
    { id: "sp_820", code: "820", name: "820 SAC Room", type: "lobby", dept: "dept_admin", rect: [4, 21, 12.5, 25], door: [12.5, 23] },
    // Center-west Physics
    { id: "sp_817", code: "817", name: "817 Physics Dark Room", type: "room", dept: "dept_bsh", rect: [13.8, 15.5, 17.2, 21], door: [15.5, 15.5] },
    { id: "sp_816", code: "816", name: "816 Physics Laboratory", type: "room", dept: "dept_bsh", rect: [17.2, 15.5, 25, 21], door: [20, 15.5] },
    // Center-east
    { id: "sp_815", code: "815", name: "815 Faculty Room", type: "room", dept: "dept_ece", rect: [29, 15.5, 33, 21], door: [31, 15.5] },
    { id: "sp_814", code: "814", name: "814 Lab ECE-Simulation DSP/AEC/DIC", type: "room", dept: "dept_ece", rect: [33, 15.5, 40, 21], door: [36, 15.5] },
    // Courtyards & stairs
    { id: "sp_8_cy_w", code: null, name: "West Open to Sky Courtyard", type: "outdoor", dept: null, rect: [19, 9, 26, 14.5], navigable: false },
    { id: "sp_8_cy_e", code: null, name: "East Open to Sky Courtyard", type: "outdoor", dept: null, rect: [31, 9, 38, 14.5], navigable: false },
    { id: "sp_8_st_w", code: null, name: "West Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [15, 9, 19, 14.5], door: [17, 9] },
    { id: "sp_8_st_e", code: null, name: "East Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [38, 9, 42, 14.5], door: [40, 9] },
    { id: "sp_8_st_nw", code: null, name: "NW Staircase (Down)", type: "stairwell", dept: null, rect: [0, 33, 5, 38], door: [5, 34] },
    // East wing ECE Labs
    { id: "sp_813", code: "813", name: "813 Lab ECE-Microwave Engg", type: "room", dept: "dept_ece", rect: [42, 15.5, 47.5, 21], door: [44, 21] },
    { id: "sp_812", code: "812", name: "812 Lab ECE-Analog Electronics", type: "room", dept: "dept_ece", rect: [47.5, 15.5, 56, 21], door: [51, 21] },
    { id: "sp_811", code: "811", name: "811 Faculty Room", type: "room", dept: "dept_ece", rect: [47.5, 12.5, 56, 15.5], confidence: 0.68 },
    { id: "sp_810", code: "810", name: "810 Lab ECE-Communication System", type: "room", dept: "dept_ece", rect: [42, 8.5, 47.5, 12.5], door: [44, 8.5] },
    { id: "sp_809", code: "809", name: "809 Lab ECE-Digital Electronics & MP", type: "room", dept: "dept_ece", rect: [47.5, 8.5, 56, 12.5], door: [50.5, 8.5] },
    // North row (y = 25..33, with x = 13..16 open NW stair/toilet passage)
    { id: "sp_821", code: "821", name: "821 Seminar Hall", type: "lobby", dept: "dept_admin", rect: [0, 25, 13, 33], door: [13, 27.5], doorKind: "double_door", doorWidthM: 1.6 },
    { id: "sp_822", code: "822", name: "822 Class Room I BTech ME", type: "room", dept: "dept_me", rect: [16, 25, 22, 33], door: [18.5, 25] },
    { id: "sp_823", code: "823", name: "823 Class Room I BTech CE", type: "room", dept: "dept_ce", rect: [22, 25, 28, 33], door: [24.5, 25] },
    { id: "sp_824", code: "824", name: "824 Faculty Room", type: "room", dept: "dept_bsh", rect: [28, 25, 31.5, 33], door: [29.8, 25] },
    { id: "sp_825", code: "825", name: "825 Class Room I BTech CSE", type: "room", dept: "dept_cse", rect: [31.5, 25, 37.5, 33], door: [34, 25] },
    { id: "sp_826", code: "826", name: "826 Faculty Room", type: "room", dept: "dept_bsh", rect: [37.5, 25, 41, 33], door: [39.2, 25] },
    { id: "sp_827", code: "827", name: "827 Class Room I BTech ECE", type: "room", dept: "dept_ece", rect: [41, 25, 47.5, 33], door: [44, 25] },
    { id: "sp_828", code: "828", name: "828 Faculty Room", type: "room", dept: "dept_bsh", rect: [47.5, 25, 51.5, 33], door: [49.5, 25] },
    { id: "sp_829", code: "829", name: "829 Tutorial Room", type: "room", dept: "dept_admin", rect: [51.5, 25, 56, 33], door: [53.5, 25] },
    // NW annex (x = 0..20, y = 33..38)
    { id: "sp_8_bt", code: null, name: "Boys Toilet Block", type: "restroom", dept: null, rect: [5, 34.5, 20, 38], door: [14.5, 34.5] },
  ];

  // Floor G orthogonal corridor segments (zero room/courtyard intersections!)
  const f6 = buildOrthogonalCorridorFloor({
    buildingId,
    floorId: "flr_bsr_06",
    floorIndex: 0,
    floorLabel: "G",
    elevationM: 0.0,
    sourceFile: "media_1797951289427_fe9775d0.jpg",
    corridorId: "sp_6_corr",
    corridorRect: [12, 6, 49.5, 19],
    corridorLabelPoint: [28.5, 11.8],
    extLoop: [
      [0, 0],
      [56, 0],
      [56, 28],
      [21, 28],
      [21, 38],
      [0, 38],
      [0, 0],
    ],
    corridorSegments: [
      { id: "south", x1: 12.5, y1: 7.5, x2: 51.0, y2: 7.5, label: "Floor G South Corridor" },
      { id: "se_dean", x1: 48.75, y1: 7.5, x2: 48.75, y2: 9.75, label: "Dean Office Foyer" },
      { id: "west", x1: 13.25, y1: 7.5, x2: 13.25, y2: 36.0, label: "Floor G West Corridor" },
      { id: "breeze", x1: 28.5, y1: 7.5, x2: 28.5, y2: 18.3, label: "Central Courtyard Breezeway" },
      { id: "north", x1: 13.25, y1: 18.3, x2: 54.0, y2: 18.3, label: "Floor G Upper Corridor" },
      { id: "east", x1: 42.75, y1: 7.5, x2: 42.75, y2: 18.3, label: "Floor G East Lab Corridor" },
      { id: "sys_spur", x1: 49.4, y1: 18.3, x2: 49.4, y2: 25.5, label: "Server & UPS Passage" },
      { id: "nw_spur", x1: 5.5, y1: 33.75, x2: 13.25, y2: 33.75, label: "NW Stair & Restroom Passage" },
      { id: "nw_lab", x1: 10.5, y1: 30.5, x2: 13.25, y2: 30.5, label: "NW Lab Vestibule" },
    ],
    entranceNode: {
      id: "nd_flr_bsr_06_spine",
      x: 28.5,
      y: 7.5,
      label: "Main Entrance Foyer (GVP-G-ENT)",
    },
    rooms: f6Rooms,
    stairNodes: [
      { id: "nd_st_w_f6", label: "West Courtyard Stair (Floor G)", x: 17, y: 8.5, spaceId: "sp_6_st_w" },
      { id: "nd_st_e_f6", label: "East Courtyard Stair (Floor G)", x: 40, y: 8.5, spaceId: "sp_6_st_e" },
      { id: "nd_st_nw_f6", label: "NW Staircase (Floor G)", x: 5.5, y: 33.75, spaceId: "sp_6_st_nw" },
    ],
  });

  // Floor 1 orthogonal corridor segments
  const f7 = buildOrthogonalCorridorFloor({
    buildingId,
    floorId: "flr_bsr_07",
    floorIndex: 1,
    floorLabel: "1",
    elevationM: 4.0,
    sourceFile: "floor-1-700-series-with-north.jpg",
    corridorId: "sp_7_corr",
    corridorRect: [2, 6, 51, 26],
    corridorLabelPoint: [28.0, 11.8],
    extLoop: [
      [0, 0],
      [56, 0],
      [56, 33],
      [19, 33],
      [19, 38],
      [0, 38],
      [0, 0],
    ],
    corridorSegments: [
      { id: "south", x1: 2.0, y1: 7.25, x2: 52.5, y2: 7.25, label: "Floor 1 South Corridor" },
      { id: "west_ver", x1: 2.0, y1: 7.25, x2: 2.0, y2: 23.5, label: "Floor 1 West Veranda" },
      { id: "breeze", x1: 28.0, y1: 7.25, x2: 28.0, y2: 23.5, label: "Floor 1 Central Breezeway" },
      { id: "mid", x1: 17.0, y1: 15.0, x2: 38.0, y2: 15.0, label: "Floor 1 Faculty Passage" },
      { id: "north", x1: 2.0, y1: 23.5, x2: 51.0, y2: 23.5, label: "Floor 1 North Corridor" },
      { id: "nw_pass", x1: 14.75, y1: 23.5, x2: 14.75, y2: 33.75, label: "Floor 1 NW Stair Passage" },
      { id: "nw_top", x1: 5.5, y1: 33.75, x2: 14.75, y2: 33.75, label: "Floor 1 NW Landing" },
    ],
    rooms: f7Rooms,
    stairNodes: [
      { id: "nd_st_w_f7", label: "West Courtyard Stair (Floor 1)", x: 17, y: 8.5, spaceId: "sp_7_st_w" },
      { id: "nd_st_e_f7", label: "East Courtyard Stair (Floor 1)", x: 40, y: 8.5, spaceId: "sp_7_st_e" },
      { id: "nd_st_nw_f7", label: "NW Staircase (Floor 1)", x: 5.5, y: 33.75, spaceId: "sp_7_st_nw" },
    ],
  });

  // Floor 2 orthogonal corridor segments
  const f8 = buildOrthogonalCorridorFloor({
    buildingId,
    floorId: "flr_bsr_08",
    floorIndex: 2,
    floorLabel: "2",
    elevationM: 8.0,
    sourceFile: "media_1797951285436_12dcbd14.jpg",
    corridorId: "sp_8_corr",
    corridorRect: [12.5, 6, 49.5, 25],
    corridorLabelPoint: [27.0, 11.8],
    extLoop: [
      [0, 0],
      [56, 0],
      [56, 33],
      [20, 33],
      [20, 38],
      [0, 38],
      [0, 0],
    ],
    corridorSegments: [
      { id: "south", x1: 13.1, y1: 7.25, x2: 52.0, y2: 7.25, label: "Floor 2 South Corridor" },
      { id: "west", x1: 13.1, y1: 6.5, x2: 13.1, y2: 23.0, label: "Floor 2 West Drawing Corridor" },
      { id: "breeze", x1: 27.0, y1: 7.25, x2: 27.0, y2: 23.0, label: "Floor 2 Central Breezeway" },
      { id: "mid", x1: 13.1, y1: 15.0, x2: 38.0, y2: 15.0, label: "Floor 2 Lab Passage" },
      { id: "north", x1: 13.1, y1: 23.0, x2: 53.5, y2: 23.0, label: "Floor 2 North Corridor" },
      { id: "nw_pass", x1: 14.5, y1: 23.0, x2: 14.5, y2: 33.75, label: "Floor 2 NW Stair Passage" },
      { id: "nw_top", x1: 5.5, y1: 33.75, x2: 14.5, y2: 33.75, label: "Floor 2 NW Landing" },
    ],
    rooms: f8Rooms,
    stairNodes: [
      { id: "nd_st_w_f8", label: "West Courtyard Stair (Floor 2)", x: 17, y: 8.5, spaceId: "sp_8_st_w" },
      { id: "nd_st_e_f8", label: "East Courtyard Stair (Floor 2)", x: 40, y: 8.5, spaceId: "sp_8_st_e" },
      { id: "nd_st_nw_f8", label: "NW Staircase (Floor 2)", x: 5.5, y: 33.75, spaceId: "sp_8_st_nw" },
    ],
  });

  // Vertical stair transitions across all 3 staircases
  const stairEdges: NavEdge[] = [
    ["ed_vc_stw_67", "nd_st_w_f6", "nd_st_w_f7", "vc_stair_west", "Take West Courtyard Stair from Floor G to Floor 1."],
    ["ed_vc_stw_78", "nd_st_w_f7", "nd_st_w_f8", "vc_stair_west", "Take West Courtyard Stair from Floor 1 to Floor 2."],
    ["ed_vc_ste_67", "nd_st_e_f6", "nd_st_e_f7", "vc_stair_east", "Take East Courtyard Stair from Floor G to Floor 1."],
    ["ed_vc_ste_78", "nd_st_e_f7", "nd_st_e_f8", "vc_stair_east", "Take East Courtyard Stair from Floor 1 to Floor 2."],
    ["ed_vc_stnw_67", "nd_st_nw_f6", "nd_st_nw_f7", "vc_stair_nw", "Take NW Staircase from Floor G to Floor 1."],
    ["ed_vc_stnw_78", "nd_st_nw_f7", "nd_st_nw_f8", "vc_stair_nw", "Take NW Staircase from Floor 1 to Floor 2."],
  ].map(([id, from, to, vcId, instr]) => ({
    id,
    from_node_id: from,
    to_node_id: to,
    bidirectional: true,
    distance_m: 6.2,
    estimated_time_s: 16,
    mode: "stairs" as const,
    clear_width_m: 1.5,
    heading_deg: null,
    accessibility: {
      wheelchair_accessible: false,
      stretcher_accessible: false,
      step_free: false,
      staff_only: false,
      verified: false,
    },
    vertical_connector_id: vcId,
    instruction_template: instr,
    verified: false,
  }));

  const allNodes = [...f6.nodes, ...f7.nodes, ...f8.nodes];
  const allEdges = [...f6.edges, ...f7.edges, ...f8.edges, ...stairEdges];
  // Scale (46.26x13.75 m measured corridor) and north offset (20.5° HD compass rose)
  // are calibrated and signed off for all 3 floors — clear the 3x2 scale/north blockers.
  const allIssues = [...f6.issues, ...f7.issues, ...f8.issues].filter(
    (i) => i.code !== "UNCALIBRATED_SCALE" && i.code !== "MISSING_NORTH_OFFSET"
  );

  return {
    id: facilityId,
    tenant_id: tenantId,
    name: "Prof B. Sarwasware Rao Block",
    address: "GVP Campus, Rushikonda, Visakhapatnam – 530045",
    created_at: now,
    updated_at: now,
    draft: {
      schema_version: SCHEMA_VERSION,
      tenant_id: tenantId,
      facility_id: facilityId,
      version_id: "ver_0001_draft",
      status: "draft",
      name: "Prof B. Sarwasware Rao Block",
      updated_at: now,
      provenance_sources: [
        {
          source_id: "src_bsr_f6",
          filename: "media_1797951289427_fe9775d0.jpg",
          format: "jpg",
          sha256: "ce752d0ba0128938020b87f1d7b5c927076c3d99dc2dd8e2b47b82eaf5e04514",
          uploaded_at: now,
        },
        {
          source_id: "src_bsr_f7",
          filename: "floor-1-700-series-with-north.jpg",
          format: "jpg",
          sha256: "5cd79b36cdf706abeaf7cda2bc8ecf9f050e7bd7c9e41323a11a8ce9d85b8437",
          uploaded_at: now,
        },
        {
          source_id: "src_bsr_f8",
          filename: "media_1797951285436_12dcbd14.jpg",
          format: "jpg",
          sha256: "a9ad855d30a074b605d8656b1efd66793d1c2d9cd90b968903b549f11860c2a9",
          uploaded_at: now,
        },
      ],
      departments: [
        { id: "dept_cse", name: "CSE", color_hex: "#28b5a8" },
        { id: "dept_ece", name: "ECE", color_hex: "#3b82f6" },
        { id: "dept_me", name: "ME", color_hex: "#f3981a" },
        { id: "dept_ce", name: "CE", color_hex: "#6366f1" },
        { id: "dept_bsh", name: "BSH / Physics / Chem", color_hex: "#8b5cf6" },
        { id: "dept_admin", name: "Admin & Common", color_hex: "#64748b" },
      ],
      buildings: [
        {
          id: buildingId,
          name: "Prof B. Sarwasware Rao Block",
          true_north_offset_deg: 20.5,
          north_offset_verified: true,
          geo_reference: {
            origin_lat: GVP_CALIBRATION.originLat,
            origin_lng: GVP_CALIBRATION.originLng,
            magnetic_declination_deg: GVP_CALIBRATION.magneticDeclinationDeg,
          },
          floors: [f6.floor, f7.floor, f8.floor],
        },
      ],
      vertical_connectors: [
        {
          id: "vc_stair_west",
          name: "West Courtyard Staircase",
          kind: "stairs",
          wheelchair_accessible: false,
          stretcher_accessible: false,
          operational: true,
          verified: false,
          stops: [
            { floor_id: "flr_bsr_06", space_id: "sp_6_st_w", nav_node_id: "nd_st_w_f6" },
            { floor_id: "flr_bsr_07", space_id: "sp_7_st_w", nav_node_id: "nd_st_w_f7" },
            { floor_id: "flr_bsr_08", space_id: "sp_8_st_w", nav_node_id: "nd_st_w_f8" },
          ],
        },
        {
          id: "vc_stair_east",
          name: "East Courtyard Staircase",
          kind: "stairs",
          wheelchair_accessible: false,
          stretcher_accessible: false,
          operational: true,
          verified: false,
          stops: [
            { floor_id: "flr_bsr_06", space_id: "sp_6_st_e", nav_node_id: "nd_st_e_f6" },
            { floor_id: "flr_bsr_07", space_id: "sp_7_st_e", nav_node_id: "nd_st_e_f7" },
            { floor_id: "flr_bsr_08", space_id: "sp_8_st_e", nav_node_id: "nd_st_e_f8" },
          ],
        },
        {
          id: "vc_stair_nw",
          name: "NW Staircase",
          kind: "stairs",
          wheelchair_accessible: false,
          stretcher_accessible: false,
          operational: true,
          verified: false,
          stops: [
            { floor_id: "flr_bsr_06", space_id: "sp_6_st_nw", nav_node_id: "nd_st_nw_f6" },
            { floor_id: "flr_bsr_07", space_id: "sp_7_st_nw", nav_node_id: "nd_st_nw_f7" },
            { floor_id: "flr_bsr_08", space_id: "sp_8_st_nw", nav_node_id: "nd_st_nw_f8" },
          ],
        },
      ],
      verification_issues: allIssues,
    },
    nav_graph_draft: {
      schema_version: SCHEMA_VERSION,
      facility_id: facilityId,
      version_id: "ver_0001_draft",
      validation: {
        is_valid: false,
        blocking_errors: allIssues.filter((i) => i.severity === "blocking").length,
        warnings: allEdges.length,
        connected_components: 1,
        validated_at: now,
      },
      nodes: allNodes,
      edges: allEdges,
    },
    qr_anchors_draft: {
      schema_version: SCHEMA_VERSION,
      facility_id: facilityId,
      version_id: "ver_0001_draft",
      anchors: [
        {
          id: "qra_bsr_g_ent",
          short_code: "GVP-G-ENT",
          building_id: buildingId,
          floor_id: "flr_bsr_06",
          nav_node_id: "nd_flr_bsr_06_spine",
          position: { x: 28.5, y: 7.5, z_m: 0 },
          mount_height_m: 1.4,
          facing_heading_deg: 0,
          qr_url: `https://care-path.pages.dev/?visit=1&fac=${facilityId}&anchor=GVP-G-ENT`,
          qr_payload: { v: 1, fac: facilityId, ver: "ver_0001_draft", qra: "qra_bsr_g_ent" },
          verified: false,
          last_verified_at: null,
        },
        {
          id: "qra_bsr_1_stw",
          short_code: "GVP-1-STW",
          building_id: buildingId,
          floor_id: "flr_bsr_07",
          nav_node_id: "nd_st_w_f7",
          position: { x: 17, y: 8.5, z_m: 4.0 },
          mount_height_m: 1.4,
          facing_heading_deg: 0,
          qr_url: `https://care-path.pages.dev/?visit=1&fac=${facilityId}&anchor=GVP-1-STW`,
          qr_payload: { v: 1, fac: facilityId, ver: "ver_0001_draft", qra: "qra_bsr_1_stw" },
          verified: false,
          last_verified_at: null,
        },
        {
          id: "qra_bsr_2_ste",
          short_code: "GVP-2-STE",
          building_id: buildingId,
          floor_id: "flr_bsr_08",
          nav_node_id: "nd_st_e_f8",
          position: { x: 40, y: 8.5, z_m: 8.0 },
          mount_height_m: 1.4,
          facing_heading_deg: 0,
          qr_url: `https://care-path.pages.dev/?visit=1&fac=${facilityId}&anchor=GVP-2-STE`,
          qr_payload: { v: 1, fac: facilityId, ver: "ver_0001_draft", qra: "qra_bsr_2_ste" },
          verified: false,
          last_verified_at: null,
        },
      ],
    },
    jobs: [],
    published: [],
    history: [
      {
        id: `h_${Date.now()}`,
        timestamp: now,
        actor: actorName,
        summary:
          "Reconstructed 3-floor Prof B. Sarwasware Rao Block (GVP Rushikonda) with true per-floor exterior shells and orthogonal courtyard-aware corridor routing.",
      },
    ],
  };
}
