import type { PositionEstimate } from "../contracts/reexports.ts";
import type { Vec3 } from "./sensors.ts";

export type HeadingReference = NonNullable<PositionEstimate["heading_reference"]>;

export type MagneticHealth =
  | "clean"
  | "disturbed"
  | "unavailable"
  | "uncalibrated_building";

export type MagneticFieldCheck = "validated" | "unavailable" | "disturbed";

export interface BuildingHeadingCalibration {
  /** True only when the building's true_north_offset_deg is verified. */
  northOffsetVerified: boolean;
  /** True bearing of Facility +Y (deg CW from Geographic True North). */
  trueNorthOffsetDeg: number;
  /** East-positive magnetic declination (deg). */
  magneticDeclinationDeg: number;
}

export interface HeadingEstimatorConfig {
  /** Building alignment parameters (defaults to unverified relative mode). */
  buildingCalibration?: BuildingHeadingCalibration;
  /** Base gyroscope drift growth rate (deg/s). */
  gyroDriftDegPerSec?: number;
  /** Additional uncertainty fraction per degree turned. */
  gyroTurnNoiseFraction?: number;
  /** EMA learning rate for stationary gyro bias estimation. */
  gyroBiasLearnRate?: number;
  /** Clamp limit on learned per-axis gyro bias (rad/s). */
  maxGyroBiasRadPerSec?: number;
  /** Max angular speed (rad/s) considered truly stationary for bias learning. */
  stationaryGyroThresholdRadPerSec?: number;
  /** Continuous stationary duration (ms) required before updating gyro bias. */
  stationaryBiasMinDurationMs?: number;
  /** Low-pass time constant (s) for world-up gravity vector tracking. */
  gravityTimeConstantSec?: number;
  /** Low-gain complementary filter blend weight for clean compass updates. */
  magGain?: number;
  /** Lower Earth magnetic field norm gate (uT). */
  minFieldUt?: number;
  /** Upper Earth magnetic field norm gate (uT). */
  maxFieldUt?: number;
  /** Max allowed deviation (uT) from learned clean local field baseline. */
  maxFieldDeviationUt?: number;
  /** Max allowed divergence (deg) between compass delta and gyro yaw delta. */
  maxGyroMagDivergenceDeg?: number;
  /** Max allowed iOS webkitCompassAccuracy (deg). */
  maxCompassAccuracyDeg?: number;
  /** Max |beta| or |gamma| tilt (deg) allowed for raw Android Euler alpha. */
  maxEulerTiltDeg?: number;
  /** Freshness window (ms) for pairing magnetometer magnitude readings. */
  magnetometerFreshMs?: number;
  /** Max elapsed gap (ms) for gyro-vs-compass delta consistency comparison. */
  magComparisonMaxGapMs?: number;
  /** Yaw rate (deg/s) above which motion is flagged as device-only reorientation. */
  maxWalkingTurnRateDegPerSec?: number;
  /** Rapid tilt change (deg) inside tiltChangeWindowMs flagging reorientation. */
  maxTiltChangeDeg?: number;
  /** Time window (ms) for evaluating rapid pitch/roll tilt changes. */
  tiltChangeWindowMs?: number;
  /** Duration (ms) to keep deviceReorientationFlag raised after a trigger. */
  reorientationCooldownMs?: number;
  /** Lower bound on heading uncertainty floor (deg) — never 0. */
  minHeadingAccuracyDeg?: number;
  /** Upper bound on heading uncertainty (deg) matching JSON schema maximum. */
  maxHeadingAccuracyDeg?: number;
  /** Initial conservative accuracy (deg) when browser omits accuracy. */
  defaultCompassAccuracyDeg?: number;
  /** Whether iOS webkitCompassHeading is already True North referenced. */
  webkitCompassIsTrueNorth?: boolean;
}

export interface HeadingSnapshot {
  /** Heading of the screen top edge in [0, 360) CW from active reference. */
  deviceHeadingDeg: number | null;
  /** Estimated visitor walking heading in [0, 360) CW from active reference. */
  walkingHeadingDeg: number | null;
  /** Signed offset (deg) added to deviceHeadingDeg to obtain walkingHeadingDeg. */
  walkingOffsetDeg: number;
  headingReference: HeadingReference;
  /** 1-sigma-equivalent heading uncertainty strictly bounded in [0, 180] deg. */
  headingAccuracyDeg: number | null;
  /** Normalized heading reliability in [0, 1] derived monotonically from accuracy. */
  headingConfidence: number;
  magneticHealth: MagneticHealth;
  /** Independent status of Generic Sensor magnetometer field-magnitude validation. */
  magneticFieldCheck: MagneticFieldCheck;
  gyroBiasRadPerSec: Vec3;
  deviceReorientationFlag: boolean;
  reorientationReason: string | null;
  acceptedCompassUpdates: number;
  rejectedCompassUpdates: number;
  disturbanceReason: string | null;
  screenOrientationAngleDeg: number;
  lastWorldUpYawRateRadPerSec: number | null;
  updatedAtUtcMs: number;
}
