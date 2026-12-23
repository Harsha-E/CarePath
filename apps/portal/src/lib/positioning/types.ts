/**
 * Unified Multimodal Positioning Contract (Portal-Owned Integration Layer)
 *
 * Single normalized PositionEstimate consumed by the portal UI.
 * Extends CarePath's canonical `contracts/ts/index.ts` types without modifying
 * teammate-owned `contracts/`, `carepath/cp1/`, or `carepath/cp2/`.
 */

import type { PositionSource } from "../../../../../contracts/ts/index.ts";

export type PositioningMode =
  | "qr_only"
  | "qr_pdr"
  | "qr_pdr_vio"
  | "room_sign_assisted"
  | "lost";

export type VisualTrackingStatus =
  | "unavailable"
  | "initializing"
  | "tracking"
  | "low_confidence"
  | "lost"
  | "low_light";

export type SensorStatus =
  | "active"
  | "partial"
  | "permission_denied"
  | "unavailable";

export type FloorTransitionStatus =
  | "stable"
  | "candidate"
  | "awaiting_confirmation"
  | "confirmed";

export type MapMatchingStatus =
  | "inside_walkable"
  | "clamped_to_corridor"
  | "rejected_wall_jump"
  | "unconstrained_no_floor";

export interface SourceContributions {
  qrWeight: number;
  pdrWeight: number;
  vioWeight: number;
  roomSignWeight: number;
}

export type PositioningSessionLifecycle = "idle" | "running" | "paused" | "disposed";

export interface UnifiedPositionEstimate {
  sessionId: string;
  lifecycleState: PositioningSessionLifecycle;
  facilityId: string;
  publishedBundleVersion: string;
  floorId: string | null;
  /** Raw fused position before floor-plan constraint (facility meters). */
  rawX: number | null;
  rawY: number | null;
  /** Map-matched position constrained to plausible walkable space (facility meters). */
  x: number | null;
  y: number | null;
  zM: number | null;
  headingDeg: number | null;
  headingReference: "facility" | "true_north" | "relative";
  /** 1-sigma horizontal position uncertainty radius (meters, derived from covariance3x3). */
  positionUncertaintyM: number;
  /** 1-sigma heading uncertainty (degrees, derived from covariance3x3). */
  headingUncertaintyDeg: number;
  /**
   * Row-major 3x3 state covariance matrix for [x (m), y (m), heading (rad)]:
   * [xx, xy, xh, yx, yy, yh, hx, hy, hh]
   */
  covariance3x3: [number, number, number, number, number, number, number, number, number];
  confidence: number;
  source: PositionSource;
  positioningMode: PositioningMode;
  sourceContributions: SourceContributions;
  lastTrustedAnchorId: string | null;
  visualTrackingStatus: VisualTrackingStatus;
  sensorStatus: SensorStatus;
  floorTransitionStatus: FloorTransitionStatus;
  /** Populated when a floor transition candidate is waiting for confirmation. */
  candidateFloorId: string | null;
  mapMatchingStatus: MapMatchingStatus;
  timestampMs: number;
}
