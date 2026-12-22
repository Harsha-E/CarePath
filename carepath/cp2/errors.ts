/**
 * Explicit error types for CarePath CP-2.
 */

export type CarePathCp2ErrorCode =
  | "SENSOR_PERMISSION_DENIED"
  | "SENSOR_UNAVAILABLE"
  | "BRIDGE_DISCONNECTED"
  | "INVALID_PAYLOAD"
  | "UNSUPPORTED_BRIDGE_VERSION"
  | "INVALID_QR_PRIOR"
  | "QR_PRIOR_BUILDING_MISMATCH"
  | "QR_PRIOR_STALE"
  | "QR_PRIOR_FUTURE_TIMESTAMP"
  | "FRAME_MISMATCH"
  | "INVALID_CONFIG";

export class CarePathCp2Error extends Error {
  readonly code: CarePathCp2ErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: CarePathCp2ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "CarePathCp2Error";
    this.code = code;
    this.details = details;
  }
}
