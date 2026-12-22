import {
  HeadingEstimator,
  type HeadingCheckpoint,
  type PrepareHeadingResult,
  type PreparedHeadingUpdate,
} from "./HeadingEstimator.ts";
import type {
  BuildingHeadingCalibration,
  HeadingEstimatorConfig,
  HeadingReference,
  HeadingSnapshot,
} from "../types/heading.ts";
import type {
  MagnetometerSample,
  MotionSample,
  OrientationSample,
} from "../types/sensors.ts";
import type { WalkingState } from "../types/steps.ts";

export interface HeadingPipelineListener {
  onSnapshot?: (snapshot: HeadingSnapshot) => void;
}

/**
 * Pure TypeScript pipeline wiring Phase 1 normalized motion, orientation,
 * magnetometer readings, and Phase 2 `WalkingState` into `HeadingEstimator`.
 *
 * Strictly Phase 3: produces device/walking heading & reliability diagnostics.
 * Does NOT compute 2D X/Y coordinates or perform QR relocalization.
 */
export class HeadingPipeline {
  private readonly estimator: HeadingEstimator;
  private readonly snapshotListeners = new Set<
    (snapshot: HeadingSnapshot) => void
  >();
  private lastEmitMonoMs = -Infinity;
  private lastMonoMs: number | undefined = undefined;

  constructor(config: HeadingEstimatorConfig = {}) {
    this.estimator = new HeadingEstimator(config);
  }

  subscribe(listener: HeadingPipelineListener): () => void {
    if (listener.onSnapshot) {
      this.snapshotListeners.add(listener.onSnapshot);
      listener.onSnapshot(this.getSnapshot());
    }
    return () => {
      if (listener.onSnapshot) {
        this.snapshotListeners.delete(listener.onSnapshot);
      }
    };
  }

  getSnapshot(): HeadingSnapshot {
    return this.estimator.getSnapshot(this.lastMonoMs);
  }

  setWalkingState(state: WalkingState): void {
    this.estimator.setWalkingState(state);
  }

  setBuildingCalibration(cal: BuildingHeadingCalibration): void {
    this.estimator.setBuildingCalibration(cal);
    this.emitSnapshot(this.lastMonoMs ?? -Infinity, true);
  }

  resetToKnownHeading(
    headingDeg: number,
    reference: HeadingReference,
    accuracyDeg = 5.0
  ): void {
    this.estimator.resetToKnownHeading(headingDeg, reference, accuracyDeg);
    this.emitSnapshot(this.lastMonoMs ?? -Infinity, true);
  }

  prepareAnchorHeadingUpdate(params: {
    headingDeg: number;
    buildingCalibration: BuildingHeadingCalibration;
    accuracyDeg?: number;
  }): PrepareHeadingResult {
    return this.estimator.prepareAnchorHeadingUpdate(params);
  }

  commitPreparedHeadingUpdate(prepared: PreparedHeadingUpdate): void {
    this.estimator.commitPreparedHeadingUpdate(prepared);
    this.emitSnapshot(this.lastMonoMs ?? -Infinity, true);
  }

  captureCheckpoint(): HeadingCheckpoint {
    return this.estimator.captureCheckpoint();
  }

  restoreCheckpoint(cp: HeadingCheckpoint): void {
    this.estimator.restoreCheckpoint(cp);
    this.emitSnapshot(this.lastMonoMs ?? -Infinity, true);
  }

  clearReorientationFlag(): void {
    this.estimator.clearReorientationFlag();
    this.emitSnapshot(this.lastMonoMs ?? -Infinity, true);
  }

  processMotion(sample: MotionSample): void {
    this.lastMonoMs = sample.timestampMonotonicMs;
    this.estimator.processMotion(sample);
    this.emitSnapshot(sample.timestampMonotonicMs, false);
  }

  processOrientation(sample: OrientationSample): void {
    this.lastMonoMs = sample.timestampMonotonicMs;
    this.estimator.processOrientation(sample);
    this.emitSnapshot(sample.timestampMonotonicMs, false);
  }

  processMagnetometer(sample: MagnetometerSample): void {
    this.lastMonoMs = sample.timestampMonotonicMs;
    this.estimator.processMagnetometer(sample);
    this.emitSnapshot(sample.timestampMonotonicMs, false);
  }

  reset(): void {
    this.estimator.reset();
    this.lastMonoMs = undefined;
    this.lastEmitMonoMs = -Infinity;
    this.emitSnapshot(-Infinity, true);
    this.lastEmitMonoMs = -Infinity;
  }

  private emitSnapshot(nowMonoMs: number, force: boolean): void {
    if (this.snapshotListeners.size === 0) return;
    if (!force && nowMonoMs - this.lastEmitMonoMs < 100) return;
    this.lastEmitMonoMs = nowMonoMs;
    const snapshot = this.getSnapshot();
    for (const listener of this.snapshotListeners) {
      listener(snapshot);
    }
  }
}
