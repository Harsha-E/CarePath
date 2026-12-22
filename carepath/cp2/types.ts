/**
 * CarePath CP-2 canonical types (v3.1 — Hybrid Runtime).
 * Platform-independent pure TypeScript. Emits HeadingEstimate only (CP-3 owns PositionEstimate).
 */

export type HeadingFrame = "facility" | "true_north" | "magnetic_north" | "device_relative";

export type HeadingSource =
  | "gyro_only"
  | "mag_only"
  | "fused_gyro_mag"
  | "qr_prior"
  | "os_heading"
  | "none";

export type ScreenAngleDeg = 0 | 90 | 180 | 270;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type MagAccuracy = "unreliable" | "low" | "medium" | "high";

export interface OsHeadingReading {
  /** Heading in degrees [0, 360) clockwise from the tagged reference frame. */
  deg: number;
  frame: "true_north" | "magnetic_north" | "device_relative";
  /** Reported uncertainty in degrees [0, 180], or null if unreported. */
  accuracyDeg: number | null;
}

/**
 * Canonical normalized sensor sample emitted identically by Android PWA,
 * Native Android bridge, and deterministic replay adapters.
 *
 * Frame: Android right-handed device frame (+X right, +Y screen up, +Z out of screen).
 * Units: accel in m/s^2 (proper acceleration), gyro in rad/s, mag in uT, timestampMs in UTC epoch ms.
 */
export interface RawSensorSample {
  timestampMs: number;
  screenAngleDeg: ScreenAngleDeg;
  /** True if the adapter already applied screen-rotation remapping (prevents double-rotation). */
  screenRemapped?: boolean;
  accelWithGravity: Vec3 | null;
  linearAccel: Vec3 | null;
  gyroRadPerSec: Vec3 | null;
  magUt: Vec3 | null;
  magAccuracy: MagAccuracy | null;
  osHeading: OsHeadingReading | null;
  adapterSource: "android_pwa" | "android_native" | "replay";
}

export interface SensorCapabilities {
  hasAccel: boolean;
  hasGyro: boolean;
  hasRawMag: boolean;
  hasOsHeading: boolean;
}

export interface SensorFrameSource {
  readonly capabilities: SensorCapabilities;
  start(onSample: (sample: RawSensorSample) => void, onError: (error: Error) => void): Promise<void>;
  stop(): void;
}

/**
 * Explicit orientation context supplied by the host/CP-3.
 * CP-2 never accesses CP-1 internal structures directly.
 */
export interface FacilityOrientationContext {
  buildingId: string;
  trueNorthOffsetDeg: number | null;
  northOffsetVerified: boolean;
  magneticDeclinationDeg: number | null;
}

/**
 * Structured provenance record built strictly from a successfully resolved,
 * verified CP-1 anchor (never from a bare caller-supplied boolean).
 */
export interface VerifiedQrHeadingPrior {
  provenance: {
    source: "cp1_resolved_anchor";
    resolutionStatus: "tracking" | "low_confidence";
    facilityId: string;
    versionId: string;
    anchorId: string;
    buildingId: string;
    floorId: string;
    anchorVerified: true;
  };
  /** Anchor wall-normal facing direction in degrees [0, 360) CW from Facility +Y. */
  facingHeadingDeg: number;
  /** Unix epoch UTC ms when the QR sticker was scanned. */
  scannedAtMs: number;
  cameraAngleUncertaintyDeg?: number | null;
  surveyUncertaintyDeg?: number | null;
  wasStationary?: boolean;
}

export interface QrHeadingEvidence {
  wasStationary: boolean;
  cameraAngleUncertaintyDeg: number | null;
  surveyUncertaintyDeg: number | null;
}

export interface HeadingObservation {
  deg: number;
  frame: HeadingFrame;
  accuracyDeg: number;
  source: HeadingSource;
}

export interface HeadingEstimate {
  headingDeg: number | null;
  frame: HeadingFrame;
  /** Maps cleanly to CP-0 PositionEstimate.heading_reference when CP-3 constructs PositionEstimate. */
  contractHeadingReference: "facility" | "true_north" | "relative";
  headingAccuracyDeg: number | null;
  /** Uncalibrated heuristic quality indicator in [0, maxConfidenceCap] (< 1.0 unless calibrated). */
  confidence: number;
  source: HeadingSource;
  status: "valid" | "low_confidence" | "unavailable";
  isStationary: boolean;
  magneticInterference: boolean;
  verticalPoseFallback: boolean;
  timestampMs: number;
  sequence: number;
}

export interface HeadingDiagnosticEvent {
  code:
    | "DROPPED_INVALID_SAMPLE"
    | "STREAM_GAP"
    | "MAG_INTERFERENCE"
    | "FRAME_MISMATCH_REJECTED"
    | "COMPASS_BLOCKED_UNVERIFIED_NORTH"
    | "DECLINATION_MISSING"
    | "DEGENERATE_POSE_BLEND"
    | "QR_PRIOR_APPLIED"
    | "QR_PRIOR_REJECTED"
    | "SENSOR_ERROR";
  message: string;
  timestampMs: number;
}

export interface HeadingFusionFilter {
  readonly activeFrame: HeadingFrame;
  resetToFrame(frame: HeadingFrame, initialDeg: number | null, accuracyDeg: number | null): void;
  predictGyro(yawRateCwDegPerSec: number, dtSec: number): void;
  updateObservation(obs: HeadingObservation): boolean;
  applyGapPenalty(gapSec: number): void;
  applyPoseTransitionPenalty(penaltyDeg: number): void;
  applyQrPrior(qrVisitorDeg: number, evidence: QrHeadingEvidence): {
    headingDeg: number;
    accuracyDeg: number;
  };
  setStationary(isStationary: boolean): void;
  setMagneticInterference(active: boolean): void;
  setVerticalPoseFallback(active: boolean): void;
  getEstimate(timestampMs: number): Omit<HeadingEstimate, "sequence">;
}
