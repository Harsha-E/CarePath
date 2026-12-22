/**
 * Typed error codes for CarePath CP-1: Bundle Consumer & QR Relocalization.
 */

export type CarePathErrorCode =
  | "BUNDLE_FETCH_FAILED"
  | "INVALID_MANIFEST"
  | "PATH_TRAVERSAL_BLOCKED"
  | "SIZE_MISMATCH"
  | "HASH_MISMATCH"
  | "INVALID_JSON"
  | "SCHEMA_VERSION_UNSUPPORTED"
  | "CLIENT_VERSION_TOO_OLD"
  | "BUNDLE_IDENTITY_MISMATCH"
  | "QR_PAYLOAD_INVALID"
  | "QR_VERSION_UNSUPPORTED"
  | "ANCHOR_NOT_FOUND"
  | "ANCHOR_UNVERIFIED"
  | "ANCHOR_NODE_MISSING"
  | "FACILITY_MISMATCH"
  | "NO_ACTIVE_BUNDLE"
  | "INVALID_POSITION_ESTIMATE";

export class CarePathError extends Error {
  readonly code: CarePathErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: CarePathErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(`[${code}] ${message}`);
    this.name = "CarePathError";
    this.code = code;
    this.details = details;
  }
}
