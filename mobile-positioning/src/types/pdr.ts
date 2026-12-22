import type {
  Bounds2D,
  PositionEstimate,
  PositionSource,
} from "../contracts/reexports.ts";
import type {
  HeadingReference,
  MagneticFieldCheck,
  MagneticHealth,
} from "./heading.ts";
import type { PositioningLifecycleState } from "./lifecycle.ts";
import type { SensorStreamHealth } from "./sensors.ts";
import type { WalkingState } from "./steps.ts";

/** Symmetric 3x3 covariance matrix for error state [dx (m), dy (m), dtheta_bias (rad)]. */
export type Matrix3 = [
  [number, number, number],
  [number, number, number],
  [number, number, number],
];

export interface PoseInitParams {
  facilityId: string;
  versionId: string;
  buildingId: string;
  floorId: string;
  x: number;
  y: number;
  zM: number;
  headingDeg: number;
  headingReference: HeadingReference;
  accuracyRadiusM: number;
  headingAccuracyDeg: number;
  source: PositionSource;
  /** Optional anchor ID (always null for manual_pin; used by Phase 5 QR). */
  lastAnchorId?: string | null;
  /** Optional floor bounds (m) for DriftMonitor out-of-bounds checks. */
  floorBoundsM?: Bounds2D | null;
  /** Monotonic timestamp (ms) at initialization. */
  timestampMonotonicMs?: number;
  /** Unix epoch UTC integer ms at initialization. */
  timestampUtcMs?: number;
}

export interface InternalPoseState {
  facilityId: string;
  versionId: string;
  buildingId: string;
  floorId: string;
  /** Internal float64 East coordinate (m). */
  x: number;
  /** Internal float64 North coordinate (m). */
  y: number;
  /** Floor datum elevation (m) — never derived from accelerometer. */
  zM: number;
  headingDeg: number;
  headingReference: HeadingReference;
  source: PositionSource;
  initializedSource: PositionSource;
  lastAnchorId: string | null;
  floorBoundsM: Bounds2D | null;
  initializedAtMonoMs: number;
  initializedAtUtcMs: number;
  initialAccuracyRadiusM: number;
  initialHeadingAccuracyDeg: number;
}

export interface SensorFusionConfig {
  /** Step quality threshold below which uncertainty inflation applies. */
  lowQualityThreshold?: number;
  /** Multiplicative sigma factor for irregular walking state. */
  irregularWalkMultiplier?: number;
  /** Multiplicative sigma factor when step quality < lowQualityThreshold. */
  lowQualityMultiplier?: number;
  /** Multiplicative heading sigma factor during device reorientation. */
  reorientationMultiplier?: number;
  /** Multiplicative heading sigma factor when magnetometer check is unavailable. */
  magUnavailableMultiplier?: number;
  /** Multiplicative heading sigma factor when magnetic field/compass is disturbed. */
  magDisturbedMultiplier?: number;
  /** Extra independent step-heading noise sigma (deg) per step. */
  baseStepHeadingNoiseDeg?: number;
  /** Persistent heading-bias random-walk sigma (deg) per step. */
  baseBiasProcessNoiseDeg?: number;
  /** Min/max plausible step length (m) accepted for propagation. */
  minPlausibleStepM?: number;
  maxPlausibleStepM?: number;
  /** Max allowed age (ms) between step timestamp and heading timestamp. */
  maxHeadingAgeMs?: number;
}

export interface FusedMotionIncrement {
  accepted: true;
  stepLengthM: number;
  stepLengthSigmaM: number;
  headingDeg: number;
  headingReference: HeadingReference;
  headingAccuracyDeg: number;
  /** Independent per-step heading noise sigma (rad). */
  stepHeadingNoiseRad: number;
  /** Persistent heading-bias random-walk sigma per step (rad). */
  biasProcessNoiseRad: number;
  source: Extract<PositionSource, "pdr" | "pdr_fused">;
  stepQuality: number;
  walkingState: WalkingState;
  magneticHealth: MagneticHealth;
  magneticFieldCheck: MagneticFieldCheck;
  deviceReorientationFlag: boolean;
  warnings: string[];
  timestampMonotonicMs: number;
  timestampUtcMs: number;
}

export interface RejectedMotionIncrement {
  accepted: false;
  reason: string;
}

export type FusionDecision = FusedMotionIncrement | RejectedMotionIncrement;

export interface ConfidenceConfig {
  /** 2D circular 95% confidence multiplier (Rayleigh quantile sqrt(-2 ln 0.05) ≈ 2.4477). */
  k95?: number;
  /** Exponential decay scale (m) mapping accuracy_radius_m to confidence in [0, 1]. */
  confidenceScaleM?: number;
  /** Factor applied when magnetic field validation is unavailable. */
  magUnavailableHealthFactor?: number;
  /** Factor applied when magnetic health or field check is disturbed. */
  magDisturbedHealthFactor?: number;
  /** Factor applied when device reorientation flag is active. */
  reorientationHealthFactor?: number;
  /** Factor applied when sensor stream is interrupted. */
  interruptedHealthFactor?: number;
  /** Factor applied during irregular walking. */
  irregularHealthFactor?: number;
  /** Floor heading-bias sigma (rad) so persistent correlation never collapses to 0. */
  minBiasSigmaRad?: number;
}

export interface DriftThresholds {
  lowConfidenceRadiusM?: number;
  relocalizationRadiusM?: number;
  lostRadiusM?: number;
  maxDistanceSinceResetM?: number;
  maxElapsedSinceResetSec?: number;
  maxStreamOutageSec?: number;
  maxMagneticDisturbanceSec?: number;
  boundsMarginM?: number;
}

export interface DriftSnapshot {
  lifecycleState: PositioningLifecycleState;
  distanceSinceResetM: number;
  timeSinceResetSec: number;
  interruptionDurationSec: number;
  interruptionCount: number;
  magneticDisturbanceDurationSec: number;
  outOfBounds: boolean;
  driftWarning: string | null;
  relocalizationReason: string | null;
}

export interface TrajectoryPoint {
  x: number;
  y: number;
  timestampUtcMs: number;
}

export interface Phase4Diagnostics {
  lifecycleState: PositioningLifecycleState;
  isInitialized: boolean;
  initializedSource: PositionSource | null;
  activeSource: PositionSource;
  facilityId: string;
  versionId: string;
  buildingId: string | null;
  floorId: string | null;
  xRoundedM: number | null;
  yRoundedM: number | null;
  zM: number | null;
  walkingHeadingDeg: number | null;
  headingReference: HeadingReference;
  headingAccuracyDeg: number | null;
  stepCount: number;
  cadenceStepsPerMin: number;
  lastStepQuality: number | null;
  accuracyRadiusM: number;
  confidence: number;
  covariance: Matrix3 | null;
  biasSigmaDeg: number | null;
  largestEigenvalueM2: number | null;
  magneticHealth: MagneticHealth;
  magneticFieldCheck: MagneticFieldCheck;
  sensorHealth: SensorStreamHealth;
  deviceReorientationFlag: boolean;
  distanceSinceResetM: number;
  timeSinceResetSec: number;
  interruptionDurationSec: number;
  interruptionCount: number;
  magneticDisturbanceDurationSec: number;
  outOfBounds: boolean;
  driftWarning: string | null;
  relocalizationReason: string | null;
  lastFusionRejectionReason: string | null;
  /** Bounded in-memory ring buffer (max 60 points) — cleared on Reset/Stop. */
  trajectory: TrajectoryPoint[];
  updatedAtUtcMs: number;
}

export interface PositioningPipelineSnapshot {
  estimate: PositionEstimate;
  diagnostics: Phase4Diagnostics;
}
