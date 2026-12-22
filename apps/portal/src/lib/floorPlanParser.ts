/**
 * Real lightweight browser-side floor-plan parsers for SVG and DXF text uploads.
 * Emits canonical Floor Wall/Space/VerificationIssue structures without inventing doors.
 * For PDF/raster formats in local preview mode, creates a flagged draft floor awaiting calibration.
 */

import type {
  Floor,
  Space,
  VerificationIssue,
  Wall,
} from "../../../../contracts/ts/index.ts";
import type { InputFormat } from "./types.ts";

export interface ClientParseOutput {
  floor: Floor;
  issues: VerificationIssue[];
  warnings: string[];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Parse basic SVG floor plans (<line>, <rect>, <polygon>) into authoritative metric walls/spaces.
 */
export function parseSvgFloorPlan(
  svgText: string,
  floorId: string,
  floorIndex: number,
  floorLabel: string,
  sourceId: string,
  scaleMetersPerUnit = 0.05
): ClientParseOutput {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, "image/svg+xml");
  const parseErr = doc.querySelector("parsererror");
  if (parseErr) {
    throw new Error("Invalid SVG XML document.");
  }

  const walls: Wall[] = [];
  const spaces: Space[] = [];
  const issues: VerificationIssue[] = [];
  const warnings: string[] = [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const track = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  let wallIdx = 1;
  doc.querySelectorAll("line").forEach((el) => {
    const x1 = Number(el.getAttribute("x1") ?? 0) * scaleMetersPerUnit;
    const y1 = Number(el.getAttribute("y1") ?? 0) * scaleMetersPerUnit;
    const x2 = Number(el.getAttribute("x2") ?? 0) * scaleMetersPerUnit;
    const y2 = Number(el.getAttribute("y2") ?? 0) * scaleMetersPerUnit;
    if ([x1, y1, x2, y2].every(Number.isFinite) && Math.hypot(x2 - x1, y2 - y1) > 0.05) {
      track(x1, y1);
      track(x2, y2);
      walls.push({
        id: `wl_${floorIndex}_${wallIdx++}`,
        centerline: [
          [round3(x1), round3(y1)],
          [round3(x2), round3(y2)],
        ],
        thickness_m: 0.2,
        height_m: 3.2,
        is_exterior: false,
        provenance: {
          source: "svg",
          source_id: sourceId,
          source_layer: el.parentElement?.getAttribute("id") ?? "svg-line",
          confidence: 0.85,
          status: "unverified",
        },
      });
    }
  });

  let spaceIdx = 1;
  doc.querySelectorAll("rect").forEach((el) => {
    const x = Number(el.getAttribute("x") ?? 0) * scaleMetersPerUnit;
    const y = Number(el.getAttribute("y") ?? 0) * scaleMetersPerUnit;
    const w = Number(el.getAttribute("width") ?? 0) * scaleMetersPerUnit;
    const h = Number(el.getAttribute("height") ?? 0) * scaleMetersPerUnit;
    if ([x, y, w, h].every(Number.isFinite) && w > 0.5 && h > 0.5) {
      track(x, y);
      track(x + w, y + h);
      const id = `spc_${floorIndex}_${spaceIdx++}`;
      const label = el.getAttribute("data-name") ?? el.getAttribute("id") ?? `Room ${spaceIdx - 1}`;
      spaces.push({
        id,
        name: label,
        room_code: `${floorLabel}-${String(spaceIdx - 1).padStart(2, "0")}`,
        type: label.toLowerCase().includes("corridor") ? "corridor" : "room",
        department_id: null,
        polygon: [
          [
            [round3(x), round3(y)],
            [round3(x + w), round3(y)],
            [round3(x + w), round3(y + h)],
            [round3(x), round3(y + h)],
            [round3(x), round3(y)],
          ],
        ],
        label_point: [round3(x + w / 2), round3(y + h / 2)],
        is_navigable: true,
        accessibility: {
          wheelchair_accessible: false,
          stretcher_accessible: false,
          verified: false,
        },
        provenance: {
          source: "svg",
          source_id: sourceId,
          source_layer: el.parentElement?.getAttribute("id") ?? "svg-rect",
          confidence: 0.78,
          status: "unverified",
        },
      });
    }
  });

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 24;
    maxY = 14;
    warnings.push("No <line> or <rect> primitives detected; created empty calibrated bounds.");
  }

  // Flag unverified rooms rather than silently inventing doors/accessibility.
  for (const s of spaces) {
    issues.push({
      id: `iss_acc_${s.id}`,
      severity: "blocking",
      code: "MISSING_ACCESSIBILITY",
      floor_id: floorId,
      entity_ref: { kind: "space", id: s.id },
      location: s.label_point,
      message: `${s.name} requires human verification of doorway and accessibility flags.`,
    });
  }

  issues.push({
    id: `iss_scale_${floorId}`,
    severity: "warning",
    code: "UNCALIBRATED_SCALE",
    floor_id: floorId,
    entity_ref: { kind: "floor", id: floorId },
    location: [round3((minX + maxX) / 2), round3((minY + maxY) / 2)],
    message: `Verify scale (${scaleMetersPerUnit} m/unit) using a known hallway or door width.`,
  });

  return {
    floor: {
      id: floorId,
      floor_index: floorIndex,
      floor_label: floorLabel,
      elevation_m: floorIndex * 4.0,
      floor_to_floor_height_m: 4.0,
      bounds_m: { min_x: round3(minX), min_y: round3(minY), max_x: round3(maxX), max_y: round3(maxY) },
      transform: {
        source_units: "px",
        scale_x: scaleMetersPerUnit,
        scale_y: scaleMetersPerUnit,
        rotation_deg: 0,
        translate_x: 0,
        translate_y: 0,
        calibration_method: "uncalibrated",
        calibration_verified: false,
      },
      walls,
      spaces,
      openings: [],
      pois: [],
    },
    issues,
    warnings,
  };
}

/**
 * Parse ASCII DXF LINE entities into canonical metric walls (group codes 10,20,11,21,8).
 */
export function parseDxfFloorPlan(
  dxfText: string,
  floorId: string,
  floorIndex: number,
  floorLabel: string,
  sourceId: string,
  scaleMetersPerUnit = 0.001
): ClientParseOutput {
  const lines = dxfText.split(/\r?\n/).map((l) => l.trim());
  const walls: Wall[] = [];
  const issues: VerificationIssue[] = [];
  const warnings: string[] = [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let wallIdx = 1;

  for (let i = 0; i < lines.length - 1; i += 2) {
    if (lines[i] === "0" && lines[i + 1] === "LINE") {
      let x1 = 0, y1 = 0, x2 = 0, y2 = 0, layer = "0";
      for (let j = i + 2; j < lines.length - 1; j += 2) {
        const code = lines[j];
        const val = lines[j + 1];
        if (code === "0") {
          i = j - 2;
          break;
        }
        if (code === "8") layer = val;
        if (code === "10") x1 = Number(val) * scaleMetersPerUnit;
        if (code === "20") y1 = Number(val) * scaleMetersPerUnit;
        if (code === "11") x2 = Number(val) * scaleMetersPerUnit;
        if (code === "21") y2 = Number(val) * scaleMetersPerUnit;
      }
      if ([x1, y1, x2, y2].every(Number.isFinite) && Math.hypot(x2 - x1, y2 - y1) > 0.05) {
        minX = Math.min(minX, x1, x2);
        minY = Math.min(minY, y1, y2);
        maxX = Math.max(maxX, x1, x2);
        maxY = Math.max(maxY, y1, y2);
        walls.push({
          id: `wl_dxf_${floorIndex}_${wallIdx++}`,
          centerline: [
            [round3(x1), round3(y1)],
            [round3(x2), round3(y2)],
          ],
          thickness_m: 0.2,
          height_m: 3.2,
          is_exterior: false,
          provenance: {
            source: "dxf",
            source_id: sourceId,
            source_layer: layer,
            confidence: 0.9,
            status: "unverified",
          },
        });
      }
    }
  }

  if (walls.length === 0) {
    minX = 0; minY = 0; maxX = 24; maxY = 14;
    warnings.push("No ASCII DXF LINE entities found. Binary DXF requires the Python ezdxf worker.");
  }

  issues.push({
    id: `iss_dxf_scale_${floorId}`,
    severity: "warning",
    code: "UNCALIBRATED_SCALE",
    floor_id: floorId,
    entity_ref: { kind: "floor", id: floorId },
    location: [round3((minX + maxX) / 2), round3((minY + maxY) / 2)],
    message: "Verify CAD units (assumed mm -> m) before publishing.",
  });

  return {
    floor: {
      id: floorId,
      floor_index: floorIndex,
      floor_label: floorLabel,
      elevation_m: floorIndex * 4.0,
      floor_to_floor_height_m: 4.0,
      bounds_m: { min_x: round3(minX), min_y: round3(minY), max_x: round3(maxX), max_y: round3(maxY) },
      transform: {
        source_units: "mm",
        scale_x: scaleMetersPerUnit,
        scale_y: scaleMetersPerUnit,
        rotation_deg: 0,
        translate_x: 0,
        translate_y: 0,
        calibration_method: "uncalibrated",
        calibration_verified: false,
      },
      walls,
      spaces: [],
      openings: [],
      pois: [],
    },
    issues,
    warnings,
  };
}

export function createPendingFloorDraft(
  format: InputFormat,
  floorId: string,
  floorIndex: number,
  floorLabel: string,
  filename: string
): ClientParseOutput {
  return {
    floor: {
      id: floorId,
      floor_index: floorIndex,
      floor_label: floorLabel,
      elevation_m: floorIndex * 4.0,
      floor_to_floor_height_m: 4.0,
      bounds_m: { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
      transform: {
        source_units: "unknown",
        scale_x: 1,
        scale_y: 1,
        rotation_deg: 0,
        translate_x: 0,
        translate_y: 0,
        calibration_method: "uncalibrated",
        calibration_verified: false,
      },
      walls: [],
      spaces: [],
      openings: [],
      pois: [],
    },
    issues: [
      {
        id: `iss_backend_${floorId}`,
        severity: "blocking",
        code: "UNCALIBRATED_SCALE",
        floor_id: floorId,
        entity_ref: { kind: "floor", id: floorId },
        location: [12, 7],
        message: `${filename} (${format}) queued for server-side Python worker extraction (not yet connected in local mode).`,
      },
    ],
    warnings: [
      `Client-side preview supports direct ASCII DXF and SVG parsing. Connect the teammate's processing backend for ${format} extraction.`,
    ],
  };
}
