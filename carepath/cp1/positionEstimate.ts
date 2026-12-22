/**
 * Canonical PositionEstimate builders and runtime validator
 * aligned strictly with contracts/v1/position_estimate.schema.json.
 */

import {
  SCHEMA_VERSION,
  visitorHeadingFromQrAnchor,
  type PositionEstimate,
  type PositionSource,
} from "../../contracts/ts/index.ts";
import type { AnchorVersionMismatch, ResolvedAnchor } from "./anchorResolver.ts";
import { CarePathError } from "./errors.ts";

const VALID_SOURCES = new Set<PositionSource>([
  "qr_anchor",
  "pdr",
  "pdr_fused",
  "manual_pin",
  "unknown",
]);
const VALID_STATUSES = new Set<PositionEstimate["status"]>([
  "tracking",
  "low_confidence",
  "lost",
  "floor_transition",
  "version_mismatch",
]);
const VALID_HEADING_REFS = new Set(["facility", "true_north", "relative"]);

export interface EstimateOptions {
  sequence?: number;
  timestampMs?: number;
  accuracyRadiusM?: number;
  headingAccuracyDeg?: number;
}

/**
 * Runtime structural & enum validation mirroring contracts/v1/position_estimate.schema.json.
 */
export function assertValidPositionEstimate(estimate: PositionEstimate): PositionEstimate {
  if (estimate.schema_version !== SCHEMA_VERSION) {
    throw new CarePathError(
      "INVALID_POSITION_ESTIMATE",
      `Invalid schema_version '${String(estimate.schema_version)}'`
    );
  }
  if (!VALID_SOURCES.has(estimate.source)) {
    throw new CarePathError(
      "INVALID_POSITION_ESTIMATE",
      `Invalid source '${String(estimate.source)}'`
    );
  }
  if (!VALID_STATUSES.has(estimate.status)) {
    throw new CarePathError(
      "INVALID_POSITION_ESTIMATE",
      `Invalid status '${String(estimate.status)}'`
    );
  }
  if (
    estimate.heading_reference !== undefined &&
    !VALID_HEADING_REFS.has(estimate.heading_reference)
  ) {
    throw new CarePathError(
      "INVALID_POSITION_ESTIMATE",
      `Invalid heading_reference '${String(estimate.heading_reference)}'`
    );
  }
  if (
    typeof estimate.accuracy_radius_m !== "number" ||
    !Number.isFinite(estimate.accuracy_radius_m) ||
    estimate.accuracy_radius_m < 0
  ) {
    throw new CarePathError("INVALID_POSITION_ESTIMATE", "accuracy_radius_m must be >= 0");
  }
  if (
    typeof estimate.confidence !== "number" ||
    !Number.isFinite(estimate.confidence) ||
    estimate.confidence < 0 ||
    estimate.confidence > 1
  ) {
    throw new CarePathError("INVALID_POSITION_ESTIMATE", "confidence must be in [0, 1]");
  }
  if (
    estimate.heading_deg !== null &&
    (typeof estimate.heading_deg !== "number" ||
      estimate.heading_deg < 0 ||
      estimate.heading_deg >= 360)
  ) {
    throw new CarePathError(
      "INVALID_POSITION_ESTIMATE",
      "heading_deg must be null or in [0, 360)"
    );
  }
  if (
    estimate.heading_accuracy_deg !== null &&
    (typeof estimate.heading_accuracy_deg !== "number" ||
      estimate.heading_accuracy_deg < 0 ||
      estimate.heading_accuracy_deg > 180)
  ) {
    throw new CarePathError(
      "INVALID_POSITION_ESTIMATE",
      "heading_accuracy_deg must be null or in [0, 180]"
    );
  }
  if (
    !Number.isInteger(estimate.timestamp_ms) ||
    estimate.timestamp_ms < 0
  ) {
    throw new CarePathError("INVALID_POSITION_ESTIMATE", "timestamp_ms must be integer >= 0");
  }
  if (
    estimate.sequence !== undefined &&
    (!Number.isInteger(estimate.sequence) || estimate.sequence < 0)
  ) {
    throw new CarePathError("INVALID_POSITION_ESTIMATE", "sequence must be integer >= 0");
  }

  // Conditional schema rule: tracking / low_confidence require non-null building_id, floor_id, x, y.
  if (estimate.status === "tracking" || estimate.status === "low_confidence") {
    if (
      typeof estimate.building_id !== "string" ||
      typeof estimate.floor_id !== "string" ||
      typeof estimate.x !== "number" ||
      typeof estimate.y !== "number"
    ) {
      throw new CarePathError(
        "INVALID_POSITION_ESTIMATE",
        `Status '${estimate.status}' requires non-null building_id, floor_id, x, and y`
      );
    }
  }

  return estimate;
}

/**
 * Build a PositionEstimate from a verified resolved QR anchor.
 * QR anchor facing_heading_deg is defined in the local facility coordinate frame,
 * so heading_deg is preserved independently of building.north_offset_verified
 * (which governs compass-to-facility alignment via trueHeadingToFacility()).
 */
export function buildQrAnchorEstimate(
  facilityId: string,
  versionId: string,
  resolved: ResolvedAnchor,
  options: EstimateOptions = {}
): PositionEstimate {
  const { anchor } = resolved;

  const estimate: PositionEstimate = {
    schema_version: SCHEMA_VERSION,
    facility_id: facilityId,
    version_id: versionId,
    building_id: anchor.building_id,
    floor_id: anchor.floor_id,
    x: anchor.position.x,
    y: anchor.position.y,
    z_m: anchor.position.z_m,
    heading_deg: visitorHeadingFromQrAnchor(anchor.facing_heading_deg),
    heading_reference: "facility",
    accuracy_radius_m: options.accuracyRadiusM ?? 0.5,
    heading_accuracy_deg: options.headingAccuracyDeg ?? 10,
    confidence: 1.0,
    source: "qr_anchor",
    last_anchor_id: anchor.id,
    ...(options.sequence !== undefined ? { sequence: options.sequence } : {}),
    timestamp_ms: options.timestampMs ?? Date.now(),
    status: "tracking",
  };

  return assertValidPositionEstimate(estimate);
}

/**
 * Build a version_mismatch PositionEstimate when a scanned QR belongs to a different bundle version.
 * Coordinates are deliberately nulled so stale geometry is never silently reused.
 */
export function buildVersionMismatchEstimate(
  facilityId: string,
  activeVersionId: string,
  mismatch: AnchorVersionMismatch,
  options: EstimateOptions = {}
): PositionEstimate {
  const estimate: PositionEstimate = {
    schema_version: SCHEMA_VERSION,
    facility_id: facilityId,
    version_id: activeVersionId,
    building_id: null,
    floor_id: null,
    x: null,
    y: null,
    z_m: null,
    heading_deg: null,
    heading_reference: "facility",
    accuracy_radius_m: 0,
    heading_accuracy_deg: null,
    confidence: 0,
    source: "qr_anchor",
    last_anchor_id: mismatch.scannedAnchorId,
    ...(options.sequence !== undefined ? { sequence: options.sequence } : {}),
    timestamp_ms: options.timestampMs ?? Date.now(),
    status: "version_mismatch",
  };

  return assertValidPositionEstimate(estimate);
}

/**
 * Build a lost PositionEstimate when localization is unavailable or unrecoverable.
 */
export function buildLostEstimate(
  facilityId: string,
  versionId: string,
  lastAnchorId: string | null = null,
  options: EstimateOptions = {}
): PositionEstimate {
  const estimate: PositionEstimate = {
    schema_version: SCHEMA_VERSION,
    facility_id: facilityId,
    version_id: versionId,
    building_id: null,
    floor_id: null,
    x: null,
    y: null,
    z_m: null,
    heading_deg: null,
    accuracy_radius_m: 0,
    heading_accuracy_deg: null,
    confidence: 0,
    source: "unknown",
    last_anchor_id: lastAnchorId,
    ...(options.sequence !== undefined ? { sequence: options.sequence } : {}),
    timestamp_ms: options.timestampMs ?? Date.now(),
    status: "lost",
  };

  return assertValidPositionEstimate(estimate);
}
