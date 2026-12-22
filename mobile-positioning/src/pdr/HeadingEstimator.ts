import {
  magneticHeadingToFacility,
  normalizeHeadingDeg,
  trueHeadingToFacility,
} from "../contracts/reexports.ts";
import {
  gravityUnitVectorFromTilt,
  radToDeg,
  vec3Magnitude,
} from "../sensors/DeviceOrientationFrame.ts";
import type {
  BuildingHeadingCalibration,
  HeadingEstimatorConfig,
  HeadingReference,
  HeadingSnapshot,
  MagneticFieldCheck,
  MagneticHealth,
} from "../types/heading.ts";
import type {
  MagnetometerSample,
  MotionSample,
  OrientationSample,
  Vec3,
} from "../types/sensors.ts";
import type { WalkingState } from "../types/steps.ts";

const DEFAULT_CALIBRATION: BuildingHeadingCalibration = {
  northOffsetVerified: false,
  trueNorthOffsetDeg: 0,
  magneticDeclinationDeg: 0,
};

const DEFAULT_CONFIG: Required<Omit<HeadingEstimatorConfig, "buildingCalibration">> = {
  gyroDriftDegPerSec: 0.25,
  gyroTurnNoiseFraction: 0.03,
  gyroBiasLearnRate: 0.01,
  maxGyroBiasRadPerSec: 0.08,
  stationaryGyroThresholdRadPerSec: 0.05,
  stationaryBiasMinDurationMs: 1000,
  gravityTimeConstantSec: 0.8,
  magGain: 0.03,
  minFieldUt: 25,
  maxFieldUt: 65,
  maxFieldDeviationUt: 12,
  maxGyroMagDivergenceDeg: 15,
  maxCompassAccuracyDeg: 25,
  maxEulerTiltDeg: 70,
  magnetometerFreshMs: 1000,
  magComparisonMaxGapMs: 2500,
  maxWalkingTurnRateDegPerSec: 120,
  maxTiltChangeDeg: 35,
  tiltChangeWindowMs: 500,
  reorientationCooldownMs: 1500,
  minHeadingAccuracyDeg: 10,
  maxHeadingAccuracyDeg: 180,
  defaultCompassAccuracyDeg: 22,
  webkitCompassIsTrueNorth: false,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/**
 * Signed shortest angular delta from `fromDeg` to `toDeg` in [-180, 180).
 * Positive means clockwise turn; negative means counter-clockwise turn.
 */
export function shortestSignedAngleDeg(fromDeg: number, toDeg: number): number {
  const diff = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
  return diff === 180 ? -180 : diff;
}

/**
 * Monotonic reliability indicator [0, 1] derived from headingAccuracyDeg.
 * Returns 0 when accuracy is null or >= 180 deg.
 */
function accuracyToConfidence(accuracyDeg: number | null): number {
  if (accuracyDeg === null || !Number.isFinite(accuracyDeg) || accuracyDeg >= 180) {
    return 0;
  }
  const safe = clamp(accuracyDeg, 0, 180);
  // Smooth exponential decay: 5° -> 0.92, 15° -> 0.78, 30° -> 0.61, 60° -> 0.37, 120° -> 0.14.
  return Math.round(Math.exp(-safe / 60) * 100) / 100;
}

interface TiltRecord {
  tMs: number;
  betaDeg: number;
  gammaDeg: number;
}

export interface HeadingCheckpoint {
  buildingCal: BuildingHeadingCalibration;
  deviceHeadingDeg: number | null;
  walkingHeadingDeg: number | null;
  walkingOffsetDeg: number;
  headingReference: HeadingReference;
  headingAccuracyDeg: number | null;
  magneticHealth: MagneticHealth;
  magneticFieldCheck: MagneticFieldCheck;
  disturbanceReason: string | null;
  reorientationUntilMonoMs: number;
  reorientationReason: string | null;
  lastAcceptedCompassDeg: number | null;
  lastAcceptedCompassMonoMs: number | null;
  gyroDeltaSinceLastCompassDeg: number;
}

export interface PreparedHeadingUpdate {
  readonly buildingCal: Readonly<BuildingHeadingCalibration>;
  readonly deviceHeadingDeg: number;
  readonly walkingHeadingDeg: number;
  readonly walkingOffsetDeg: number;
  readonly headingReference: HeadingReference;
  readonly headingAccuracyDeg: number;
  readonly magneticHealth: MagneticHealth;
  readonly disturbanceReason: string | null;
}

export type PrepareHeadingResult =
  | { ok: true; prepared: PreparedHeadingUpdate }
  | { ok: false; reason: string };

/**
 * Estimates device heading and separate visitor walking heading using:
 * 1. Tilt-compensated world-up gyroscope yaw integration (CarePath CW positive).
 * 2. Screen-orientation angle compensation (preserving walking heading across
 *    portrait/landscape rotations).
 * 3. Conservative, multi-gate magnetometer/compass disturbance rejection.
 * 4. Stationary gyroscope bias estimation (when StepDetector reports stationary).
 * 5. Device-only reorientation detection (prevents phone glance/twist from
 *    silently rotating walkingHeadingDeg).
 * 6. Strict `northOffsetVerified` handling (forces "relative" when unverified).
 *
 * Verified axis mapping from Phase 1 (`DeviceOrientationFrame.ts`):
 * - `rotationRateRadPerSec` = { x: beta (pitch), y: gamma (roll), z: alpha (yaw) }
 * - W3C right-hand rule: +omega about world-up is CCW, so CarePath CW delta is:
 *     delta_cw_deg = -dot(omega - bias, u_up) * dtSec * (180 / pi)
 * - `accelerationIncludingGravity` reports proper acceleration (upward reaction
 *   to gravity, e.g. (0, 0, +9.81) flat face-up), so its normalized low-pass
 *   estimate points along world-up `u_up`.
 *
 * Pure TypeScript (no DOM/React deps). Does not store persistent movement history.
 */
export class HeadingEstimator {
  private readonly cfg: Required<Omit<HeadingEstimatorConfig, "buildingCalibration">>;
  private buildingCal: BuildingHeadingCalibration;

  private deviceHeadingDeg: number | null = null;
  private walkingHeadingDeg: number | null = null;
  private walkingOffsetDeg = 0;
  private headingReference: HeadingReference = "relative";
  private headingAccuracyDeg: number | null = null;

  private worldUpVec: Vec3 = { x: 0, y: 0, z: 1 };
  private worldUpInitialized = false;
  private gyroBias: Vec3 = { x: 0, y: 0, z: 0 };
  private stationarySinceMonoMs: number | null = null;
  private lastGyroMonoMs: number | null = null;
  private lastWorldUpYawRateRadPerSec: number | null = null;

  private lastScreenAngleDeg = 0;
  private hasScreenAngle = false;
  private tiltHistory: TiltRecord[] = [];
  private reorientationUntilMonoMs = -Infinity;
  private reorientationReason: string | null = null;

  private latestMagnetometer: MagnetometerSample | null = null;
  private cleanFieldBaselineUt: number | null = null;
  private magneticHealth: MagneticHealth;
  private magneticFieldCheck: MagneticFieldCheck = "unavailable";
  private disturbanceReason: string | null = null;
  private acceptedCompassUpdates = 0;
  private rejectedCompassUpdates = 0;

  private lastAcceptedCompassDeg: number | null = null;
  private lastAcceptedCompassMonoMs: number | null = null;
  private gyroDeltaSinceLastCompassDeg = 0;

  private walkingState: WalkingState = "stationary";
  private updatedAtUtcMs = 0;

  constructor(config: HeadingEstimatorConfig = {}) {
    const { buildingCalibration, ...rest } = config;
    this.cfg = { ...DEFAULT_CONFIG, ...rest };
    this.buildingCal = buildingCalibration
      ? { ...buildingCalibration }
      : { ...DEFAULT_CALIBRATION };
    this.magneticHealth = this.buildingCal.northOffsetVerified
      ? "unavailable"
      : "uncalibrated_building";
  }

  getSnapshot(nowMonoMs?: number): HeadingSnapshot {
    const reorientActive =
      nowMonoMs !== undefined
        ? nowMonoMs < this.reorientationUntilMonoMs
        : this.reorientationReason !== null;

    return {
      deviceHeadingDeg: this.deviceHeadingDeg,
      walkingHeadingDeg: this.walkingHeadingDeg,
      walkingOffsetDeg: Math.round(this.walkingOffsetDeg * 100) / 100,
      headingReference: this.headingReference,
      headingAccuracyDeg:
        this.headingAccuracyDeg !== null
          ? Math.round(clamp(this.headingAccuracyDeg, 0, this.cfg.maxHeadingAccuracyDeg) * 10) / 10
          : null,
      headingConfidence: accuracyToConfidence(this.headingAccuracyDeg),
      magneticHealth: this.magneticHealth,
      magneticFieldCheck: this.resolveMagneticFieldCheck(nowMonoMs),
      gyroBiasRadPerSec: { ...this.gyroBias },
      deviceReorientationFlag: reorientActive,
      reorientationReason: reorientActive ? this.reorientationReason : null,
      acceptedCompassUpdates: this.acceptedCompassUpdates,
      rejectedCompassUpdates: this.rejectedCompassUpdates,
      disturbanceReason: this.disturbanceReason,
      screenOrientationAngleDeg: this.lastScreenAngleDeg,
      lastWorldUpYawRateRadPerSec: this.lastWorldUpYawRateRadPerSec,
      updatedAtUtcMs: this.updatedAtUtcMs,
    };
  }

  setWalkingState(state: WalkingState): void {
    if (state !== "stationary") {
      this.stationarySinceMonoMs = null;
    }
    this.walkingState = state;
  }

  setBuildingCalibration(cal: BuildingHeadingCalibration): void {
    this.buildingCal = { ...cal };
    this.lastAcceptedCompassDeg = null;
    this.lastAcceptedCompassMonoMs = null;
    this.gyroDeltaSinceLastCompassDeg = 0;

    if (!this.buildingCal.northOffsetVerified) {
      this.magneticHealth = "uncalibrated_building";
      this.disturbanceReason = "Building true_north_offset_deg is unverified.";
      if (this.headingReference === "facility") {
        // Keep current numeric walking heading but downgrade reference honestly.
        this.headingReference = "relative";
      }
    } else {
      this.magneticHealth = "unavailable";
      this.disturbanceReason = null;
    }
  }

  /**
   * Align the estimated walking heading to a known reference heading (e.g.
   * manual initialization in Phase 3/4 or `visitorHeadingFromQrAnchor()` in
   * Phase 5). Preserves current `deviceHeadingDeg` and computes
   * `walkingOffsetDeg` so the visitor need not point the phone straight ahead.
   */
  resetToKnownHeading(
    headingDeg: number,
    reference: HeadingReference,
    accuracyDeg = 5.0
  ): void {
    const safeHeading = normalizeHeadingDeg(headingDeg);
    const safeRef: HeadingReference =
      reference === "facility" && !this.buildingCal.northOffsetVerified
        ? "relative"
        : reference;

    if (this.deviceHeadingDeg === null) {
      this.deviceHeadingDeg = safeHeading;
      this.walkingOffsetDeg = 0;
    } else {
      this.walkingOffsetDeg = shortestSignedAngleDeg(
        this.deviceHeadingDeg,
        safeHeading
      );
    }
    this.walkingHeadingDeg = safeHeading;
    this.headingReference = safeRef;
    this.headingAccuracyDeg = clamp(
      accuracyDeg,
      0,
      this.cfg.maxHeadingAccuracyDeg
    );
    this.reorientationReason = null;
    this.reorientationUntilMonoMs = -Infinity;
    this.lastAcceptedCompassDeg = null;
    this.lastAcceptedCompassMonoMs = null;
    this.gyroDeltaSinceLastCompassDeg = 0;
  }

  /**
   * Prepare an immutable heading update from a resolved QR anchor WITHOUT
   * mutating live state. Used by Phase 5 atomic prepare -> validate -> commit.
   *
   * Note: `headingDeg` from `visitorHeadingFromQrAnchor()` is strictly a
   * nominal facing estimate (not verified body/walking direction) and keeps
   * conservative 15° default uncertainty so subsequent gyro/PDR updates refine it.
   */
  prepareAnchorHeadingUpdate(params: {
    headingDeg: number;
    buildingCalibration: BuildingHeadingCalibration;
    accuracyDeg?: number;
  }): PrepareHeadingResult {
    if (!Number.isFinite(params.headingDeg)) {
      return { ok: false, reason: "Anchor headingDeg must be finite." };
    }
    const acc = params.accuracyDeg ?? 15.0;
    if (!Number.isFinite(acc) || acc < 0 || acc > this.cfg.maxHeadingAccuracyDeg) {
      return {
        ok: false,
        reason: `Anchor heading accuracyDeg must be within [0, ${this.cfg.maxHeadingAccuracyDeg}].`,
      };
    }
    const cal = params.buildingCalibration;
    if (
      typeof cal.northOffsetVerified !== "boolean" ||
      !Number.isFinite(cal.trueNorthOffsetDeg) ||
      !Number.isFinite(cal.magneticDeclinationDeg)
    ) {
      return { ok: false, reason: "Building heading calibration is invalid." };
    }

    const safeHeading = normalizeHeadingDeg(params.headingDeg);
    // Preserve Phase 3 safety: only advertise "facility" headingReference when
    // building.north_offset_verified is true so unverified magnetic compass
    // readings are never treated as Facility North.
    const safeRef: HeadingReference = cal.northOffsetVerified
      ? "facility"
      : "relative";

    const nextDeviceHeading =
      this.deviceHeadingDeg === null ? safeHeading : this.deviceHeadingDeg;
    const nextWalkingOffset =
      this.deviceHeadingDeg === null
        ? 0
        : shortestSignedAngleDeg(this.deviceHeadingDeg, safeHeading);

    const prepared: PreparedHeadingUpdate = Object.freeze({
      buildingCal: Object.freeze({ ...cal }),
      deviceHeadingDeg: nextDeviceHeading,
      walkingHeadingDeg: safeHeading,
      walkingOffsetDeg: nextWalkingOffset,
      headingReference: safeRef,
      headingAccuracyDeg: clamp(acc, 0, this.cfg.maxHeadingAccuracyDeg),
      magneticHealth: cal.northOffsetVerified
        ? "unavailable"
        : "uncalibrated_building",
      disturbanceReason: cal.northOffsetVerified
        ? null
        : "Building true_north_offset_deg is unverified.",
    });
    return { ok: true, prepared };
  }

  /**
   * Commit a previously prepared and validated heading update.
   */
  commitPreparedHeadingUpdate(prepared: PreparedHeadingUpdate): void {
    this.buildingCal = { ...prepared.buildingCal };
    this.deviceHeadingDeg = prepared.deviceHeadingDeg;
    this.walkingHeadingDeg = prepared.walkingHeadingDeg;
    this.walkingOffsetDeg = prepared.walkingOffsetDeg;
    this.headingReference = prepared.headingReference;
    this.headingAccuracyDeg = prepared.headingAccuracyDeg;
    this.magneticHealth = prepared.magneticHealth;
    this.disturbanceReason = prepared.disturbanceReason;
    this.reorientationReason = null;
    this.reorientationUntilMonoMs = -Infinity;
    this.lastAcceptedCompassDeg = null;
    this.lastAcceptedCompassMonoMs = null;
    this.gyroDeltaSinceLastCompassDeg = 0;
  }

  captureCheckpoint(): HeadingCheckpoint {
    return {
      buildingCal: { ...this.buildingCal },
      deviceHeadingDeg: this.deviceHeadingDeg,
      walkingHeadingDeg: this.walkingHeadingDeg,
      walkingOffsetDeg: this.walkingOffsetDeg,
      headingReference: this.headingReference,
      headingAccuracyDeg: this.headingAccuracyDeg,
      magneticHealth: this.magneticHealth,
      magneticFieldCheck: this.magneticFieldCheck,
      disturbanceReason: this.disturbanceReason,
      reorientationUntilMonoMs: this.reorientationUntilMonoMs,
      reorientationReason: this.reorientationReason,
      lastAcceptedCompassDeg: this.lastAcceptedCompassDeg,
      lastAcceptedCompassMonoMs: this.lastAcceptedCompassMonoMs,
      gyroDeltaSinceLastCompassDeg: this.gyroDeltaSinceLastCompassDeg,
    };
  }

  restoreCheckpoint(cp: HeadingCheckpoint): void {
    this.buildingCal = { ...cp.buildingCal };
    this.deviceHeadingDeg = cp.deviceHeadingDeg;
    this.walkingHeadingDeg = cp.walkingHeadingDeg;
    this.walkingOffsetDeg = cp.walkingOffsetDeg;
    this.headingReference = cp.headingReference;
    this.headingAccuracyDeg = cp.headingAccuracyDeg;
    this.magneticHealth = cp.magneticHealth;
    this.magneticFieldCheck = cp.magneticFieldCheck;
    this.disturbanceReason = cp.disturbanceReason;
    this.reorientationUntilMonoMs = cp.reorientationUntilMonoMs;
    this.reorientationReason = cp.reorientationReason;
    this.lastAcceptedCompassDeg = cp.lastAcceptedCompassDeg;
    this.lastAcceptedCompassMonoMs = cp.lastAcceptedCompassMonoMs;
    this.gyroDeltaSinceLastCompassDeg = cp.gyroDeltaSinceLastCompassDeg;
  }

  /**
   * Reset heading state back to uninitialized relative mode.
   */
  reset(): void {
    this.deviceHeadingDeg = null;
    this.walkingHeadingDeg = null;
    this.walkingOffsetDeg = 0;
    this.headingReference = "relative";
    this.headingAccuracyDeg = null;
    this.worldUpVec = { x: 0, y: 0, z: 1 };
    this.worldUpInitialized = false;
    this.gyroBias = { x: 0, y: 0, z: 0 };
    this.stationarySinceMonoMs = null;
    this.lastGyroMonoMs = null;
    this.lastWorldUpYawRateRadPerSec = null;
    this.tiltHistory = [];
    this.reorientationUntilMonoMs = -Infinity;
    this.reorientationReason = null;
    this.latestMagnetometer = null;
    this.cleanFieldBaselineUt = null;
    this.magneticHealth = this.buildingCal.northOffsetVerified
      ? "unavailable"
      : "uncalibrated_building";
    this.magneticFieldCheck = "unavailable";
    this.disturbanceReason = null;
    this.acceptedCompassUpdates = 0;
    this.rejectedCompassUpdates = 0;
    this.lastAcceptedCompassDeg = null;
    this.lastAcceptedCompassMonoMs = null;
    this.gyroDeltaSinceLastCompassDeg = 0;
    this.hasScreenAngle = false;
  }

  /**
   * Clear an active device-reorientation flag once the user/host confirms
   * the phone has returned to its normal carrying orientation.
   */
  clearReorientationFlag(): void {
    this.reorientationReason = null;
    this.reorientationUntilMonoMs = -Infinity;
  }

  /**
   * Ingest a normalized `MagnetometerSample` (uT) for disturbance gating.
   */
  processMagnetometer(sample: MagnetometerSample): void {
    this.latestMagnetometer = sample;
    this.updatedAtUtcMs = sample.timestampUtcMs;

    const fieldCheck = this.evaluateMagneticField(sample.magnitudeUt);
    this.magneticFieldCheck = fieldCheck.ok ? "validated" : "disturbed";

    if (!this.buildingCal.northOffsetVerified) {
      this.magneticHealth = "uncalibrated_building";
      return;
    }

    if (!fieldCheck.ok) {
      this.magneticHealth = "disturbed";
      this.disturbanceReason = fieldCheck.reason;
    }
  }

  /**
   * Ingest a normalized `MotionSample` for tilt-compensated gyro integration,
   * stationary bias learning, and device-only reorientation detection.
   */
  processMotion(sample: MotionSample): void {
    this.updatedAtUtcMs = sample.timestampUtcMs;
    this.handleScreenAngleUpdate(
      sample.screenOrientationAngleDeg,
      sample.timestampMonotonicMs
    );

    const dtSec =
      this.lastGyroMonoMs !== null
        ? clamp((sample.timestampMonotonicMs - this.lastGyroMonoMs) / 1000, 0, 0.25)
        : sample.dtSec;

    this.updateWorldUpFromGravity(sample, dtSec ?? 0.02);

    if (!sample.rotationRateRadPerSec) {
      this.lastGyroMonoMs = sample.timestampMonotonicMs;
      return;
    }

    const rawOmega = sample.rotationRateRadPerSec;

    // Stationary gyro bias estimation (only when StepDetector confirms stationary).
    if (
      this.walkingState === "stationary" &&
      vec3Magnitude(rawOmega) < this.cfg.stationaryGyroThresholdRadPerSec
    ) {
      if (this.stationarySinceMonoMs === null) {
        this.stationarySinceMonoMs = sample.timestampMonotonicMs;
      } else if (
        sample.timestampMonotonicMs - this.stationarySinceMonoMs >=
        this.cfg.stationaryBiasMinDurationMs
      ) {
        const a = this.cfg.gyroBiasLearnRate;
        const limit = this.cfg.maxGyroBiasRadPerSec;
        this.gyroBias = {
          x: clamp(this.gyroBias.x + a * (rawOmega.x - this.gyroBias.x), -limit, limit),
          y: clamp(this.gyroBias.y + a * (rawOmega.y - this.gyroBias.y), -limit, limit),
          z: clamp(this.gyroBias.z + a * (rawOmega.z - this.gyroBias.z), -limit, limit),
        };
      }
    } else {
      this.stationarySinceMonoMs = null;
    }

    if (this.lastGyroMonoMs === null || dtSec === null || dtSec <= 0) {
      this.lastGyroMonoMs = sample.timestampMonotonicMs;
      return;
    }
    this.lastGyroMonoMs = sample.timestampMonotonicMs;

    const correctedOmega: Vec3 = {
      x: rawOmega.x - this.gyroBias.x,
      y: rawOmega.y - this.gyroBias.y,
      z: rawOmega.z - this.gyroBias.z,
    };

    // Project angular velocity onto world-up unit vector.
    const omegaUpRadPerSec = dot(correctedOmega, this.worldUpVec);
    this.lastWorldUpYawRateRadPerSec = omegaUpRadPerSec;

    // W3C right-hand rule is CCW positive about world-up; CarePath is CW positive.
    const deltaCwDeg = -radToDeg(omegaUpRadPerSec) * dtSec;
    const yawRateDegPerSec = Math.abs(radToDeg(omegaUpRadPerSec));

    if (this.deviceHeadingDeg === null) {
      // Establish relative heading origin on first gyro delta if uninitialized.
      this.deviceHeadingDeg = 0;
      this.walkingHeadingDeg = 0;
      this.walkingOffsetDeg = 0;
      this.headingReference = "relative";
      this.headingAccuracyDeg = this.cfg.maxHeadingAccuracyDeg;
    }

    // Apply delta to deviceHeadingDeg.
    this.deviceHeadingDeg = normalizeHeadingDeg(this.deviceHeadingDeg + deltaCwDeg);
    this.gyroDeltaSinceLastCompassDeg += deltaCwDeg;

    // Detect abrupt yaw twist (phone-only reorientation, not a body walking turn).
    if (yawRateDegPerSec > this.cfg.maxWalkingTurnRateDegPerSec) {
      this.triggerReorientation(
        sample.timestampMonotonicMs,
        `Abrupt yaw rate (${yawRateDegPerSec.toFixed(0)}°/s)`,
        Math.min(15, 0.4 * Math.abs(deltaCwDeg))
      );
      // Compensate walkingOffsetDeg so walkingHeadingDeg does NOT silently spin.
      this.walkingOffsetDeg = shortestSignedAngleDeg(
        this.deviceHeadingDeg,
        this.walkingHeadingDeg ?? this.deviceHeadingDeg
      );
    } else if (sample.timestampMonotonicMs < this.reorientationUntilMonoMs) {
      // During active device-only reorientation cooldown, hold walkingHeadingDeg steady
      // while continuing to track deviceHeadingDeg independently.
      this.walkingOffsetDeg = shortestSignedAngleDeg(
        this.deviceHeadingDeg,
        this.walkingHeadingDeg ?? this.deviceHeadingDeg
      );
    } else {
      // Clear expired flag and rotate walkingHeadingDeg together with body turns.
      if (this.reorientationReason !== null) {
        this.reorientationReason = null;
      }
      this.walkingHeadingDeg = normalizeHeadingDeg(
        this.deviceHeadingDeg + this.walkingOffsetDeg
      );
    }

    // Grow heading uncertainty monotonically with drift and turning.
    const driftGrowth =
      this.cfg.gyroDriftDegPerSec * dtSec +
      this.cfg.gyroTurnNoiseFraction * Math.abs(deltaCwDeg);
    this.headingAccuracyDeg = clamp(
      (this.headingAccuracyDeg ?? this.cfg.maxHeadingAccuracyDeg) + driftGrowth,
      this.cfg.minHeadingAccuracyDeg,
      this.cfg.maxHeadingAccuracyDeg
    );
  }

  /**
   * Ingest a normalized `OrientationSample` for tilt history, screen rotation
   * handling, and conservatively gated compass correction.
   */
  processOrientation(sample: OrientationSample): void {
    this.updatedAtUtcMs = sample.timestampUtcMs;
    this.handleScreenAngleUpdate(
      sample.screenOrientationAngleDeg,
      sample.timestampMonotonicMs
    );

    // Fallback world-up vector from W3C Euler angles if no gravity accel arrived yet.
    if (
      !this.worldUpInitialized &&
      sample.betaDeg !== null &&
      sample.gammaDeg !== null
    ) {
      const gDown = gravityUnitVectorFromTilt(sample.betaDeg, sample.gammaDeg);
      this.worldUpVec = { x: -gDown.x, y: -gDown.y, z: -gDown.z };
    }

    // Detect rapid pitch/roll change (e.g. lifting phone from pocket or glancing).
    if (sample.betaDeg !== null && sample.gammaDeg !== null) {
      this.checkRapidTiltChange(
        sample.timestampMonotonicMs,
        sample.betaDeg,
        sample.gammaDeg
      );
    }

    // Gate 1: Building true_north_offset_deg must be verified before trusting compass.
    if (!this.buildingCal.northOffsetVerified) {
      this.magneticHealth = "uncalibrated_building";
      this.disturbanceReason = "Building true_north_offset_deg is unverified.";
      return;
    }

    // Gate 2: Require Earth-referenced compass source (never relative_alpha or none).
    if (
      sample.compassHeadingDeg === null ||
      (sample.headingSource !== "webkit_compass" &&
        sample.headingSource !== "absolute_alpha")
    ) {
      this.magneticHealth = "unavailable";
      return;
    }

    // Gate 3: Reject poor browser-reported compass accuracy (iOS webkitCompassAccuracy).
    if (
      sample.compassAccuracyDeg !== null &&
      sample.compassAccuracyDeg > this.cfg.maxCompassAccuracyDeg
    ) {
      this.rejectCompass(
        `Low compass accuracy (±${sample.compassAccuracyDeg.toFixed(1)}°)`
      );
      return;
    }

    // Gate 4: Reject raw Android Euler alpha when nearly vertical (gimbal singularity).
    if (
      sample.headingSource === "absolute_alpha" &&
      ((sample.betaDeg !== null && Math.abs(sample.betaDeg) > this.cfg.maxEulerTiltDeg) ||
        (sample.gammaDeg !== null && Math.abs(sample.gammaDeg) > this.cfg.maxEulerTiltDeg))
    ) {
      this.rejectCompass("Device tilt exceeds safe Euler alpha range");
      return;
    }

    // Gate 5: Check fresh magnetometer field magnitude if Generic Sensor API active.
    const hasFreshMagnetometer = this.isMagnetometerFresh(
      sample.timestampMonotonicMs
    );
    if (hasFreshMagnetometer && this.latestMagnetometer) {
      const fieldCheck = this.evaluateMagneticField(
        this.latestMagnetometer.magnitudeUt
      );
      this.magneticFieldCheck = fieldCheck.ok ? "validated" : "disturbed";
      if (!fieldCheck.ok) {
        this.rejectCompass(fieldCheck.reason);
        return;
      }
    } else {
      // Missing, unsupported, or stale magnetometer data must never appear validated.
      this.magneticFieldCheck = "unavailable";
    }

    // Screen-orientation compensation: raw compass tracks physical portrait top edge.
    const compensatedCompassDeg = normalizeHeadingDeg(
      sample.compassHeadingDeg + sample.screenOrientationAngleDeg
    );

    // Convert compass heading into CarePath Facility frame per contracts/README.md.
    const facilityHeadingDeg =
      sample.headingSource === "webkit_compass" && this.cfg.webkitCompassIsTrueNorth
        ? trueHeadingToFacility(
            compensatedCompassDeg,
            this.buildingCal.trueNorthOffsetDeg
          )
        : magneticHeadingToFacility(
            compensatedCompassDeg,
            this.buildingCal.magneticDeclinationDeg,
            this.buildingCal.trueNorthOffsetDeg
          );

    // Gate 6: Gyro-vs-compass consistency check over recent interval.
    if (
      this.lastAcceptedCompassDeg !== null &&
      this.lastAcceptedCompassMonoMs !== null &&
      sample.timestampMonotonicMs - this.lastAcceptedCompassMonoMs <=
        this.cfg.magComparisonMaxGapMs
    ) {
      const compassDeltaDeg = shortestSignedAngleDeg(
        this.lastAcceptedCompassDeg,
        facilityHeadingDeg
      );
      const divergenceDeg = Math.abs(
        shortestSignedAngleDeg(this.gyroDeltaSinceLastCompassDeg, compassDeltaDeg)
      );
      if (divergenceDeg > this.cfg.maxGyroMagDivergenceDeg) {
        this.rejectCompass(
          `Gyro/compass divergence (${divergenceDeg.toFixed(1)}° > ${this.cfg.maxGyroMagDivergenceDeg}°)`
        );
        return;
      }
    }

    // All active compass reliability gates passed. Only report magneticHealth as
    // "clean" when a fresh magnetometer field check actually validated the field.
    this.acceptedCompassUpdates += 1;
    if (hasFreshMagnetometer && this.magneticFieldCheck === "validated") {
      this.magneticHealth = "clean";
      this.disturbanceReason = null;
    } else {
      this.magneticHealth = "unavailable";
      this.disturbanceReason =
        "Magnetic field validation unavailable (no fresh magnetometer data).";
    }
    this.lastAcceptedCompassDeg = facilityHeadingDeg;
    this.lastAcceptedCompassMonoMs = sample.timestampMonotonicMs;
    this.gyroDeltaSinceLastCompassDeg = 0;

    // Learn clean local magnetic baseline cautiously.
    if (hasFreshMagnetometer && this.latestMagnetometer) {
      const mag = this.latestMagnetometer.magnitudeUt;
      this.cleanFieldBaselineUt =
        this.cleanFieldBaselineUt === null
          ? mag
          : this.cleanFieldBaselineUt + 0.05 * (mag - this.cleanFieldBaselineUt);
    }

    if (this.deviceHeadingDeg === null || this.headingReference === "relative") {
      // Initial verified absolute fix.
      const prevWalking = this.walkingHeadingDeg;
      this.deviceHeadingDeg = facilityHeadingDeg;
      this.headingReference = "facility";
      if (prevWalking === null) {
        this.walkingHeadingDeg = facilityHeadingDeg;
        this.walkingOffsetDeg = 0;
      } else {
        // Keep established walkingOffsetDeg relation only if user had set one.
        this.walkingHeadingDeg = normalizeHeadingDeg(
          this.deviceHeadingDeg + this.walkingOffsetDeg
        );
      }
      this.headingAccuracyDeg = clamp(
        Math.max(
          this.cfg.minHeadingAccuracyDeg,
          sample.compassAccuracyDeg ?? this.cfg.defaultCompassAccuracyDeg
        ),
        this.cfg.minHeadingAccuracyDeg,
        this.cfg.maxHeadingAccuracyDeg
      );
      return;
    }

    // Low-gain complementary filter update (conservative; never snaps).
    const errDeg = shortestSignedAngleDeg(
      this.deviceHeadingDeg,
      facilityHeadingDeg
    );
    const correctionDeg = this.cfg.magGain * errDeg;
    this.deviceHeadingDeg = normalizeHeadingDeg(
      this.deviceHeadingDeg + correctionDeg
    );
    if (sample.timestampMonotonicMs >= this.reorientationUntilMonoMs) {
      this.walkingHeadingDeg = normalizeHeadingDeg(
        this.deviceHeadingDeg + this.walkingOffsetDeg
      );
    } else {
      this.walkingOffsetDeg = shortestSignedAngleDeg(
        this.deviceHeadingDeg,
        this.walkingHeadingDeg ?? this.deviceHeadingDeg
      );
    }

    // Cautiously tighten heading uncertainty on clean accepted compass readings.
    const targetFloor = Math.max(
      this.cfg.minHeadingAccuracyDeg,
      sample.compassAccuracyDeg ?? this.cfg.defaultCompassAccuracyDeg
    );
    const curAcc = this.headingAccuracyDeg ?? this.cfg.maxHeadingAccuracyDeg;
    if (curAcc > targetFloor) {
      this.headingAccuracyDeg = clamp(
        curAcc + this.cfg.magGain * (targetFloor - curAcc),
        this.cfg.minHeadingAccuracyDeg,
        this.cfg.maxHeadingAccuracyDeg
      );
    }
  }

  private isMagnetometerFresh(nowMonoMs: number): boolean {
    if (!this.latestMagnetometer) return false;
    const ageMs = nowMonoMs - this.latestMagnetometer.timestampMonotonicMs;
    return ageMs >= 0 && ageMs <= this.cfg.magnetometerFreshMs;
  }

  private resolveMagneticFieldCheck(nowMonoMs?: number): MagneticFieldCheck {
    if (!this.latestMagnetometer) return "unavailable";
    if (nowMonoMs !== undefined && !this.isMagnetometerFresh(nowMonoMs)) {
      return "unavailable";
    }
    return this.magneticFieldCheck;
  }

  private evaluateMagneticField(magUt: number): { ok: boolean; reason: string } {
    if (magUt < this.cfg.minFieldUt || magUt > this.cfg.maxFieldUt) {
      return {
        ok: false,
        reason: `Magnetic field ${magUt.toFixed(1)} µT outside [${this.cfg.minFieldUt}, ${this.cfg.maxFieldUt}] µT`,
      };
    }
    if (this.cleanFieldBaselineUt !== null) {
      const dev = Math.abs(magUt - this.cleanFieldBaselineUt);
      if (dev > this.cfg.maxFieldDeviationUt) {
        return {
          ok: false,
          reason: `Magnetic anomaly (+/−${dev.toFixed(1)} µT from baseline)`,
        };
      }
    }
    return { ok: true, reason: "" };
  }

  private rejectCompass(reason: string): void {
    this.rejectedCompassUpdates += 1;
    this.magneticHealth = "disturbed";
    this.disturbanceReason = reason;
  }

  private updateWorldUpFromGravity(sample: MotionSample, dtSec: number): void {
    const gVec =
      sample.accelerationIncludingGravity ??
      (sample.accelerationSource === "including_gravity"
        ? sample.acceleration
        : null);
    if (!gVec) return;

    const mag = vec3Magnitude(gVec);
    if (mag < 1.0) return;

    const normalized: Vec3 = { x: gVec.x / mag, y: gVec.y / mag, z: gVec.z / mag };
    if (!this.worldUpInitialized) {
      this.worldUpVec = normalized;
      this.worldUpInitialized = true;
      return;
    }

    const alpha = dtSec / (this.cfg.gravityTimeConstantSec + dtSec);
    const blended: Vec3 = {
      x: this.worldUpVec.x + alpha * (normalized.x - this.worldUpVec.x),
      y: this.worldUpVec.y + alpha * (normalized.y - this.worldUpVec.y),
      z: this.worldUpVec.z + alpha * (normalized.z - this.worldUpVec.z),
    };
    const bMag = vec3Magnitude(blended);
    if (bMag > 1e-3) {
      this.worldUpVec = { x: blended.x / bMag, y: blended.y / bMag, z: blended.z / bMag };
    }
  }

  private handleScreenAngleUpdate(angleDeg: number, nowMonoMs: number): void {
    const safeAngle = normalizeHeadingDeg(angleDeg);
    if (!this.hasScreenAngle) {
      this.lastScreenAngleDeg = safeAngle;
      this.hasScreenAngle = true;
      return;
    }
    const delta = shortestSignedAngleDeg(this.lastScreenAngleDeg, safeAngle);
    if (Math.abs(delta) >= 45) {
      this.lastScreenAngleDeg = safeAngle;
      // Rotate deviceHeadingDeg with screen orientation while keeping walkingHeadingDeg constant.
      if (this.deviceHeadingDeg !== null) {
        this.deviceHeadingDeg = normalizeHeadingDeg(
          this.deviceHeadingDeg + delta
        );
        this.walkingOffsetDeg = shortestSignedAngleDeg(
          this.deviceHeadingDeg,
          this.walkingHeadingDeg ?? this.deviceHeadingDeg
        );
      }
      // Reset compass comparison window so the screen-axis shift is not misread
      // as a magnetic disturbance on the next orientation event.
      this.lastAcceptedCompassDeg = null;
      this.lastAcceptedCompassMonoMs = null;
      this.gyroDeltaSinceLastCompassDeg = 0;
      this.triggerReorientation(
        nowMonoMs,
        `Screen orientation changed by ${delta.toFixed(0)}°`,
        5
      );
    }
  }

  private checkRapidTiltChange(
    nowMonoMs: number,
    betaDeg: number,
    gammaDeg: number
  ): void {
    this.tiltHistory.push({ tMs: nowMonoMs, betaDeg, gammaDeg });
    const cutoff = nowMonoMs - this.cfg.tiltChangeWindowMs;
    while (this.tiltHistory.length > 0 && this.tiltHistory[0].tMs < cutoff) {
      this.tiltHistory.shift();
    }
    if (this.tiltHistory.length < 2) return;

    const oldest = this.tiltHistory[0];
    const dBeta = Math.abs(shortestSignedAngleDeg(oldest.betaDeg, betaDeg));
    const dGamma = Math.abs(shortestSignedAngleDeg(oldest.gammaDeg, gammaDeg));
    if (Math.max(dBeta, dGamma) > this.cfg.maxTiltChangeDeg) {
      this.triggerReorientation(
        nowMonoMs,
        `Rapid tilt shift (Δβ=${dBeta.toFixed(0)}°, Δγ=${dGamma.toFixed(0)}°)`,
        6
      );
      this.tiltHistory = [{ tMs: nowMonoMs, betaDeg, gammaDeg }];
    }
  }

  private triggerReorientation(
    nowMonoMs: number,
    reason: string,
    uncertaintyBumpDeg: number
  ): void {
    const alreadyActive = nowMonoMs < this.reorientationUntilMonoMs;
    this.reorientationUntilMonoMs = nowMonoMs + this.cfg.reorientationCooldownMs;
    this.reorientationReason = reason;

    if (!alreadyActive && this.headingAccuracyDeg !== null) {
      this.headingAccuracyDeg = clamp(
        this.headingAccuracyDeg + uncertaintyBumpDeg,
        this.cfg.minHeadingAccuracyDeg,
        this.cfg.maxHeadingAccuracyDeg
      );
    }
  }
}
