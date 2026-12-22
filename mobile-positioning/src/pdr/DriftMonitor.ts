import type { Bounds2D } from "../contracts/reexports.ts";
import type { HeadingSnapshot } from "../types/heading.ts";
import type { PositioningLifecycleState } from "../types/lifecycle.ts";
import type { DriftSnapshot, DriftThresholds } from "../types/pdr.ts";
import type { SensorStreamHealth } from "../types/sensors.ts";

const DEFAULT_THRESHOLDS: Required<DriftThresholds> = {
  lowConfidenceRadiusM: 3.5,
  relocalizationRadiusM: 6.0,
  lostRadiusM: 12.0,
  maxDistanceSinceResetM: 35.0,
  maxElapsedSinceResetSec: 90.0,
  maxStreamOutageSec: 10.0,
  maxMagneticDisturbanceSec: 5.0,
  boundsMarginM: 1.0,
};

export interface DriftEvalInput {
  isInitialized: boolean;
  sensorHealth: SensorStreamHealth;
  accuracyRadiusM: number;
  heading: HeadingSnapshot;
  x: number | null;
  y: number | null;
  floorBoundsM: Bounds2D | null;
  nowMonoMs: number;
}

/**
 * Monitors accumulated PDR drift, sensor interruptions, magnetic disturbance
 * duration, and optional floor bounds using monotonic timestamps.
 *
 * Strict lifecycle priority (highest severity wins):
 *   1. Not initialized -> WAITING_FOR_QR
 *   2. Sensor unavailable / permission denied -> SENSOR_UNAVAILABLE
 *   3. accuracy > 12 m OR outage > 10 s -> POSITION_LOST
 *   4. accuracy > 6 m OR distance > 35 m OR time > 90 s OR out-of-bounds -> RELOCALIZATION_REQUIRED
 *   5. accuracy > 3.5 m OR active reorientation OR disturbance > 5 s -> LOW_CONFIDENCE
 *   6. Otherwise -> TRACKING
 *
 * Ordinary stationary visitors with healthy sensors are NOT treated as outages.
 */
export interface DriftCheckpoint {
  resetAtMonoMs: number | null;
  distanceSinceResetM: number;
  interruptionStartedMonoMs: number | null;
  interruptionCount: number;
  lastHealthWasInterrupted: boolean;
  disturbanceStartedMonoMs: number | null;
}

export class DriftMonitor {
  private readonly thresholds: Required<DriftThresholds>;

  private resetAtMonoMs: number | null = null;
  private distanceSinceResetM = 0;

  private interruptionStartedMonoMs: number | null = null;
  private interruptionCount = 0;
  private lastHealthWasInterrupted = false;

  private disturbanceStartedMonoMs: number | null = null;

  constructor(thresholds: DriftThresholds = {}) {
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...thresholds };
  }

  onInitialize(nowMonoMs: number): void {
    this.resetAtMonoMs = nowMonoMs;
    this.distanceSinceResetM = 0;
    this.interruptionStartedMonoMs = null;
    this.interruptionCount = 0;
    this.lastHealthWasInterrupted = false;
    this.disturbanceStartedMonoMs = null;
  }

  recordStepDistance(stepLengthM: number): void {
    if (Number.isFinite(stepLengthM) && stepLengthM > 0) {
      this.distanceSinceResetM += stepLengthM;
    }
  }

  evaluate(input: DriftEvalInput): DriftSnapshot {
    const timeSinceResetSec =
      this.resetAtMonoMs !== null
        ? Math.max(0, (input.nowMonoMs - this.resetAtMonoMs) / 1000)
        : 0;

    // Track true sensor stream interruptions only (never stationary visitors).
    let interruptionDurationSec = 0;
    if (input.sensorHealth === "interrupted") {
      if (!this.lastHealthWasInterrupted) {
        this.interruptionCount += 1;
        this.interruptionStartedMonoMs = input.nowMonoMs;
        this.lastHealthWasInterrupted = true;
      } else if (this.interruptionStartedMonoMs !== null) {
        interruptionDurationSec = Math.max(
          0,
          (input.nowMonoMs - this.interruptionStartedMonoMs) / 1000
        );
      }
    } else {
      this.lastHealthWasInterrupted = false;
      this.interruptionStartedMonoMs = null;
    }

    // Track continuous magnetic disturbance duration.
    let disturbanceDurationSec = 0;
    const isDisturbed =
      input.heading.magneticHealth === "disturbed" ||
      input.heading.magneticFieldCheck === "disturbed";
    if (isDisturbed) {
      if (this.disturbanceStartedMonoMs === null) {
        this.disturbanceStartedMonoMs = input.nowMonoMs;
      } else {
        disturbanceDurationSec = Math.max(
          0,
          (input.nowMonoMs - this.disturbanceStartedMonoMs) / 1000
        );
      }
    } else {
      this.disturbanceStartedMonoMs = null;
    }

    const outOfBounds = this.checkOutOfBounds(
      input.x,
      input.y,
      input.floorBoundsM
    );

    const { lifecycleState, driftWarning, relocalizationReason } =
      this.resolvePriorityState({
        isInitialized: input.isInitialized,
        sensorHealth: input.sensorHealth,
        accuracyRadiusM: input.accuracyRadiusM,
        deviceReorientationFlag: input.heading.deviceReorientationFlag,
        distanceSinceResetM: this.distanceSinceResetM,
        timeSinceResetSec,
        interruptionDurationSec,
        disturbanceDurationSec,
        outOfBounds,
      });

    return {
      lifecycleState,
      distanceSinceResetM: Math.round(this.distanceSinceResetM * 1000) / 1000,
      timeSinceResetSec: Math.round(timeSinceResetSec * 10) / 10,
      interruptionDurationSec: Math.round(interruptionDurationSec * 10) / 10,
      interruptionCount: this.interruptionCount,
      magneticDisturbanceDurationSec:
        Math.round(disturbanceDurationSec * 10) / 10,
      outOfBounds,
      driftWarning,
      relocalizationReason,
    };
  }

  reset(): void {
    this.resetAtMonoMs = null;
    this.distanceSinceResetM = 0;
    this.interruptionStartedMonoMs = null;
    this.interruptionCount = 0;
    this.lastHealthWasInterrupted = false;
    this.disturbanceStartedMonoMs = null;
  }

  captureCheckpoint(): DriftCheckpoint {
    return {
      resetAtMonoMs: this.resetAtMonoMs,
      distanceSinceResetM: this.distanceSinceResetM,
      interruptionStartedMonoMs: this.interruptionStartedMonoMs,
      interruptionCount: this.interruptionCount,
      lastHealthWasInterrupted: this.lastHealthWasInterrupted,
      disturbanceStartedMonoMs: this.disturbanceStartedMonoMs,
    };
  }

  restoreCheckpoint(cp: DriftCheckpoint): void {
    this.resetAtMonoMs = cp.resetAtMonoMs;
    this.distanceSinceResetM = cp.distanceSinceResetM;
    this.interruptionStartedMonoMs = cp.interruptionStartedMonoMs;
    this.interruptionCount = cp.interruptionCount;
    this.lastHealthWasInterrupted = cp.lastHealthWasInterrupted;
    this.disturbanceStartedMonoMs = cp.disturbanceStartedMonoMs;
  }

  private checkOutOfBounds(
    x: number | null,
    y: number | null,
    bounds: Bounds2D | null
  ): boolean {
    if (!bounds || x === null || y === null) return false;
    const m = this.thresholds.boundsMarginM;
    return (
      x < bounds.min_x - m ||
      x > bounds.max_x + m ||
      y < bounds.min_y - m ||
      y > bounds.max_y + m
    );
  }

  private resolvePriorityState(p: {
    isInitialized: boolean;
    sensorHealth: SensorStreamHealth;
    accuracyRadiusM: number;
    deviceReorientationFlag: boolean;
    distanceSinceResetM: number;
    timeSinceResetSec: number;
    interruptionDurationSec: number;
    disturbanceDurationSec: number;
    outOfBounds: boolean;
  }): {
    lifecycleState: PositioningLifecycleState;
    driftWarning: string | null;
    relocalizationReason: string | null;
  } {
    // 1. Not initialized
    if (!p.isInitialized) {
      return {
        lifecycleState: "WAITING_FOR_QR",
        driftWarning: null,
        relocalizationReason: "Initialize position to begin tracking.",
      };
    }

    // 2. Sensor unavailable or permission denied
    if (
      p.sensorHealth === "unavailable" ||
      p.sensorHealth === "permission_denied"
    ) {
      return {
        lifecycleState: "SENSOR_UNAVAILABLE",
        driftWarning: `Sensor stream ${p.sensorHealth}.`,
        relocalizationReason: "Restore motion sensors to resume tracking.",
      };
    }

    // 3. POSITION_LOST (highest tracking-severity tier)
    if (p.accuracyRadiusM > this.thresholds.lostRadiusM) {
      return {
        lifecycleState: "POSITION_LOST",
        driftWarning: `Uncertainty ${p.accuracyRadiusM.toFixed(1)} m exceeds ${this.thresholds.lostRadiusM} m.`,
        relocalizationReason: "Position uncertainty exceeded lost threshold.",
      };
    }
    if (p.interruptionDurationSec > this.thresholds.maxStreamOutageSec) {
      return {
        lifecycleState: "POSITION_LOST",
        driftWarning: `Sensor stream interrupted for ${p.interruptionDurationSec.toFixed(1)} s.`,
        relocalizationReason: "Prolonged sensor stream outage.",
      };
    }

    // 4. RELOCALIZATION_REQUIRED
    if (p.accuracyRadiusM > this.thresholds.relocalizationRadiusM) {
      return {
        lifecycleState: "RELOCALIZATION_REQUIRED",
        driftWarning: `Uncertainty ${p.accuracyRadiusM.toFixed(1)} m exceeds ${this.thresholds.relocalizationRadiusM} m.`,
        relocalizationReason: "Accumulated drift requires relocalization.",
      };
    }
    if (p.distanceSinceResetM > this.thresholds.maxDistanceSinceResetM) {
      return {
        lifecycleState: "RELOCALIZATION_REQUIRED",
        driftWarning: `Walked ${p.distanceSinceResetM.toFixed(1)} m without anchor correction.`,
        relocalizationReason: "Maximum unanchored walking distance exceeded.",
      };
    }
    if (p.timeSinceResetSec > this.thresholds.maxElapsedSinceResetSec) {
      return {
        lifecycleState: "RELOCALIZATION_REQUIRED",
        driftWarning: `Elapsed ${p.timeSinceResetSec.toFixed(0)} s without anchor correction.`,
        relocalizationReason: "Maximum elapsed time without relocalization exceeded.",
      };
    }
    if (p.outOfBounds) {
      return {
        lifecycleState: "RELOCALIZATION_REQUIRED",
        driftWarning: "Estimated position drifted outside floor bounds.",
        relocalizationReason: "Position out of floor bounds.",
      };
    }

    // 5. LOW_CONFIDENCE
    if (p.accuracyRadiusM > this.thresholds.lowConfidenceRadiusM) {
      return {
        lifecycleState: "LOW_CONFIDENCE",
        driftWarning: `Uncertainty ${p.accuracyRadiusM.toFixed(1)} m exceeds ${this.thresholds.lowConfidenceRadiusM} m.`,
        relocalizationReason: null,
      };
    }
    if (p.deviceReorientationFlag) {
      return {
        lifecycleState: "LOW_CONFIDENCE",
        driftWarning: "Device reorientation detected; heading uncertainty elevated.",
        relocalizationReason: null,
      };
    }
    if (p.disturbanceDurationSec > this.thresholds.maxMagneticDisturbanceSec) {
      return {
        lifecycleState: "LOW_CONFIDENCE",
        driftWarning: `Sustained magnetic disturbance (${p.disturbanceDurationSec.toFixed(1)} s).`,
        relocalizationReason: null,
      };
    }

    // 6. Healthy tracking
    return {
      lifecycleState: "TRACKING",
      driftWarning: null,
      relocalizationReason: null,
    };
  }
}
