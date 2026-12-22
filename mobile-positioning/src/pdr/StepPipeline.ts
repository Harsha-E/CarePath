import { StepDetector } from "./StepDetector.ts";
import { StepLengthEstimator } from "./StepLengthEstimator.ts";
import type { MotionSample } from "../types/sensors.ts";
import type {
  StepCalibrationResult,
  StepDetectorConfig,
  StepEvent,
  StepLengthConfig,
  StepLengthEstimate,
  StepPipelineSnapshot,
} from "../types/steps.ts";

export interface StepPipelineOptions {
  detectorConfig?: StepDetectorConfig;
  lengthConfig?: StepLengthConfig;
}

export interface StepPipelineListener {
  onStep?: (event: StepEvent, length: StepLengthEstimate) => void;
  onSnapshot?: (snapshot: StepPipelineSnapshot) => void;
}

const MAX_CALIBRATION_AMPLITUDES = 200;

/**
 * Wires Phase 1 normalized `MotionSample` readings through Phase 2
 * `StepDetector` and `StepLengthEstimator`.
 *
 * Strictly Phase 2: computes scalar step counts, walking state, cadence, and
 * estimated stride distances — NO heading estimation, sensor fusion, 2D X/Y
 * coordinates, or QR anchoring yet.
 */
export class StepPipeline {
  private readonly detector: StepDetector;
  private estimator: StepLengthEstimator;
  private readonly stepListeners = new Set<
    (event: StepEvent, length: StepLengthEstimate) => void
  >();
  private readonly snapshotListeners = new Set<
    (snapshot: StepPipelineSnapshot) => void
  >();

  private lastStep: StepEvent | null = null;
  private lastStepLength: StepLengthEstimate | null = null;
  private cumulativeDistanceM = 0;
  private cumulativeDistanceVarM2 = 0;
  private updatedAtUtcMs = 0;
  private lastEmitMonoMs = -Infinity;

  // Bounded buffer of step amplitudes only during an active manual calibration session.
  private calibrationBuffer: Array<Pick<StepEvent, "amplitudeMs2">> | null = null;

  constructor(options: StepPipelineOptions = {}) {
    this.detector = new StepDetector(options.detectorConfig);
    this.estimator = new StepLengthEstimator(options.lengthConfig);
  }

  subscribe(listener: StepPipelineListener): () => void {
    if (listener.onStep) this.stepListeners.add(listener.onStep);
    if (listener.onSnapshot) {
      this.snapshotListeners.add(listener.onSnapshot);
      listener.onSnapshot(this.getSnapshot());
    }
    return () => {
      if (listener.onStep) this.stepListeners.delete(listener.onStep);
      if (listener.onSnapshot) this.snapshotListeners.delete(listener.onSnapshot);
    };
  }

  getSnapshot(): StepPipelineSnapshot {
    const rejected = this.detector.getRejectedCounts();
    return {
      stepCount: this.detector.getStepCount(),
      walkingState: this.detector.getWalkingState(),
      cadenceStepsPerMin: this.detector.getCadenceStepsPerMin(),
      lastStep: this.lastStep,
      lastStepLength: this.lastStepLength,
      cumulativeDistanceM: Math.round(this.cumulativeDistanceM * 1000) / 1000,
      cumulativeDistanceSigmaM:
        Math.round(Math.sqrt(this.cumulativeDistanceVarM2) * 1000) / 1000,
      rejectedFalseSteps: rejected.falseSteps,
      rejectedDuplicateSteps: rejected.duplicateSteps,
      filteredAccelMs2:
        Math.round(this.detector.getLastFilteredAccelMs2() * 1000) / 1000,
      signalVariance:
        Math.round(this.detector.getSignalVariance() * 1000) / 1000,
      calibrationFactorK:
        Math.round(this.estimator.getCalibrationFactorK() * 10000) / 10000,
      isCalibrated: this.estimator.isCalibrated(),
      updatedAtUtcMs: this.updatedAtUtcMs,
    };
  }

  processMotion(sample: MotionSample): StepEvent | null {
    this.updatedAtUtcMs = sample.timestampUtcMs;
    const step = this.detector.processSample(sample);
    if (step) {
      const length = this.estimator.estimate(step);
      this.lastStep = step;
      this.lastStepLength = length;
      this.cumulativeDistanceM += length.stepLengthM;
      this.cumulativeDistanceVarM2 += length.uncertaintyM ** 2;

      if (this.calibrationBuffer) {
        this.calibrationBuffer.push({ amplitudeMs2: step.amplitudeMs2 });
        if (this.calibrationBuffer.length > MAX_CALIBRATION_AMPLITUDES) {
          this.calibrationBuffer.shift();
        }
      }

      for (const listener of this.stepListeners) {
        listener(step, length);
      }
      this.emitSnapshot(sample.timestampMonotonicMs, true);
      return step;
    }

    this.emitSnapshot(sample.timestampMonotonicMs, false);
    return null;
  }

  configureUserHeight(userHeightM: number | undefined): void {
    this.estimator = new StepLengthEstimator({ userHeightM });
    this.emitSnapshot(this.lastEmitMonoMs, true);
  }

  startCalibration(): void {
    this.calibrationBuffer = [];
  }

  finishCalibration(knownDistanceM: number): StepCalibrationResult {
    const buffer = this.calibrationBuffer ?? [];
    this.calibrationBuffer = null;
    const result = this.estimator.calibrate(knownDistanceM, buffer);
    this.emitSnapshot(this.lastEmitMonoMs, true);
    return result;
  }

  cancelCalibration(): void {
    this.calibrationBuffer = null;
  }

  reset(): void {
    this.detector.reset();
    this.lastStep = null;
    this.lastStepLength = null;
    this.cumulativeDistanceM = 0;
    this.cumulativeDistanceVarM2 = 0;
    this.calibrationBuffer = null;
    this.lastEmitMonoMs = -Infinity;
    this.emitSnapshot(-Infinity, true);
    this.lastEmitMonoMs = -Infinity;
  }

  private emitSnapshot(nowMonoMs: number, force: boolean): void {
    if (this.snapshotListeners.size === 0) return;
    if (!force && nowMonoMs - this.lastEmitMonoMs < 150) return;
    this.lastEmitMonoMs = nowMonoMs;
    const snapshot = this.getSnapshot();
    for (const listener of this.snapshotListeners) {
      listener(snapshot);
    }
  }
}
