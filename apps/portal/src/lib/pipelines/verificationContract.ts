/**
 * Entity-Level Physical Verification Contract
 *
 * Replaces unattested boolean `verified: true` flags with traceable per-entity
 * verification records bound to a deterministic geometry hash.
 * Legacy boolean `verified: true` values without a matching current record are
 * strictly treated as UNATTESTED.
 */

export type VerifiableEntityKind =
  | "space"
  | "opening"
  | "corridor"
  | "staircase"
  | "elevator"
  | "qr_anchor";

export type VerificationMethod =
  | "on_site_inspection"
  | "tape_measure"
  | "qr_live_scan"
  | "photo_evidence";

export interface EntityVerificationRecord {
  entity_kind: VerifiableEntityKind;
  entity_id: string;
  floor_id: string;
  verifier_uid: string;
  verifier_email: string;
  verified_at: string; // ISO-8601 UTC
  method: VerificationMethod;
  checklist: Record<string, boolean | number | string>;
  evidence_ref: string | null;
  geometry_hash: string;
}

export const MIN_WHEELCHAIR_CLEAR_WIDTH_M = 0.85;
export const MIN_STRETCHER_CLEAR_WIDTH_M = 1.2;

/** Deterministic FNV-1a 64-bit-style hex hash (browser & Node safe, zero deps). */
export function computeEntityGeometryHash(payload: unknown): string {
  const canonical = JSON.stringify(payload, (_, value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(value as Record<string, unknown>).sort()) {
        sorted[k] = (value as Record<string, unknown>)[k];
      }
      return sorted;
    }
    return value;
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i += 1) {
    const c = canonical.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export interface VerificationCheckResult {
  attested: boolean;
  reason: string;
}

/**
 * Checks whether an entity holds a valid, current physical verification record.
 * Legacy boolean `verified: true` without a matching record ALWAYS fails closed.
 */
export function checkEntityVerification(
  entityKind: VerifiableEntityKind,
  entityId: string,
  currentGeometry: unknown,
  records: ReadonlyArray<EntityVerificationRecord> | undefined
): VerificationCheckResult {
  if (!records || records.length === 0) {
    return { attested: false, reason: "UNATTESTED_LEGACY_BOOLEAN" };
  }
  const latest = records
    .filter((r) => r.entity_kind === entityKind && r.entity_id === entityId)
    .sort((a, b) => b.verified_at.localeCompare(a.verified_at))[0];

  if (!latest) {
    return { attested: false, reason: "NO_VERIFICATION_RECORD" };
  }
  if (!latest.verifier_uid || !latest.verified_at) {
    return { attested: false, reason: "INCOMPLETE_VERIFIER_METADATA" };
  }
  const expectedHash = computeEntityGeometryHash(currentGeometry);
  if (latest.geometry_hash !== expectedHash) {
    return { attested: false, reason: "GEOMETRY_MODIFIED_AFTER_VERIFICATION" };
  }
  return { attested: true, reason: "ATTESTED_CURRENT" };
}

/** Enforces minimum clear widths for accessibility claims. */
export function validateAccessibilityClearWidth(params: {
  clearWidthM: number | null | undefined;
  wheelchairAccessible: boolean;
  stretcherAccessible: boolean;
}): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const w = params.clearWidthM;
  if (params.wheelchairAccessible) {
    if (w === null || w === undefined || !Number.isFinite(w)) {
      errors.push("Wheelchair accessibility requires a measured clear_width_m.");
    } else if (w < MIN_WHEELCHAIR_CLEAR_WIDTH_M) {
      errors.push(
        `clear_width_m (${w.toFixed(2)} m) is below minimum wheelchair width (${MIN_WHEELCHAIR_CLEAR_WIDTH_M.toFixed(2)} m).`
      );
    }
  }
  if (params.stretcherAccessible) {
    if (w === null || w === undefined || !Number.isFinite(w)) {
      errors.push("Stretcher accessibility requires a measured clear_width_m.");
    } else if (w < MIN_STRETCHER_CLEAR_WIDTH_M) {
      errors.push(
        `clear_width_m (${w.toFixed(2)} m) is below minimum stretcher width (${MIN_STRETCHER_CLEAR_WIDTH_M.toFixed(2)} m).`
      );
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Create a new record bound strictly to the current entity geometry hash. */
export function createEntityVerificationRecord(params: {
  entityKind: VerifiableEntityKind;
  entityId: string;
  floorId: string;
  verifierUid: string;
  verifierEmail: string;
  method: VerificationMethod;
  checklist: Record<string, boolean | number | string>;
  evidenceRef?: string | null;
  currentGeometry: unknown;
  nowIso?: string;
}): EntityVerificationRecord {
  return {
    entity_kind: params.entityKind,
    entity_id: params.entityId,
    floor_id: params.floorId,
    verifier_uid: params.verifierUid,
    verifier_email: params.verifierEmail,
    verified_at: params.nowIso ?? new Date().toISOString(),
    method: params.method,
    checklist: params.checklist,
    evidence_ref: params.evidenceRef ?? null,
    geometry_hash: computeEntityGeometryHash(params.currentGeometry),
  };
}
