import type { PositionEstimate } from "../contracts/reexports.ts";

/**
 * Internal module lifecycle states (Section 10 of engineering specification).
 * Mapped explicitly onto the canonical 5-value `PositionEstimate["status"]`
 * wire enum so shared contracts remain untouched.
 */
export type PositioningLifecycleState =
  | "UNINITIALIZED"
  | "WAITING_FOR_PERMISSION"
  | "WAITING_FOR_QR"
  | "TRACKING"
  | "LOW_CONFIDENCE"
  | "RELOCALIZATION_REQUIRED"
  | "SENSOR_UNAVAILABLE"
  | "POSITION_LOST"
  | "FLOOR_TRANSITION"
  | "VERSION_MISMATCH";

export type ContractPositionStatus = PositionEstimate["status"];

export function mapLifecycleToContractStatus(
  state: PositioningLifecycleState
): ContractPositionStatus {
  switch (state) {
    case "TRACKING":
      return "tracking";
    case "LOW_CONFIDENCE":
    case "RELOCALIZATION_REQUIRED":
      return "low_confidence";
    case "FLOOR_TRANSITION":
      return "floor_transition";
    case "VERSION_MISMATCH":
      return "version_mismatch";
    case "UNINITIALIZED":
    case "WAITING_FOR_PERMISSION":
    case "WAITING_FOR_QR":
    case "SENSOR_UNAVAILABLE":
    case "POSITION_LOST":
      return "lost";
  }
}

/**
 * Diagnostic-only payload kept strictly separate from `PositionEstimate`
 * (because `position_estimate.schema.json` enforces `additionalProperties: false`).
 */
export interface PositioningDiagnostics {
  lifecycleState: PositioningLifecycleState;
  stepCount: number;
  distanceSinceAnchorM: number | null;
  timeSinceAnchorSec: number | null;
  relocalizationReason: string | null;
  lastQrCorrectionResidualM: number | null;
  lastAcceptedAnchorId: string | null;
  dataSourceMode: "mock_fixture" | "live_bundle" | "none";
}
