/**
 * Visual Room-Number Sign Relocalization Adapter
 *
 * Pattern inspired by open-source ARCore + on-device OCR campus wayfinders
 * (e.g. Oscheibe/ARIndoorNav & Google ML Kit Text Recognition workflows):
 * When the camera spots nearby room plaques (e.g. "601", "602", "716", "619(A)", "805"),
 * this module extracts canonical room codes and matches them strictly against the
 * loaded FacilityModel to provide soft position calibration OR detect that the
 * user is actually on a different floor than their last QR anchor!
 *
 * Safety rules:
 * - Never invents a room not present in `facility`.
 * - Never silently jumps across floors — flags `crossFloorMismatch` so the
 *   FloorTransitionMachine can ask the user to confirm.
 * - Treated as soft visual evidence (lower confidence than a verified QR anchor).
 */

import type { FacilityModel, Floor, Space } from "../../../../../contracts/ts/index.ts";

export type RoomSignObservationKind = "metric_sign_pose" | "room_landmark_only";

export interface RoomSignMatch {
  detectedText: string;
  normalizedCode: string;
  facilityId: string;
  bundleVersionId: string;
  bundleCompatible: boolean;
  floorId: string;
  floorLabel: string;
  space: Space;
  /**
   * "room_landmark_only" when camera pose or verified sign location is missing
   * (caller must NOT treat this as an exact coordinate reset!).
   * "metric_sign_pose" only when verified + bundle compatible + valid camera pose.
   */
  observationKind: RoomSignObservationKind;
  /** Metric coordinates populated ONLY for "metric_sign_pose" or explicit soft doorway hint. */
  x: number | null;
  y: number | null;
  zM: number;
  /** Ambiguity count if multiple spaces share the same room code across the facility. */
  ambiguousMatches: number;
  confidence: number;
  crossFloorMismatch: boolean;
}

const ROOM_CODE_REGEX = /\b(\d{3}(?:\s*\([A-Za-z]\))?)(?![A-Za-z0-9])/g;

function normalizeCode(code: string): string {
  return code.replace(/\s+/g, "").toUpperCase();
}

/** Extract candidate room number tokens (e.g. "601", "619(A)", "716", "805") from OCR text. */
export function extractRoomCodesFromText(rawText: string): string[] {
  if (!rawText) return [];
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  ROOM_CODE_REGEX.lastIndex = 0;
  while ((m = ROOM_CODE_REGEX.exec(rawText)) !== null) {
    if (m[1]) found.add(normalizeCode(m[1]));
  }
  return Array.from(found);
}

/**
 * Match OCR text against real room plaques in the active FacilityModel.
 * Requires verified sign location + compatible bundle + valid camera pose to
 * emit "metric_sign_pose"; otherwise returns "room_landmark_only" with null (x,y).
 */
export function matchRoomSignsFromOcr(params: {
  facility: FacilityModel;
  rawOcrText: string;
  currentFloorId: string | null;
  expectedBundleVersionId?: string;
  hasValidCameraPose?: boolean;
  ocrConfidence?: number;
}): RoomSignMatch[] {
  const {
    facility,
    rawOcrText,
    currentFloorId,
    expectedBundleVersionId,
    hasValidCameraPose = false,
    ocrConfidence = 0.72,
  } = params;
  const codes = extractRoomCodesFromText(rawOcrText);
  if (codes.length === 0) return [];

  const bundleCompatible =
    !expectedBundleVersionId || facility.version_id === expectedBundleVersionId;
  const matches: RoomSignMatch[] = [];
  const allFloors: Floor[] = facility.buildings.flatMap((b) => b.floors);

  for (const code of codes) {
    const hits: Array<{ flr: Floor; sp: Space }> = [];
    for (const flr of allFloors) {
      for (const sp of flr.spaces) {
        const spCode = sp.room_code ? normalizeCode(sp.room_code) : null;
        if (spCode === code) hits.push({ flr, sp });
      }
    }
    if (hits.length === 0) continue;

    // Prefer same-floor match when multiple rooms share a code
    const sameFloorHit = currentFloorId ? hits.find((h) => h.flr.id === currentFloorId) : undefined;
    const chosen = sameFloorHit ?? hits[0];
    const { flr, sp } = chosen;
    const isSameFloor = currentFloorId ? flr.id === currentFloorId : true;
    const signVerified = sp.provenance.status === "verified";
    const isMetricPose = Boolean(bundleCompatible && signVerified && hasValidCameraPose && hits.length === 1);

    // Only emit metric doorway coordinates when strictly verified + posed + unambiguous
    const door = isMetricPose ? flr.openings.find((o) => o.connects_space_ids.includes(sp.id)) : undefined;
    const px = isMetricPose ? (door ? door.center[0] : sp.label_point[0]) : null;
    const py = isMetricPose ? (door ? door.center[1] : sp.label_point[1]) : null;

    const ambiguityPenalty = hits.length > 1 ? 0.65 : 1.0;
    const conf = Number(
      Math.max(
        0.15,
        Math.min(0.85, ocrConfidence * (isSameFloor ? 1.0 : 0.85) * ambiguityPenalty * (bundleCompatible ? 1.0 : 0.5))
      ).toFixed(2)
    );

    matches.push({
      detectedText: rawOcrText,
      normalizedCode: code,
      facilityId: facility.facility_id,
      bundleVersionId: facility.version_id,
      bundleCompatible,
      floorId: flr.id,
      floorLabel: flr.floor_label,
      space: sp,
      observationKind: isMetricPose ? "metric_sign_pose" : "room_landmark_only",
      x: px,
      y: py,
      zM: flr.elevation_m,
      ambiguousMatches: hits.length,
      confidence: conf,
      crossFloorMismatch: Boolean(currentFloorId && !isSameFloor),
    });
  }

  return matches;
}
