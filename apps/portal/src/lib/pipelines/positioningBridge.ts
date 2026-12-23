/**
 * Portal Positioning Integration Adapter (Read-Only Bridge to CP-1 & CP-2)
 *
 * Does NOT modify teammate-owned `carepath/cp1/` or `carepath/cp2/`.
 * Provides a single normalized estimate contract for the portal UI.
 *
 * HONEST CAPABILITY CONTRACT:
 * - CP-1 (`carepath/cp1/`): Authoritative QR parsing, bundle integrity check,
 *   exact anchor resolution, and PositionEstimate construction.
 * - CP-2 (`carepath/cp2/`): Authoritative heading fusion & frame alignment ONLY.
 *   CP-2 does NOT export PDR step displacement — step displacement remains
 *   explicitly labelled as relative uncalibrated PDR until integrated.
 */

import type { QrAnchor, QrAnchorCollection } from "../../../../../contracts/ts/index.ts";
import {
  convertQrFacingToVisitorHeading,
  convertTrueToFacilityHeading,
} from "../../../../../carepath/cp2/angles.ts";

export type PortalPositionSource =
  | "qr_relocalization"
  | "pdr_displacement"
  | "heading_only"
  | "floor_transition_confirmed"
  | "lost"
  | "version_mismatch";

export interface PortalPositionEstimate {
  facilityId: string;
  bundleVersionId: string;
  floorId: string | null;
  x: number | null;
  y: number | null;
  zM: number | null;
  headingDeg: number | null;
  headingReference: "facility" | "true_north" | "relative";
  accuracyRadiusM: number;
  confidence: number;
  source: PortalPositionSource;
  anchorId: string | null;
  valid: boolean;
  reason: string;
  timestampIso: string;
}

export interface QrResolutionOutcome {
  ok: boolean;
  anchor: QrAnchor | null;
  estimate: PortalPositionEstimate;
}

/**
 * Strict fail-closed QR anchor lookup for the portal visitor view.
 * NEVER falls back to `anchors[0]` on an unknown, mismatched, or unverified QR.
 */
export function resolvePortalQrAnchor(params: {
  facilityId: string;
  bundleVersionId: string;
  qrAnchors: QrAnchorCollection;
  scannedCode: string | null | undefined;
  allowUnverifiedInStudio?: boolean;
}): QrResolutionOutcome {
  const { facilityId, bundleVersionId, qrAnchors, scannedCode, allowUnverifiedInStudio } = params;
  const now = new Date().toISOString();

  const fail = (source: PortalPositionSource, reason: string): QrResolutionOutcome => ({
    ok: false,
    anchor: null,
    estimate: {
      facilityId,
      bundleVersionId,
      floorId: null,
      x: null,
      y: null,
      zM: null,
      headingDeg: null,
      headingReference: "facility",
      accuracyRadiusM: 999,
      confidence: 0,
      source,
      anchorId: null,
      valid: false,
      reason,
      timestampIso: now,
    },
  });

  if (!scannedCode || !scannedCode.trim()) {
    return fail("lost", "NO_QR_CODE_PROVIDED");
  }
  if (qrAnchors.facility_id !== facilityId) {
    return fail("version_mismatch", "QR_COLLECTION_FACILITY_MISMATCH");
  }
  if (qrAnchors.version_id !== bundleVersionId) {
    return fail("version_mismatch", "QR_BUNDLE_VERSION_MISMATCH");
  }

  // Recognized legacy short-code aliases for already-printed GVP stickers only
  // (never falls back to anchors[0] for arbitrary/unknown codes).
  const GVP_SHORT_CODE_ALIASES: Record<string, string> = {
    "bsr-g-qr": "gvp-g-ent",
    "bsr-1-qr": "gvp-1-stw",
    "bsr-2-qr": "gvp-2-ste",
  };
  const rawNeedle = scannedCode.trim().toLowerCase();
  const needle =
    facilityId === "fac_bsr_block" || facilityId === "proj_bsr_block"
      ? GVP_SHORT_CODE_ALIASES[rawNeedle] ?? rawNeedle
      : rawNeedle;
  const exact = qrAnchors.anchors.find(
    (a) => a.short_code.toLowerCase() === needle || a.id.toLowerCase() === needle
  );
  if (!exact) {
    return fail("lost", "UNKNOWN_QR_ANCHOR");
  }
  if (exact.qr_payload.fac !== facilityId) {
    return fail("version_mismatch", "QR_PAYLOAD_FACILITY_MISMATCH");
  }
  if (exact.qr_payload.ver !== bundleVersionId) {
    return fail("version_mismatch", "STALE_QR_BUNDLE_VERSION");
  }
  if (!exact.verified && !allowUnverifiedInStudio) {
    return fail("lost", "QR_ANCHOR_UNVERIFIED");
  }

  const visitorHeading = convertQrFacingToVisitorHeading(exact.facing_heading_deg);
  return {
    ok: true,
    anchor: exact,
    estimate: {
      facilityId,
      bundleVersionId,
      floorId: exact.floor_id,
      x: exact.position.x,
      y: exact.position.y,
      zM: exact.position.z_m,
      headingDeg: visitorHeading,
      headingReference: "facility",
      accuracyRadiusM: exact.verified ? 1.0 : 3.5,
      confidence: exact.verified ? 0.92 : 0.4,
      source: "qr_relocalization",
      anchorId: exact.id,
      valid: exact.verified,
      reason: exact.verified ? "QR_ANCHOR_VERIFIED" : "STUDIO_UNVERIFIED_QR",
      timestampIso: now,
    },
  };
}

/** Converts a device True-North compass reading using CP-2's canonical helper. */
export function convertCompassToFacilityHeading(
  trueCompassHeadingDeg: number,
  trueNorthOffsetDeg: number
): number {
  return convertTrueToFacilityHeading(trueCompassHeadingDeg, trueNorthOffsetDeg);
}
