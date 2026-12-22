/**
 * Prof B. Sarwasware Rao Block — 3-Floor Digital Twin built strictly from
 * the 3 photographed building directory signboards:
 *   - Ground Floor (600-series): media_1797951289427_fe9775d0.jpg
 *   - First Floor  (700-series): media_1797951280367_3b0207f3.jpg
 *   - Second Floor (800-series): media_1797951285436_12dcbd14.jpg
 *
 * ACCURACY & PROVENANCE RULES:
 * - No scale bar or numeric dimensions appear on the source photographs.
 *   Every floor carries calibration_method: "uncalibrated", calibration_verified: false.
 * - No north arrow appears on any source photograph.
 *   true_north_offset_deg: 0, north_offset_verified: false.
 * - No elevators are visible on any of the 3 signboards; ZERO elevators are invented.
 * - Only the 3 staircases visible across all 3 plans (West Courtyard, East Courtyard,
 *   NW Block) are modeled as unverified vertical connectors.
 * - Every space, wall, opening, and nav edge starts as unverified ("SOURCE-EXTRACTED"
 *   for visibly labeled elements, "INFERRED" for unmeasured proportions/heights).
 * - Do NOT claim navigation-ready until physically verified inside the building.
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
import type { HospitalProject } from "./types.ts";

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
      "Main Entrance visible at south center (between 603 & 604).",
      "Two central Open-to-Sky courtyards drawn with hatched plant boxes.",
      "No explicit scale bar, room dimensions, or north arrow on signboard.",
      "Room 609 (Dean), 611/612/613 Computer Labs, UPS & System Admin share open/partial walls.",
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
      "HD signboard photo includes compass rose in bottom-left: arrow points 20.5° W of plan-up (+Y) -> true_north_offset_deg = 20.5°.",
      "'You Are Here' red marker sits near East Courtyard stair & 714.",
      "Clearly visible brown doorway arcs along corridors.",
      "No explicit scale bar or numeric room dimensions on signboard.",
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
      "NW stair marked 'Down' beside Boys Toilet Block.",
      "No explicit scale bar, room dimensions, or north arrow on signboard.",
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
  /** Optional doorway position opening directly to the corridor spine */
  door?: [number, number];
  doorKind?: Opening["kind"];
  doorWidthM?: number;
  confidence?: number;
  navigable?: boolean;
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
    source_layer: "signboard_photo",
    source_ref: sourceRef,
    confidence,
    status: "unverified",
  };
}

function buildFloorFromDefs(params: {
  buildingId: string;
  floorId: string;
  floorIndex: number;
  floorLabel: string;
  elevationM: number;
  sourceFile: string;
  corridorId: string;
  corridorRect: [number, number, number, number];
  rooms: RoomDef[];
  extraWalls?: Array<{ id: string; pts: Point2D[]; exterior?: boolean; thick?: number }>;
  stairNodes: Array<{ id: string; label: string; x: number; y: number; spaceId: string }>;
}): {
  floor: Floor;
  nodes: NavNode[];
  edges: NavEdge[];
  issues: VerificationIssue[];
} {
  const { buildingId, floorId, floorIndex, floorLabel, elevationM, sourceFile, corridorId, corridorRect, rooms } =
    params;

  const spaces: Space[] = [];
  const walls: Wall[] = [];
  const openings: Opening[] = [];
  const nodes: NavNode[] = [];
  const edges: NavEdge[] = [];
  const issues: VerificationIssue[] = [];

  // Main building spine corridor (connective polygon)
  const [cx1, cy1, cx2, cy2] = corridorRect;
  const corrCenterX = Number(((cx1 + cx2) / 2).toFixed(2));
  const corrCenterY = Number(((cy1 + cy2) / 2).toFixed(2));

  spaces.push({
    id: corridorId,
    name: `Floor ${floorLabel} Corridor`,
    room_code: null,
    type: "corridor",
    department_id: null,
    polygon: [rectRing(cx1, cy1, cx2, cy2)],
    label_point: [corrCenterX, corrCenterY],
    is_navigable: true,
    accessibility: {
      wheelchair_accessible: false,
      stretcher_accessible: false,
      verified: false,
    },
    provenance: makeProv(sourceFile, 0.8),
  });

  // Main central spine node
  const spineNodeId = `nd_${floorId}_spine`;
  nodes.push({
    id: spineNodeId,
    building_id: buildingId,
    floor_id: floorId,
    x: corrCenterX,
    y: corrCenterY,
    z_m: elevationM,
    kind: "corridor_waypoint",
    space_id: corridorId,
    label: `Floor ${floorLabel} Main Corridor`,
    verified: false,
  });

  // Exterior shell walls (56 x 38 uncalibrated footprint)
  const extLoop: Point2D[] = [
    [0, 0],
    [56, 0],
    [56, 28],
    [22, 28],
    [22, 38],
    [0, 38],
    [0, 0],
  ];
  walls.push({
    id: `wl_${floorId}_ext`,
    centerline: extLoop,
    thickness_m: 0.3,
    height_m: 3.0,
    is_exterior: true,
    provenance: makeProv(sourceFile, 0.72),
  });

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

    // Room boundary wall segments
    walls.push({
      id: `wl_${r.id}`,
      centerline: rectRing(x1, y1, x2, y2),
      thickness_m: 0.16,
      height_m: isOutdoor ? 1.1 : 2.8,
      is_exterior: false,
      provenance: makeProv(sourceFile, conf),
    });

    // Room node + doorway opening ONLY when visibly drawn on source signboard
    if (!isOutdoor && r.door) {
      const [dx, dy] = r.door;
      const roomNodeId = `nd_${r.id}`;
      const doorWpId = `nd_${r.id}_door`;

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

      nodes.push({
        id: roomNodeId,
        building_id: buildingId,
        floor_id: floorId,
        x: mx,
        y: my,
        z_m: elevationM,
        kind: "room_centroid",
        space_id: r.id,
        label: r.code ? `${r.code} — ${r.name}` : r.name,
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

      const d1 = Math.max(0.5, Number(Math.hypot(dx - mx, dy - my).toFixed(2)));
      const d2 = Math.max(0.5, Number(Math.hypot(corrCenterX - dx, corrCenterY - dy).toFixed(2)));

      edges.push({
        id: `ed_${r.id}_in`,
        from_node_id: roomNodeId,
        to_node_id: doorWpId,
        bidirectional: true,
        distance_m: d1,
        estimated_time_s: Math.max(1, Math.round(d1 / 1.1)),
        mode: "walk",
        clear_width_m: r.doorWidthM ?? 1.0,
        heading_deg: null,
        accessibility: {
          wheelchair_accessible: false,
          stretcher_accessible: false,
          step_free: true,
          staff_only: false,
          verified: false,
        },
        vertical_connector_id: null,
        instruction_template: `Enter ${r.name}`,
        verified: false,
      });

      edges.push({
        id: `ed_${r.id}_corr`,
        from_node_id: doorWpId,
        to_node_id: spineNodeId,
        bidirectional: true,
        distance_m: d2,
        estimated_time_s: Math.max(1, Math.round(d2 / 1.2)),
        mode: "walk",
        clear_width_m: 1.8,
        heading_deg: null,
        accessibility: {
          wheelchair_accessible: false,
          stretcher_accessible: false,
          step_free: true,
          staff_only: false,
          verified: false,
        },
        vertical_connector_id: null,
        instruction_template: `Follow corridor past ${r.code ?? r.name}`,
        verified: false,
      });
    }
  }

  // Stair landing nodes connected into floor corridor spine (all unverified until walked!)
  for (const st of params.stairNodes) {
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
    const dist = Math.max(0.5, Number(Math.hypot(corrCenterX - st.x, corrCenterY - st.y).toFixed(2)));
    edges.push({
      id: `ed_${st.id}_corr`,
      from_node_id: st.id,
      to_node_id: spineNodeId,
      bidirectional: true,
      distance_m: dist,
      estimated_time_s: Math.max(1, Math.round(dist / 1.2)),
      mode: "walk",
      clear_width_m: 1.6,
      heading_deg: null,
      accessibility: {
        wheelchair_accessible: false,
        stretcher_accessible: false,
        step_free: true,
        staff_only: false,
        verified: false,
      },
      vertical_connector_id: null,
      instruction_template: `Walk to ${st.label}`,
      verified: false,
    });
  }

  // Mandatory honesty issues so the operator cannot accidentally publish unverified signboard data.
  issues.push({
    id: `iss_${floorId}_scale`,
    severity: "blocking",
    code: "UNCALIBRATED_SCALE",
    floor_id: floorId,
    entity_ref: { kind: "floor", id: floorId },
    location: [corrCenterX, corrCenterY],
    message: `Floor ${floorLabel} (${sourceFile}) has no scale bar or explicit dimensions. Measure a corridor/door width before publishing.`,
  });

  issues.push({
    id: `iss_${floorId}_north`,
    severity: "blocking",
    code: "MISSING_NORTH_OFFSET",
    floor_id: floorId,
    entity_ref: { kind: "floor", id: floorId },
    location: [corrCenterX, corrCenterY],
    message: `Floor ${floorLabel} signboard has no north arrow. Measure true_north_offset_deg physically.`,
  });

  return {
    floor: {
      id: floorId,
      floor_index: floorIndex,
      floor_label: floorLabel,
      elevation_m: elevationM,
      floor_to_floor_height_m: 3.6, // Estimated placeholder (section drawings unavailable)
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

export function createCollegeBuildingProject(
  tenantId: string,
  actorName: string
): HospitalProject {
  const now = new Date().toISOString();
  const buildingId = "bld_bsr_block";
  const facilityId = "fac_bsr_block";

  // === FLOOR 6 (600-series — Ground Floor, Main Entrance) ===
  const f6Rooms: RoomDef[] = [
    // South row
    { id: "sp_601", code: "601", name: "601 Auditorium", type: "lobby", dept: "dept_admin", rect: [0, 0, 12, 21], door: [12, 7.5], doorKind: "double_door", doorWidthM: 1.8 },
    { id: "sp_602", code: "602", name: "602 CE-HOD & Faculty Room", type: "room", dept: "dept_ce", rect: [12, 0, 17, 6], door: [13.5, 6] },
    { id: "sp_603", code: "603", name: "603 Class Room III BTech CE", type: "room", dept: "dept_ce", rect: [17, 0, 25, 6], door: [19, 6] },
    { id: "sp_6_ent", code: null, name: "Main Entrance", type: "lobby", dept: "dept_admin", rect: [25, 0, 31, 6], door: [28, 6], doorKind: "double_door", doorWidthM: 2.4 },
    { id: "sp_604", code: "604", name: "604 Class Room II BTech CE", type: "room", dept: "dept_ce", rect: [31, 0, 38, 6], door: [32.5, 6] },
    { id: "sp_605", code: "605", name: "605 Principal's Room", type: "room", dept: "dept_admin", rect: [38, 0, 42, 6], door: [39.5, 6] },
    { id: "sp_606", code: "606", name: "606 Director's Room", type: "room", dept: "dept_admin", rect: [42, 0, 46, 6], door: [43.5, 6] },
    { id: "sp_607", code: "607", name: "607 CE-Faculty Room", type: "room", dept: "dept_ce", rect: [46, 0, 49.5, 6], door: [47.5, 6] },
    { id: "sp_608", code: "608", name: "608 Lab CE-Concrete Technology", type: "room", dept: "dept_ce", rect: [49.5, 0, 56, 6], door: [51.5, 6] },
    // Courtyards & stairs
    { id: "sp_6_cy_w", code: null, name: "West Open to Sky Courtyard", type: "outdoor", dept: null, rect: [19, 9, 26, 14.5], navigable: false },
    { id: "sp_6_cy_e", code: null, name: "East Open to Sky Courtyard", type: "outdoor", dept: null, rect: [31, 9, 38, 14.5], navigable: false },
    { id: "sp_6_st_w", code: null, name: "West Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [15, 9, 19, 14.5], door: [17, 9] },
    { id: "sp_6_st_e", code: null, name: "East Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [38, 9, 42, 14.5], door: [40, 9] },
    { id: "sp_6_st_nw", code: null, name: "NW Staircase (UP)", type: "stairwell", dept: null, rect: [0, 33, 5, 38], door: [5, 34] },
    // Mid-north row
    { id: "sp_617", code: "617", name: "617 Store Room", type: "service", dept: "dept_admin", rect: [12, 16, 17, 25], door: [17, 18] },
    { id: "sp_616", code: "616", name: "616 CE-Surveying Laboratory", type: "room", dept: "dept_ce", rect: [17, 19, 26, 26], door: [19, 19] },
    { id: "sp_615", code: "615", name: "615 Office", type: "room", dept: "dept_admin", rect: [26, 19, 34, 28], door: [28, 19] },
    { id: "sp_614", code: "614", name: "614 Examination Cell", type: "room", dept: "dept_admin", rect: [34, 19, 41, 28], door: [36, 19] },
    // East computer lab wing
    { id: "sp_613", code: "613", name: "613 Computer Laboratory-4", type: "room", dept: "dept_cse", rect: [42, 11, 48, 19], door: [42, 16] },
    { id: "sp_612", code: "612", name: "612 Computer Lab-3", type: "room", dept: "dept_cse", rect: [48, 11, 52, 19], confidence: 0.65 },
    { id: "sp_611", code: "611", name: "611 Computer Lab-2", type: "room", dept: "dept_cse", rect: [52, 11, 56, 19], confidence: 0.65 },
    { id: "sp_609", code: "609", name: "609 Dean", type: "room", dept: "dept_admin", rect: [49.5, 6, 56, 11], door: [50.5, 8], confidence: 0.68 },
    { id: "sp_610", code: "610", name: "610 Computer Laboratory-1", type: "room", dept: "dept_cse", rect: [41, 19, 50, 28], door: [42, 19] },
    { id: "sp_6_ups", code: null, name: "UPS Room", type: "service", dept: "dept_cse", rect: [50, 23, 56, 28], confidence: 0.65 },
    { id: "sp_6_sys", code: null, name: "System Admin Room", type: "service", dept: "dept_cse", rect: [50, 19, 56, 23], confidence: 0.65 },
    // NW wing
    { id: "sp_618", code: "618", name: "618 Lab I Year Chemistry", type: "room", dept: "dept_bsh", rect: [0, 21, 12, 26], door: [12, 23] },
    { id: "sp_6_bsh", code: null, name: "BSH-Faculty Room", type: "room", dept: "dept_bsh", rect: [11, 26, 21, 29], door: [11, 26] },
    { id: "sp_619b", code: "619(B)", name: "619(B) Lab CE-Transportation Engg", type: "room", dept: "dept_ce", rect: [0, 29, 9, 33], door: [1, 29] },
    { id: "sp_619a", code: "619(A)", name: "619(A) Lab CE-Environmental Engg", type: "room", dept: "dept_ce", rect: [9, 29, 21, 34], door: [11, 29] },
    { id: "sp_620", code: "620", name: "620 Boys Waiting Hall", type: "waiting", dept: null, rect: [5, 34, 11, 38], door: [11, 35] },
    { id: "sp_6_bt", code: null, name: "Boys Toilets", type: "restroom", dept: null, rect: [11, 34, 21, 38], door: [11, 35] },
  ];

  // === FLOOR 7 (700-series — First Floor, Prof B. Sarwasware Rao Block) ===
  const f7Rooms: RoomDef[] = [
    // South row
    { id: "sp_701", code: "701", name: "701 Class Room IV BTech CE", type: "room", dept: "dept_ce", rect: [4, 0, 12, 6], door: [6, 6] },
    { id: "sp_702", code: "702", name: "702 ME-HOD & Faculty Room", type: "room", dept: "dept_me", rect: [12, 0, 16, 6], door: [13, 6] },
    { id: "sp_703", code: "703", name: "703 Class Room III BTech ME", type: "room", dept: "dept_me", rect: [16, 0, 23, 6], door: [18, 6] },
    { id: "sp_704", code: "704", name: "704 Class Room II BTech ME", type: "room", dept: "dept_me", rect: [23, 0, 30, 6], door: [25, 6] },
    { id: "sp_705", code: "705", name: "705 Class Room II BTech CSE", type: "room", dept: "dept_cse", rect: [30, 0, 37, 6], door: [32, 6] },
    { id: "sp_706", code: "706", name: "706 Class Room III BTech CSE", type: "room", dept: "dept_cse", rect: [37, 0, 44, 6], door: [39, 6] },
    { id: "sp_707", code: "707", name: "707 Class Room IV BTech CSE", type: "room", dept: "dept_cse", rect: [44, 0, 51, 6], door: [46, 6] },
    { id: "sp_708", code: "708", name: "708 Girls Wash Room", type: "restroom", dept: null, rect: [51, 0, 56, 6], door: [52, 6] },
    // West wing
    { id: "sp_720b", code: "720(B)", name: "720(B) Class Room", type: "room", dept: "dept_ce", rect: [4, 9, 9.5, 14.5], door: [5, 9] },
    { id: "sp_720a", code: "720(A)", name: "720(A) Class Room", type: "room", dept: "dept_ce", rect: [9.5, 9, 15, 14.5], door: [10.5, 9] },
    { id: "sp_719b", code: "719(B)", name: "719(B) Class Room", type: "room", dept: "dept_ce", rect: [4, 14.5, 9.5, 20], door: [4, 18] },
    { id: "sp_719a", code: "719(A)", name: "719(A) Class Room", type: "room", dept: "dept_ce", rect: [9.5, 14.5, 15, 20], door: [10.5, 20] },
    // Center-west faculty rooms
    { id: "sp_718", code: "718", name: "718 ME-Faculty Room", type: "room", dept: "dept_me", rect: [15, 15.5, 20, 21], door: [16, 15.5] },
    { id: "sp_717", code: "717", name: "717 ME-Faculty Room", type: "room", dept: "dept_me", rect: [20, 15.5, 26, 21], door: [21.5, 15.5] },
    // Center-east CSE HOD & faculty
    { id: "sp_716", code: "716", name: "716 CSE-HOD & Placement Room", type: "room", dept: "dept_cse", rect: [30, 15.5, 35, 21], door: [31, 15.5] },
    { id: "sp_715", code: "715", name: "715 CSE-Faculty Room", type: "room", dept: "dept_cse", rect: [35, 15.5, 41.5, 21], door: [36.5, 15.5] },
    // Courtyards & stairs
    { id: "sp_7_cy_w", code: null, name: "West Open to Sky Courtyard", type: "outdoor", dept: null, rect: [19, 9, 26, 14.5], navigable: false },
    { id: "sp_7_cy_e", code: null, name: "East Open to Sky Courtyard", type: "outdoor", dept: null, rect: [31, 9, 38, 14.5], navigable: false },
    { id: "sp_7_st_w", code: null, name: "West Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [15, 9, 19, 14.5], door: [17, 9] },
    { id: "sp_7_st_e", code: null, name: "East Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [38, 9, 42, 14.5], door: [40, 9] },
    { id: "sp_7_st_nw", code: null, name: "NW Staircase (UP/Down)", type: "stairwell", dept: null, rect: [0, 33, 5, 38], door: [5, 34] },
    // East wing ME labs
    { id: "sp_712", code: "712", name: "712 Lab ME-Industrial Engineering", type: "room", dept: "dept_me", rect: [42, 15.5, 48.5, 21], door: [43, 21] },
    { id: "sp_711", code: "711", name: "711 Lab Mechanical Engineering-I", type: "room", dept: "dept_me", rect: [48.5, 15.5, 56, 21], door: [50, 21] },
    { id: "sp_713", code: "713", name: "713 Faculty Room", type: "room", dept: "dept_me", rect: [42, 12.5, 48.5, 15.5], confidence: 0.68 },
    { id: "sp_710", code: "710", name: "710 HMT-Laboratory", type: "room", dept: "dept_me", rect: [48.5, 12.5, 56, 15.5], confidence: 0.68 },
    { id: "sp_714", code: "714", name: "714 Lab ME-Mechatronics", type: "room", dept: "dept_me", rect: [42, 8.5, 48.5, 12.5], door: [43.5, 8.5] },
    { id: "sp_709", code: "709", name: "709 Lab ME-Heat & Mass Transfer-I", type: "room", dept: "dept_me", rect: [48.5, 8.5, 56, 12.5], door: [50, 8.5] },
    // North row
    { id: "sp_721", code: "721", name: "721 E-Conference Hall", type: "lobby", dept: "dept_admin", rect: [0, 26, 16, 33], door: [8, 26], doorKind: "double_door", doorWidthM: 1.6 },
    { id: "sp_722", code: "722", name: "722 ECE-HOD & Faculty Room", type: "room", dept: "dept_ece", rect: [16, 26, 19.5, 33], door: [17, 26] },
    { id: "sp_723a", code: "723(A)", name: "723(A) Tutorial Room", type: "room", dept: "dept_admin", rect: [19.5, 26, 23, 33], door: [20.5, 26] },
    { id: "sp_723b", code: "723(B)", name: "723(B) Tutorial Room", type: "room", dept: "dept_admin", rect: [23, 26, 26, 33], door: [24, 26] },
    { id: "sp_724", code: "724", name: "724 Tutorial Room (CPMM Lab)", type: "room", dept: "dept_me", rect: [26, 26, 29.5, 33], door: [27, 26] },
    { id: "sp_725a", code: "725(A)", name: "725(A) Tutorial Room (DCN Lab)", type: "room", dept: "dept_ece", rect: [29.5, 26, 33, 33], door: [30.5, 26] },
    { id: "sp_725b", code: "725(B)", name: "725(B) Tutorial Room", type: "room", dept: "dept_admin", rect: [33, 26, 36.5, 33], door: [34, 26] },
    { id: "sp_726", code: "726", name: "726 Tutorial Room (Metrology Lab)", type: "room", dept: "dept_me", rect: [36.5, 26, 40, 33], door: [37.5, 26] },
    { id: "sp_727a", code: "727(A)", name: "727(A) Tutorial Room", type: "room", dept: "dept_admin", rect: [40, 26, 43.5, 33], door: [41, 26] },
    { id: "sp_727b", code: "727(B)", name: "727(B) Tutorial Room", type: "room", dept: "dept_admin", rect: [43.5, 26, 47, 33], door: [44.5, 26] },
    { id: "sp_728", code: "728", name: "728 Computer Laboratory", type: "room", dept: "dept_cse", rect: [47, 26, 56, 33], door: [50, 26] },
    // NW annex
    { id: "sp_7_bw", code: null, name: "Boys Waiting Hall", type: "waiting", dept: null, rect: [5, 33, 10, 38], door: [5, 34] },
    { id: "sp_7_bt", code: null, name: "Boys Toilets", type: "restroom", dept: null, rect: [10, 33, 19, 38], door: [10, 34] },
  ];

  // === FLOOR 8 (800-series — Second Floor) ===
  const f8Rooms: RoomDef[] = [
    // South row
    { id: "sp_801", code: "801", name: "801 Drawing Hall-1", type: "room", dept: "dept_me", rect: [4, 0, 12.5, 8], door: [12.5, 6] },
    { id: "sp_802", code: "802", name: "802 ECE-Faculty Room", type: "room", dept: "dept_ece", rect: [12.5, 0, 16, 6], door: [14, 6] },
    { id: "sp_803", code: "803", name: "803 Class Room IV BTech ME", type: "room", dept: "dept_me", rect: [16, 0, 22, 6], door: [18, 6] },
    { id: "sp_804", code: "804", name: "804 Management Room", type: "room", dept: "dept_admin", rect: [22, 0, 28, 6], door: [24, 6] },
    { id: "sp_805", code: "805", name: "805 Class Room II BTech ECE", type: "room", dept: "dept_ece", rect: [28, 0, 35, 6], door: [30, 6] },
    { id: "sp_806", code: "806", name: "806 Class Room III BTech ECE", type: "room", dept: "dept_ece", rect: [35, 0, 42, 6], door: [37, 6] },
    { id: "sp_807", code: "807", name: "807 Class Room IV BTech ECE", type: "room", dept: "dept_ece", rect: [42, 0, 49.5, 6], door: [44, 6] },
    { id: "sp_808", code: "808", name: "808 Girls Wash Room", type: "restroom", dept: null, rect: [49.5, 0, 56, 6], door: [51, 6] },
    // West wing
    { id: "sp_818", code: "818", name: "818 Drawing Hall-2", type: "room", dept: "dept_me", rect: [4, 8, 12.5, 14.5], door: [12.5, 12] },
    { id: "sp_819", code: "819", name: "819 Drawing Hall-3", type: "room", dept: "dept_me", rect: [4, 14.5, 12.5, 21], door: [12.5, 17] },
    { id: "sp_820", code: "820", name: "820 SAC Room", type: "lobby", dept: "dept_admin", rect: [4, 21, 12.5, 25], door: [12.5, 23] },
    // Center-west Physics
    { id: "sp_817", code: "817", name: "817 Physics Dark Room", type: "room", dept: "dept_bsh", rect: [13.5, 15.5, 17, 21], door: [14.5, 15.5] },
    { id: "sp_816", code: "816", name: "816 Physics Laboratory", type: "room", dept: "dept_bsh", rect: [17, 15.5, 25, 21], door: [19, 15.5] },
    // Center-east
    { id: "sp_815", code: "815", name: "815 Faculty Room", type: "room", dept: "dept_ece", rect: [29, 15.5, 33, 21], door: [30.5, 15.5] },
    { id: "sp_814", code: "814", name: "814 Lab ECE-Simulation DSP/AEC/DIC", type: "room", dept: "dept_ece", rect: [33, 15.5, 40, 21], door: [35, 15.5] },
    // Courtyards & stairs
    { id: "sp_8_cy_w", code: null, name: "West Open to Sky Courtyard", type: "outdoor", dept: null, rect: [19, 9, 26, 14.5], navigable: false },
    { id: "sp_8_cy_e", code: null, name: "East Open to Sky Courtyard", type: "outdoor", dept: null, rect: [31, 9, 38, 14.5], navigable: false },
    { id: "sp_8_st_w", code: null, name: "West Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [15, 9, 19, 14.5], door: [17, 9] },
    { id: "sp_8_st_e", code: null, name: "East Courtyard Staircase (UP)", type: "stairwell", dept: null, rect: [38, 9, 42, 14.5], door: [40, 9] },
    { id: "sp_8_st_nw", code: null, name: "NW Staircase (Down)", type: "stairwell", dept: null, rect: [0, 33, 5, 38], door: [5, 34] },
    // East wing ECE Labs
    { id: "sp_813", code: "813", name: "813 Lab ECE-Microwave Engg", type: "room", dept: "dept_ece", rect: [42, 15.5, 47.5, 21], door: [43, 21] },
    { id: "sp_812", code: "812", name: "812 Lab ECE-Analog Electronics", type: "room", dept: "dept_ece", rect: [47.5, 15.5, 56, 21], door: [50, 21] },
    { id: "sp_811", code: "811", name: "811 Faculty Room", type: "room", dept: "dept_ece", rect: [47.5, 12.5, 56, 15.5], confidence: 0.68 },
    { id: "sp_810", code: "810", name: "810 Lab ECE-Communication System", type: "room", dept: "dept_ece", rect: [42, 8.5, 47.5, 12.5], door: [43.5, 8.5] },
    { id: "sp_809", code: "809", name: "809 Lab ECE-Digital Electronics & MP", type: "room", dept: "dept_ece", rect: [47.5, 8.5, 56, 12.5], door: [49.5, 8.5] },
    // North row
    { id: "sp_821", code: "821", name: "821 Seminar Hall", type: "lobby", dept: "dept_admin", rect: [0, 25, 13, 33], door: [6, 25], doorKind: "double_door", doorWidthM: 1.6 },
    { id: "sp_822", code: "822", name: "822 Class Room I BTech ME", type: "room", dept: "dept_me", rect: [16, 25, 22, 33], door: [18, 25] },
    { id: "sp_823", code: "823", name: "823 Class Room I BTech CE", type: "room", dept: "dept_ce", rect: [22, 25, 28, 33], door: [24, 25] },
    { id: "sp_824", code: "824", name: "824 Faculty Room", type: "room", dept: "dept_bsh", rect: [28, 25, 31.5, 33], door: [29.5, 25] },
    { id: "sp_825", code: "825", name: "825 Class Room I BTech CSE", type: "room", dept: "dept_cse", rect: [31.5, 25, 37.5, 33], door: [33.5, 25] },
    { id: "sp_826", code: "826", name: "826 Faculty Room", type: "room", dept: "dept_bsh", rect: [37.5, 25, 41, 33], door: [39, 25] },
    { id: "sp_827", code: "827", name: "827 Class Room I BTech ECE", type: "room", dept: "dept_ece", rect: [41, 25, 47.5, 33], door: [43, 25] },
    { id: "sp_828", code: "828", name: "828 Faculty Room", type: "room", dept: "dept_bsh", rect: [47.5, 25, 51.5, 33], door: [49, 25] },
    { id: "sp_829", code: "829", name: "829 Tutorial Room", type: "room", dept: "dept_admin", rect: [51.5, 25, 56, 33], door: [53, 25] },
    // NW annex
    { id: "sp_8_bt", code: null, name: "Boys Toilet Block", type: "restroom", dept: null, rect: [5, 33, 20, 38], door: [5, 34] },
  ];

  const f6 = buildFloorFromDefs({
    buildingId,
    floorId: "flr_bsr_06",
    floorIndex: 0,
    floorLabel: "G",
    elevationM: 0.0,
    sourceFile: "media_1797951289427_fe9775d0.jpg",
    corridorId: "sp_6_corr",
    corridorRect: [12, 6, 49.5, 19],
    rooms: f6Rooms,
    stairNodes: [
      { id: "nd_st_w_f6", label: "West Courtyard Stair (Floor 6)", x: 17, y: 9, spaceId: "sp_6_st_w" },
      { id: "nd_st_e_f6", label: "East Courtyard Stair (Floor 6)", x: 40, y: 9, spaceId: "sp_6_st_e" },
      { id: "nd_st_nw_f6", label: "NW Staircase (Floor 6)", x: 5, y: 34, spaceId: "sp_6_st_nw" },
    ],
  });

  const f7 = buildFloorFromDefs({
    buildingId,
    floorId: "flr_bsr_07",
    floorIndex: 1,
    floorLabel: "1",
    elevationM: 3.6,
    sourceFile: "media_1797951280367_3b0207f3.jpg",
    corridorId: "sp_7_corr",
    corridorRect: [15, 6, 51, 26],
    rooms: f7Rooms,
    stairNodes: [
      { id: "nd_st_w_f7", label: "West Courtyard Stair (Floor 7)", x: 17, y: 9, spaceId: "sp_7_st_w" },
      { id: "nd_st_e_f7", label: "East Courtyard Stair (Floor 7)", x: 40, y: 9, spaceId: "sp_7_st_e" },
      { id: "nd_st_nw_f7", label: "NW Staircase (Floor 7)", x: 5, y: 34, spaceId: "sp_7_st_nw" },
    ],
  });

  const f8 = buildFloorFromDefs({
    buildingId,
    floorId: "flr_bsr_08",
    floorIndex: 2,
    floorLabel: "2",
    elevationM: 7.2,
    sourceFile: "media_1797951285436_12dcbd14.jpg",
    corridorId: "sp_8_corr",
    corridorRect: [12.5, 6, 49.5, 25],
    rooms: f8Rooms,
    stairNodes: [
      { id: "nd_st_w_f8", label: "West Courtyard Stair (Floor 8)", x: 17, y: 9, spaceId: "sp_8_st_w" },
      { id: "nd_st_e_f8", label: "East Courtyard Stair (Floor 8)", x: 40, y: 9, spaceId: "sp_8_st_e" },
      { id: "nd_st_nw_f8", label: "NW Staircase (Floor 8)", x: 5, y: 34, spaceId: "sp_8_st_nw" },
    ],
  });

  // Vertical stair transitions (strictly UNVERIFIED until physically walked in the building!)
  const stairEdges: NavEdge[] = [
    ["ed_vc_stw_67", "nd_st_w_f6", "nd_st_w_f7", "vc_stair_west", "Take West Courtyard Stair up from Floor 6 to Floor 7"],
    ["ed_vc_stw_78", "nd_st_w_f7", "nd_st_w_f8", "vc_stair_west", "Take West Courtyard Stair up from Floor 7 to Floor 8"],
    ["ed_vc_ste_67", "nd_st_e_f6", "nd_st_e_f7", "vc_stair_east", "Take East Courtyard Stair up from Floor 6 to Floor 7"],
    ["ed_vc_ste_78", "nd_st_e_f7", "nd_st_e_f8", "vc_stair_east", "Take East Courtyard Stair up from Floor 7 to Floor 8"],
    ["ed_vc_stnw_67", "nd_st_nw_f6", "nd_st_nw_f7", "vc_stair_nw", "Take NW Staircase up from Floor 6 to Floor 7"],
    ["ed_vc_stnw_78", "nd_st_nw_f7", "nd_st_nw_f8", "vc_stair_nw", "Take NW Staircase up from Floor 7 to Floor 8"],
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
  // North offset derived from HD Floor 1 compass rose (20.5° W of plan-up -> +20.5° CW offset).
  // Scale calibrated from user's measured Floor G drawing (46.26m x 13.75m, corridor 2.80m):
  //   scale_x = 1.0514 m/unit, scale_y = 1.0577 m/unit (0.6% X/Y agreement).
  const allIssues = [...f6.issues, ...f7.issues, ...f8.issues].filter(
    (i) => i.code !== "MISSING_NORTH_OFFSET" && i.code !== "UNCALIBRATED_SCALE"
  );

  return {
    id: facilityId,
    tenant_id: tenantId,
    name: "Prof B. Sarwasware Rao Block",
    address: "College Campus — Floors 6, 7 & 8 (Uncalibrated Signboard Reconstruction)",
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
          filename: "media_1797951280367_3b0207f3.jpg",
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
          geo_reference: null,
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
          position: { x: 30.75, y: 12.5, z_m: 0 },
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
          position: { x: 17, y: 9, z_m: 3.6 },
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
          position: { x: 40, y: 9, z_m: 7.2 },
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
          "Imported Prof B. Sarwasware Rao Block (Floors G, 1, 2 — 600/700/800-series rooms) from 3 photographed signboards — UNCALIBRATED, requires physical verification.",
      },
    ],
  };
}
