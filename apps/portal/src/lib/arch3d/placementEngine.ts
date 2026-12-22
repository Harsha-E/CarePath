/**
 * Deterministic, room-aware furniture & medical equipment placement engine.
 *
 * Guarantees:
 * - Never places furniture at blind centroids.
 * - Never blocks verified doorways or openings (explicit clearance radius).
 * - Checks polygon containment including interior holes/courtyards.
 * - Checks rotated footprint overlap against already-placed items.
 * - Reports conflicts instead of forcing colliding objects into tiny rooms.
 * - Deterministic per (floorId, spaceId, seed) so rebuilds are reproducible.
 */

import type { Floor, Opening, Point2D, Space } from "../../../../../contracts/ts/index.ts";
import { FURNITURE_CATALOG } from "./catalogMeta.ts";
import type {
  FurnitureAssetId,
  PlacedAsset,
  RoomClassification,
  RoomSemanticCategory,
  SceneAssetOverrides,
  SceneValidationIssue,
} from "./types.ts";

export interface Rect2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface PlacementResult {
  assets: PlacedAsset[];
  issues: SceneValidationIssue[];
}

export function pointInRing(pt: Point2D, ring: Point2D[]): boolean {
  const [x, y] = pt;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInSpace(pt: Point2D, space: Space): boolean {
  const outer = space.polygon[0];
  if (!outer || outer.length < 3) return false;
  if (!pointInRing(pt, outer)) return false;
  if (space.holes) {
    for (const hole of space.holes) {
      if (hole.length >= 3 && pointInRing(pt, hole)) return false;
    }
  }
  return true;
}

export function ringBounds(ring: Point2D[]): Rect2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Axis-aligned bounding box of a placed asset respecting its rotation. */
export function assetAabb(a: Pick<PlacedAsset, "x" | "y" | "widthM" | "depthM" | "rotationRad">): Rect2D {
  const c = Math.abs(Math.cos(a.rotationRad));
  const s = Math.abs(Math.sin(a.rotationRad));
  const halfW = (a.widthM * c + a.depthM * s) / 2;
  const halfD = (a.widthM * s + a.depthM * c) / 2;
  return {
    minX: a.x - halfW,
    minY: a.y - halfD,
    maxX: a.x + halfW,
    maxY: a.y + halfD,
  };
}

export function rectsOverlap(a: Rect2D, b: Rect2D, pad = 0.04): boolean {
  return (
    a.minX - pad < b.maxX &&
    a.maxX + pad > b.minX &&
    a.minY - pad < b.maxY &&
    a.maxY + pad > b.minY
  );
}

/** Check all 4 corners + center of an asset footprint lie inside the space polygon. */
export function assetInsideSpace(
  x: number,
  y: number,
  widthM: number,
  depthM: number,
  rotationRad: number,
  space: Space,
  wallPad = 0.06
): boolean {
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  const hw = widthM / 2 + wallPad;
  const hd = depthM / 2 + wallPad;
  const samples: Point2D[] = [
    [x, y],
    [x + cos * hw - sin * hd, y + sin * hw + cos * hd],
    [x - cos * hw - sin * hd, y - sin * hw + cos * hd],
    [x + cos * hw + sin * hd, y + sin * hw - cos * hd],
    [x - cos * hw + sin * hd, y - sin * hw - cos * hd],
  ];
  return samples.every((p) => pointInSpace(p, space));
}

function isNearOpening(rect: Rect2D, openings: Opening[], clearanceM = 0.85): boolean {
  for (const opn of openings) {
    const [ox, oy] = opn.center;
    const halfSpan = Math.max(clearanceM, opn.width_m * 0.65);
    const doorBox: Rect2D = {
      minX: ox - halfSpan,
      minY: oy - halfSpan,
      maxX: ox + halfSpan,
      maxY: oy + halfSpan,
    };
    if (rectsOverlap(rect, doorBox, 0)) return true;
  }
  return false;
}

interface LayoutSlot {
  assetId: FurnitureAssetId;
  /** Relative anchor in [0..1] along room interior X/Y (after margin). */
  rx: number;
  ry: number;
  /** Rotation in radians (0 = facing +Y). */
  rot: number;
  /** If true, placed as an elevated tabletop accessory (skips floor collision). */
  surfaceMount?: boolean;
  zOffsetM?: number;
  required?: boolean;
}

/** Room-specific architectural layout templates (normalized relative coordinates). */
function getTemplateForCategory(
  category: RoomSemanticCategory,
  widthM: number,
  depthM: number
): LayoutSlot[] {
  const bedsCount = widthM >= 7.2 ? 2 : 1;

  switch (category) {
    case "icu":
      return [
        { assetId: "adjustable_bed", rx: 0.45, ry: 0.62, rot: Math.PI, required: true },
        { assetId: "patient_monitor", rx: 0.18, ry: 0.78, rot: -0.4 },
        { assetId: "ventilator", rx: 0.72, ry: 0.78, rot: 0.4 },
        { assetId: "iv_stand", rx: 0.25, ry: 0.56, rot: 0 },
        { assetId: "defibrillator_cart", rx: 0.84, ry: 0.35, rot: -Math.PI / 2 },
        { assetId: "waste_bin", rx: 0.88, ry: 0.85, rot: 0 },
      ];
    case "general_ward":
    case "recovery_room":
    case "isolation_room":
      if (bedsCount === 2) {
        return [
          { assetId: "hospital_bed", rx: 0.26, ry: 0.66, rot: Math.PI, required: true },
          { assetId: "bedside_table", rx: 0.43, ry: 0.78, rot: 0 },
          { assetId: "iv_stand", rx: 0.12, ry: 0.74, rot: 0 },
          { assetId: "hospital_bed", rx: 0.72, ry: 0.66, rot: Math.PI, required: true },
          { assetId: "bedside_table", rx: 0.88, ry: 0.78, rot: 0 },
          { assetId: "patient_monitor", rx: 0.58, ry: 0.78, rot: 0 },
          { assetId: "privacy_screen", rx: 0.5, ry: 0.58, rot: Math.PI / 2 },
          { assetId: "ward_cabinet", rx: 0.84, ry: 0.14, rot: 0 },
          { assetId: "waste_bin", rx: 0.14, ry: 0.16, rot: 0 },
        ];
      }
      return [
        { assetId: "hospital_bed", rx: 0.34, ry: 0.66, rot: Math.PI, required: true },
        { assetId: "bedside_table", rx: 0.62, ry: 0.78, rot: 0 },
        { assetId: "iv_stand", rx: 0.16, ry: 0.74, rot: 0 },
        { assetId: "overbed_table", rx: 0.34, ry: 0.34, rot: 0 },
        { assetId: "visitor_chair", rx: 0.78, ry: 0.52, rot: -Math.PI / 2 },
        { assetId: "waste_bin", rx: 0.85, ry: 0.84, rot: 0 },
      ];
    case "private_patient_room":
      return [
        { assetId: "hospital_bed", rx: 0.32, ry: 0.66, rot: Math.PI, required: true },
        { assetId: "bedside_table", rx: 0.58, ry: 0.78, rot: 0 },
        { assetId: "patient_chair", rx: 0.78, ry: 0.42, rot: -Math.PI / 2 },
        { assetId: "iv_stand", rx: 0.14, ry: 0.76, rot: 0 },
        { assetId: "ward_cabinet", rx: 0.82, ry: 0.14, rot: 0 },
        { assetId: "potted_plant", rx: 0.14, ry: 0.16, rot: 0 },
        { assetId: "waste_bin", rx: 0.88, ry: 0.84, rot: 0 },
      ];
    case "emergency_room":
      return [
        { assetId: "stretcher", rx: 0.38, ry: 0.58, rot: Math.PI, required: true },
        { assetId: "patient_monitor", rx: 0.16, ry: 0.76, rot: -0.3 },
        { assetId: "defibrillator_cart", rx: 0.78, ry: 0.68, rot: -Math.PI / 2 },
        { assetId: "iv_stand", rx: 0.62, ry: 0.74, rot: 0 },
        { assetId: "oxygen_cylinder", rx: 0.88, ry: 0.84, rot: 0 },
        { assetId: "wheelchair", rx: 0.82, ry: 0.22, rot: Math.PI },
      ];
    case "operating_theatre":
      return [
        { assetId: "adjustable_bed", rx: 0.5, ry: 0.52, rot: Math.PI / 2, required: true },
        { assetId: "ventilator", rx: 0.22, ry: 0.76, rot: -0.3 },
        { assetId: "patient_monitor", rx: 0.78, ry: 0.76, rot: 0.3 },
        { assetId: "instrument_trolley", rx: 0.5, ry: 0.22, rot: 0 },
        { assetId: "defibrillator_cart", rx: 0.85, ry: 0.35, rot: -Math.PI / 2 },
      ];
    case "consultation_room":
    case "examination_room":
      return [
        { assetId: "exam_table", rx: 0.72, ry: 0.62, rot: Math.PI, required: true },
        { assetId: "office_desk", rx: 0.28, ry: 0.62, rot: 0 },
        { assetId: "office_chair", rx: 0.28, ry: 0.82, rot: Math.PI },
        { assetId: "computer_monitor", rx: 0.28, ry: 0.62, rot: 0, surfaceMount: true, zOffsetM: 0.76 },
        { assetId: "visitor_chair", rx: 0.28, ry: 0.34, rot: 0 },
        { assetId: "instrument_trolley", rx: 0.85, ry: 0.22, rot: 0 },
        { assetId: "waste_bin", rx: 0.14, ry: 0.86, rot: 0 },
      ];
    case "nursing_station":
      return [
        { assetId: "nurse_station", rx: 0.5, ry: 0.56, rot: 0, required: true },
        { assetId: "office_chair", rx: 0.36, ry: 0.8, rot: Math.PI },
        { assetId: "office_chair", rx: 0.64, ry: 0.8, rot: Math.PI },
        { assetId: "computer_monitor", rx: 0.36, ry: 0.56, rot: 0, surfaceMount: true, zOffsetM: 0.9 },
        { assetId: "medical_cart", rx: 0.86, ry: 0.78, rot: -Math.PI / 2 },
        { assetId: "waste_bin", rx: 0.14, ry: 0.82, rot: 0 },
      ];
    case "pharmacy":
      return [
        { assetId: "nurse_station", rx: 0.5, ry: 0.28, rot: 0, required: true },
        { assetId: "ward_cabinet", rx: 0.25, ry: 0.84, rot: 0 },
        { assetId: "ward_cabinet", rx: 0.72, ry: 0.84, rot: 0 },
        { assetId: "medical_cart", rx: 0.84, ry: 0.5, rot: -Math.PI / 2 },
        { assetId: "office_chair", rx: 0.5, ry: 0.54, rot: Math.PI },
      ];
    case "laboratory":
    case "blood_collection":
      return [
        { assetId: "office_desk", rx: 0.32, ry: 0.78, rot: 0, required: true },
        { assetId: "office_desk", rx: 0.72, ry: 0.78, rot: 0 },
        { assetId: "office_chair", rx: 0.32, ry: 0.54, rot: 0 },
        { assetId: "instrument_trolley", rx: 0.78, ry: 0.38, rot: 0 },
        { assetId: "ward_cabinet", rx: 0.18, ry: 0.22, rot: Math.PI / 2 },
        { assetId: "waste_bin", rx: 0.88, ry: 0.16, rot: 0 },
      ];
    case "radiology":
    case "imaging_room":
      return [
        { assetId: "stretcher", rx: 0.5, ry: 0.58, rot: Math.PI / 2, required: true },
        { assetId: "ultrasound_machine", rx: 0.78, ry: 0.78, rot: -0.6 },
        { assetId: "office_desk", rx: 0.22, ry: 0.22, rot: Math.PI / 2 },
        { assetId: "computer_monitor", rx: 0.22, ry: 0.22, rot: Math.PI / 2, surfaceMount: true, zOffsetM: 0.76 },
      ];
    case "lobby":
    case "reception":
    case "registration": {
      const slots: LayoutSlot[] = [];
      if (widthM >= 4.2 && depthM >= 4.0) {
        slots.push({ assetId: "reception_desk", rx: 0.5, ry: 0.74, rot: 0, required: true });
        slots.push({ assetId: "computer_monitor", rx: 0.44, ry: 0.74, rot: 0, surfaceMount: true, zOffsetM: 0.96 });
        slots.push({ assetId: "waiting_bench", rx: 0.26, ry: 0.34, rot: 0 });
        if (widthM >= 7.0) {
          slots.push({ assetId: "waiting_bench", rx: 0.74, ry: 0.34, rot: 0 });
        }
        slots.push({ assetId: "info_kiosk", rx: 0.84, ry: 0.76, rot: -0.5 });
        slots.push({ assetId: "potted_plant", rx: 0.12, ry: 0.84, rot: 0 });
        slots.push({ assetId: "potted_plant", rx: 0.9, ry: 0.14, rot: 0 });
        if (depthM >= 6.5) {
          slots.push({ assetId: "water_dispenser", rx: 0.12, ry: 0.46, rot: Math.PI / 2 });
        }
      } else {
        slots.push({ assetId: "waiting_bench", rx: 0.5, ry: 0.65, rot: 0 });
        slots.push({ assetId: "potted_plant", rx: 0.86, ry: 0.22, rot: 0 });
      }
      return slots;
    }
    case "waiting_area":
      return [
        { assetId: "waiting_bench", rx: 0.3, ry: 0.74, rot: 0, required: true },
        { assetId: "waiting_bench", rx: 0.72, ry: 0.74, rot: 0 },
        { assetId: "coffee_table", rx: 0.5, ry: 0.48, rot: 0 },
        { assetId: "waiting_bench", rx: 0.3, ry: 0.28, rot: Math.PI },
        { assetId: "water_dispenser", rx: 0.88, ry: 0.3, rot: -Math.PI / 2 },
        { assetId: "potted_plant", rx: 0.12, ry: 0.2, rot: 0 },
      ];
    case "public_restroom":
      return [
        { assetId: "toilet", rx: 0.28, ry: 0.78, rot: 0, required: true },
        { assetId: "grab_bar", rx: 0.12, ry: 0.78, rot: Math.PI / 2, surfaceMount: true, zOffsetM: 0.75 },
        { assetId: "bathroom_partition", rx: 0.52, ry: 0.72, rot: 0 },
        { assetId: "washbasin", rx: 0.78, ry: 0.78, rot: 0, required: true },
        { assetId: "mirror", rx: 0.78, ry: 0.92, rot: 0, surfaceMount: true, zOffsetM: 1.05 },
        { assetId: "waste_bin", rx: 0.86, ry: 0.32, rot: 0 },
      ];
    case "admin_office":
    case "staff_room":
      return [
        { assetId: "office_desk", rx: 0.45, ry: 0.68, rot: 0, required: true },
        { assetId: "computer_monitor", rx: 0.45, ry: 0.68, rot: 0, surfaceMount: true, zOffsetM: 0.76 },
        { assetId: "office_chair", rx: 0.45, ry: 0.86, rot: Math.PI },
        { assetId: "visitor_chair", rx: 0.32, ry: 0.38, rot: 0 },
        { assetId: "storage_cupboard", rx: 0.84, ry: 0.22, rot: 0 },
        { assetId: "potted_plant", rx: 0.14, ry: 0.2, rot: 0 },
      ];
    case "medical_storage":
    case "sterilization_room":
    case "utility_room":
    case "housekeeping":
    case "equipment_room":
    case "electrical_room":
      return [
        { assetId: "storage_cupboard", rx: 0.28, ry: 0.82, rot: 0 },
        { assetId: "storage_cupboard", rx: 0.72, ry: 0.82, rot: 0 },
        { assetId: "medical_cart", rx: 0.5, ry: 0.38, rot: 0 },
      ];
    case "cafeteria":
      return [
        { assetId: "coffee_table", rx: 0.3, ry: 0.6, rot: 0 },
        { assetId: "waiting_chair", rx: 0.3, ry: 0.8, rot: Math.PI },
        { assetId: "waiting_chair", rx: 0.3, ry: 0.4, rot: 0 },
        { assetId: "coffee_table", rx: 0.72, ry: 0.6, rot: 0 },
        { assetId: "waiting_chair", rx: 0.72, ry: 0.8, rot: Math.PI },
        { assetId: "water_dispenser", rx: 0.88, ry: 0.2, rot: -Math.PI / 2 },
      ];
    case "generic_room":
      // Minimal neutral furniture only — never pretend a generic room is a ward/ICU without confirmation.
      if (widthM >= 3.2 && depthM >= 3.2) {
        return [
          { assetId: "office_desk", rx: 0.48, ry: 0.68, rot: 0 },
          { assetId: "office_chair", rx: 0.48, ry: 0.84, rot: Math.PI },
          { assetId: "potted_plant", rx: 0.84, ry: 0.2, rot: 0 },
        ];
      }
      return [];
    case "corridor":
    case "elevator_shaft":
    case "stairwell":
    case "ramp":
    case "outdoor":
    case "restricted_area":
    default:
      return [];
  }
}

export function generateFloorFurniture(
  floor: Floor,
  classifications: Map<string, RoomClassification>,
  overrides?: SceneAssetOverrides
): PlacementResult {
  const assets: PlacedAsset[] = [];
  const issues: SceneValidationIssue[] = [];
  const removedSet = new Set(overrides?.removedIds ?? []);

  for (const space of floor.spaces) {
    const cls = classifications.get(space.id);
    if (!cls) continue;

    if (
      cls.category === "elevator_shaft" ||
      cls.category === "stairwell" ||
      cls.category === "ramp" ||
      cls.category === "corridor" ||
      cls.category === "outdoor"
    ) {
      continue;
    }

    const ring = space.polygon[0];
    if (!ring || ring.length < 3) continue;
    const b = ringBounds(ring);
    const widthM = b.maxX - b.minX;
    const depthM = b.maxY - b.minY;

    // Human-review prompt for generic/low-confidence rooms
    if (cls.needsReview) {
      issues.push({
        id: `rev_${floor.id}_${space.id}`,
        severity: "info",
        kind: "review",
        code: "ROOM_CLASSIFICATION_REVIEW",
        message: `"${space.name}" classified as ${cls.category.replace(/_/g, " ")} (${Math.round(cls.confidence * 100)}% confidence) — confirm room type for accurate medical layout.`,
        floorId: floor.id,
        entityId: space.id,
      });
    }

    // Collect openings connected to this space (for doorway clearance)
    const relevantOpenings = floor.openings.filter(
      (o) => o.connects_space_ids.includes(space.id) || pointInSpace(o.center, space)
    );

    const template = getTemplateForCategory(cls.category, widthM, depthM);
    if (template.length === 0) continue;

    const placedInSpace: PlacedAsset[] = [];
    const margin = 0.25;
    const usableW = Math.max(0.2, widthM - margin * 2);
    const usableD = Math.max(0.2, depthM - margin * 2);

    template.forEach((slot, idx) => {
      const id = `ast_${floor.id}_${space.id}_${idx}_${slot.assetId}`;
      if (removedSet.has(id)) return;

      const meta = FURNITURE_CATALOG[slot.assetId];
      const override = overrides?.moved[id];
      const finalMeta = override?.assetId ? FURNITURE_CATALOG[override.assetId] : meta;

      let px = override ? override.x : b.minX + margin + slot.rx * usableW;
      let py = override ? override.y : b.minY + margin + slot.ry * usableD;
      const rot = override ? override.rotationRad : slot.rot;

      // Deterministic nudge candidates if default slot clips a door/wall/item (skipped for manual overrides).
      const offsets: Array<[number, number]> = override
        ? [[0, 0]]
        : slot.surfaceMount
          ? [[0, 0]]
          : [
              [0, 0],
              [0.35, 0],
              [-0.35, 0],
              [0, 0.35],
              [0, -0.35],
              [0.5, -0.35],
              [-0.5, -0.35],
              [0.5, 0.35],
              [-0.5, 0.35],
            ];

      let placed = false;
      for (const [dx, dy] of offsets) {
        const cx = px + dx;
        const cy = py + dy;
        const candidate: PlacedAsset = {
          id,
          assetId: finalMeta.id,
          spaceId: space.id,
          floorId: floor.id,
          x: Number(cx.toFixed(3)),
          y: Number(cy.toFixed(3)),
          zOffsetM: slot.zOffsetM ?? 0,
          rotationRad: rot,
          widthM: finalMeta.widthM,
          depthM: finalMeta.depthM,
          heightM: finalMeta.heightM,
          origin: override
            ? "manual_corrected"
            : cls.source === "space_type" && cls.confidence >= 0.9
              ? "verified_metadata"
              : "inferred_classification",
          confidence: override ? 1.0 : cls.confidence,
          reviewStatus: override ? "adjusted" : "unreviewed",
          label: finalMeta.name,
        };

        if (slot.surfaceMount || override) {
          placedInSpace.push(candidate);
          placed = true;
          break;
        }

        const box = assetAabb(candidate);
        if (!assetInsideSpace(cx, cy, finalMeta.widthM, finalMeta.depthM, rot, space, 0.04)) {
          continue;
        }
        if (isNearOpening(box, relevantOpenings, 0.72)) {
          continue;
        }
        const collides = placedInSpace.some(
          (other) => other.zOffsetM === 0 && rectsOverlap(box, assetAabb(other), 0.06)
        );
        if (collides) continue;

        placedInSpace.push(candidate);
        placed = true;
        break;
      }

      if (!placed && slot.required) {
        issues.push({
          id: `plc_${floor.id}_${space.id}_${slot.assetId}`,
          severity: "warning",
          kind: "placement",
          code: "ROOM_TOO_SMALL_FOR_ASSET",
          message: `Skipped "${finalMeta.name}" in "${space.name}" (${widthM.toFixed(1)}×${depthM.toFixed(1)} m) to preserve doorway and wall clearance.`,
          floorId: floor.id,
          entityId: space.id,
        });
      }
    });

    assets.push(...placedInSpace);
  }

  // Append any manually added assets for this floor.
  if (overrides?.added) {
    for (const custom of overrides.added) {
      if (custom.floorId === floor.id && !removedSet.has(custom.id)) {
        assets.push(custom);
      }
    }
  }

  return { assets, issues };
}
