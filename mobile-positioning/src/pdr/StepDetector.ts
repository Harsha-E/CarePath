import { vec3Magnitude } from "../sensors/DeviceOrientationFrame.ts";
import type { MotionSample, Vec3 } from "../types/sensors.ts";
import type {
  StepDetectorConfig,
  StepEvent,
  WalkingState,
} from "../types/steps.ts";

const DEFAULT_CONFIG: Required<StepDetectorConfig> = {
  highPassCutoffHz: 0.5,
  lowPassCutoffHz: 3.5,
  gravityTimeConstantSec: 0.8,
  minPeakAccelMs2: 0.45,
  minAmplitudeMs2: 0.9,
  peakDropHysteresisMs2: 0.25,
  maxPeakAccelMs2: 8.0,
  maxAmplitudeMs2: 14.0,
  minStepIntervalMs: 300,
  maxStepIntervalMs: 1800,
  stationaryTimeoutMs: 2200,
  stationaryVarianceThreshold: 0.08,
  maxWalkingPeriodCv: 0.25,
  fallbackDtSec: 0.02,
};

const MAX_RECENT_PERIODS = 6;
const VARIANCE_WINDOW_MS = 1500;
const MAX_VARIANCE_SAMPLES = 120;
const MIN_VARIANCE_SAMPLES = 4;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

interface VarianceEntry {
  tMs: number;
  v: number;
}

/**
 * Accelerometer-based walking step detector and walking-state classifier.
 *
 * Orientation handling:
 * - Prefers projecting linear acceleration onto the low-pass filtered gravity
 *   unit vector when `accelerationIncludingGravity` is also available, avoiding
 *   full-wave rectification double peaks while remaining orientation-independent.
 * - Uses gravity-subtracted magnitude `|a_total| - LP(|a_total|)` when only
 *   `including_gravity` is provided.
 * - Falls back to DC-removed linear magnitude `|a_lin| - LP(|a_lin|)` when a
 *   device supplies linear acceleration without gravity.
 *
 * Pure TypeScript (no DOM/React dependencies). Stores only bounded rolling
 * diagnostics — no persistent visitor movement history.
 */
export class StepDetector {
  private readonly cfg: Required<StepDetectorConfig>;

  private initialized = false;
  private gravityVec: Vec3 | null = null;
  private gravityMag = 9.81;
  private hpPrevInput = 0;
  private hpPrevOutput = 0;
  private lpOutput = 0;

  private lastFiltered = 0;
  private trend: "rising" | "falling" = "falling";
  private candidatePeak = 0;
  private candidatePeakMonoMs = 0;
  private candidatePeakUtcMs = 0;
  private candidatePeakSource: MotionSample["accelerationSource"] = "none";
  private candidateValley = 0;
  private currentValley = 0;
  private peakArmed = false;

  private stepCount = 0;
  private lastStepMonoMs: number | null = null;
  private lastShockMonoMs: number | null = null;
  private recentPeriodsMs: number[] = [];
  private varianceWindow: VarianceEntry[] = [];
  private rejectedFalseSteps = 0;
  private rejectedDuplicateSteps = 0;
  private walkingState: WalkingState = "stationary";

  constructor(config: StepDetectorConfig = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...config };
  }

  getStepCount(): number {
    return this.stepCount;
  }

  getWalkingState(): WalkingState {
    return this.walkingState;
  }

  getCadenceStepsPerMin(): number {
    if (this.recentPeriodsMs.length === 0) return 0;
    const meanMs =
      this.recentPeriodsMs.reduce((sum, p) => sum + p, 0) /
      this.recentPeriodsMs.length;
    if (meanMs <= 0) return 0;
    return Math.round((60000 / meanMs) * 10) / 10;
  }

  getRejectedCounts(): { falseSteps: number; duplicateSteps: number } {
    return {
      falseSteps: this.rejectedFalseSteps,
      duplicateSteps: this.rejectedDuplicateSteps,
    };
  }

  getLastFilteredAccelMs2(): number {
    return this.lastFiltered;
  }

  getSignalVariance(): number {
    if (this.varianceWindow.length < MIN_VARIANCE_SAMPLES) return 0;
    const n = this.varianceWindow.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.varianceWindow[i].v;
    const mean = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const d = this.varianceWindow[i].v - mean;
      sq += d * d;
    }
    return sq / n;
  }

  reset(): void {
    this.initialized = false;
    this.gravityVec = null;
    this.gravityMag = 9.81;
    this.hpPrevInput = 0;
    this.hpPrevOutput = 0;
    this.lpOutput = 0;
    this.lastFiltered = 0;
    this.trend = "falling";
    this.candidatePeak = 0;
    this.candidatePeakMonoMs = 0;
    this.candidatePeakUtcMs = 0;
    this.candidatePeakSource = "none";
    this.candidateValley = 0;
    this.currentValley = 0;
    this.peakArmed = false;
    this.stepCount = 0;
    this.lastStepMonoMs = null;
    this.lastShockMonoMs = null;
    this.recentPeriodsMs = [];
    this.varianceWindow = [];
    this.rejectedFalseSteps = 0;
    this.rejectedDuplicateSteps = 0;
    this.walkingState = "stationary";
  }

  /**
   * Process one normalized MotionSample. Returns a `StepEvent` when a valid
   * walking step is confirmed, otherwise `null`.
   */
  processSample(sample: MotionSample): StepEvent | null {
    if (sample.accelerationSource === "none") {
      return null;
    }

    const dtSec =
      sample.dtSec !== null && sample.dtSec > 0
        ? sample.dtSec
        : this.cfg.fallbackDtSec;

    const dynamicSignal = this.extractDynamicAccel(sample, dtSec);
    if (!Number.isFinite(dynamicSignal)) {
      return null;
    }

    const filtered = this.bandPassFilter(dynamicSignal, dtSec);
    this.recordVariance(sample.timestampMonotonicMs, filtered);

    let stepEvent: StepEvent | null = null;
    if (!this.initialized) {
      this.initialized = true;
      this.lastFiltered = filtered;
      this.currentValley = filtered;
      this.candidateValley = filtered;
      this.updateWalkingState(sample.timestampMonotonicMs);
      return null;
    }

    const rising = filtered >= this.lastFiltered;

    if (rising) {
      if (this.trend === "falling") {
        // Local minimum confirmed.
        this.currentValley = this.lastFiltered;
      }
      if (filtered >= this.cfg.minPeakAccelMs2) {
        if (!this.peakArmed || filtered > this.candidatePeak) {
          this.candidatePeak = filtered;
          this.candidatePeakMonoMs = sample.timestampMonotonicMs;
          this.candidatePeakUtcMs = sample.timestampUtcMs;
          this.candidatePeakSource = sample.accelerationSource;
          this.candidateValley = this.currentValley;
          this.peakArmed = true;
        }
      }
      this.trend = "rising";
    } else {
      if (this.peakArmed) {
        const dropFromPeak = this.candidatePeak - filtered;
        if (dropFromPeak >= this.cfg.peakDropHysteresisMs2) {
          stepEvent = this.evaluateCandidatePeak();
          this.peakArmed = false;
          this.currentValley = filtered;
        }
      } else {
        this.currentValley = Math.min(this.currentValley, filtered);
      }
      this.trend = "falling";
    }

    this.lastFiltered = filtered;
    this.updateWalkingState(sample.timestampMonotonicMs);
    if (stepEvent) {
      stepEvent.walkingState = this.walkingState;
    }
    return stepEvent;
  }

  private extractDynamicAccel(sample: MotionSample, dtSec: number): number {
    const gAlpha = dtSec / (this.cfg.gravityTimeConstantSec + dtSec);

    if (
      sample.accelerationSource === "linear" &&
      sample.accelerationIncludingGravity
    ) {
      // Derive instantaneous gravity vector from (total - linear) so
      // projection onto world-up works regardless of how the phone is held.
      const gInst: Vec3 = {
        x: sample.accelerationIncludingGravity.x - sample.acceleration.x,
        y: sample.accelerationIncludingGravity.y - sample.acceleration.y,
        z: sample.accelerationIncludingGravity.z - sample.acceleration.z,
      };
      if (!this.gravityVec) {
        this.gravityVec = { ...gInst };
      } else {
        this.gravityVec = {
          x: this.gravityVec.x + gAlpha * (gInst.x - this.gravityVec.x),
          y: this.gravityVec.y + gAlpha * (gInst.y - this.gravityVec.y),
          z: this.gravityVec.z + gAlpha * (gInst.z - this.gravityVec.z),
        };
      }
      const gMag = vec3Magnitude(this.gravityVec);
      if (gMag > 1.0) {
        const gUnit: Vec3 = {
          x: this.gravityVec.x / gMag,
          y: this.gravityVec.y / gMag,
          z: this.gravityVec.z / gMag,
        };
        return dot(sample.acceleration, gUnit);
      }
      return vec3Magnitude(sample.acceleration);
    }

    if (sample.accelerationSource === "including_gravity") {
      const mag = vec3Magnitude(sample.acceleration);
      if (!this.initialized) {
        this.gravityMag = mag;
      } else {
        this.gravityMag += gAlpha * (mag - this.gravityMag);
      }
      return mag - this.gravityMag;
    }

    // Linear-only fallback without gravity vector (magnitude may rectify pure sines).
    return vec3Magnitude(sample.acceleration);
  }

  private bandPassFilter(input: number, dtSec: number): number {
    if (!this.initialized) {
      this.hpPrevInput = input;
      this.hpPrevOutput = 0;
      this.lpOutput = 0;
      return 0;
    }

    // 1st-order high-pass filter
    const tauHp = 1 / (2 * Math.PI * this.cfg.highPassCutoffHz);
    const alphaHp = tauHp / (tauHp + dtSec);
    const hp = alphaHp * (this.hpPrevOutput + input - this.hpPrevInput);
    this.hpPrevInput = input;
    this.hpPrevOutput = hp;

    // 1st-order low-pass filter
    const tauLp = 1 / (2 * Math.PI * this.cfg.lowPassCutoffHz);
    const alphaLp = dtSec / (tauLp + dtSec);
    this.lpOutput += alphaLp * (hp - this.lpOutput);
    return this.lpOutput;
  }

  private evaluateCandidatePeak(): StepEvent | null {
    const peak = this.candidatePeak;
    const valley = Math.min(this.candidateValley, 0);
    const amplitude = peak - valley;

    // Reject extreme shock / phone shake / drop spikes.
    if (
      peak > this.cfg.maxPeakAccelMs2 ||
      amplitude > this.cfg.maxAmplitudeMs2
    ) {
      this.rejectedFalseSteps += 1;
      this.lastShockMonoMs = this.candidatePeakMonoMs;
      return null;
    }

    // Reject low-amplitude jitter / hand tremor.
    if (
      peak < this.cfg.minPeakAccelMs2 ||
      amplitude < this.cfg.minAmplitudeMs2
    ) {
      this.rejectedFalseSteps += 1;
      return null;
    }

    // Reject duplicate detections inside the physiological refractory window.
    let periodMs: number | null = null;
    if (this.lastStepMonoMs !== null) {
      const deltaMs = this.candidatePeakMonoMs - this.lastStepMonoMs;
      if (deltaMs < this.cfg.minStepIntervalMs) {
        this.rejectedDuplicateSteps += 1;
        return null;
      }
      if (deltaMs <= this.cfg.maxStepIntervalMs) {
        periodMs = deltaMs;
        this.recentPeriodsMs.push(deltaMs);
        if (this.recentPeriodsMs.length > MAX_RECENT_PERIODS) {
          this.recentPeriodsMs.shift();
        }
      } else {
        // Long pause: restart cadence regularity history for the new bout.
        this.recentPeriodsMs = [];
      }
    }

    this.stepCount += 1;
    this.lastStepMonoMs = this.candidatePeakMonoMs;

    const quality = this.computeQuality(peak, amplitude, periodMs);

    return {
      stepIndex: this.stepCount,
      timestampMonotonicMs: this.candidatePeakMonoMs,
      timestampUtcMs: this.candidatePeakUtcMs,
      periodMs,
      peakAccelMs2: peak,
      valleyAccelMs2: valley,
      amplitudeMs2: amplitude,
      quality,
      accelerationSource: this.candidatePeakSource,
      walkingState: this.walkingState,
    };
  }

  private computeQuality(
    peak: number,
    amplitude: number,
    periodMs: number | null
  ): number {
    // Amplitude score: highest in typical walking range (~1.2 - 5.0 m/s^2 swing).
    const ampScore = clamp(
      (amplitude - this.cfg.minAmplitudeMs2) / 1.5,
      0.2,
      1.0
    );
    const shockPenalty =
      peak > this.cfg.maxPeakAccelMs2 * 0.7 ? 0.25 : 0;

    // Cadence regularity score against recent valid steps.
    let cadenceScore = 0.7;
    if (periodMs !== null && this.recentPeriodsMs.length >= 2) {
      const cv = this.computePeriodCv();
      cadenceScore = clamp(1 - cv / 0.5, 0.25, 1.0);
    }

    return Math.round(clamp(0.55 * ampScore + 0.45 * cadenceScore - shockPenalty, 0, 1) * 100) / 100;
  }

  private computePeriodCv(): number {
    if (this.recentPeriodsMs.length < 2) return 0;
    const n = this.recentPeriodsMs.length;
    const mean = this.recentPeriodsMs.reduce((s, v) => s + v, 0) / n;
    if (mean <= 0) return 1;
    const variance =
      this.recentPeriodsMs.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
    return Math.sqrt(variance) / mean;
  }

  private recordVariance(nowMs: number, value: number): void {
    this.varianceWindow.push({ tMs: nowMs, v: value });
    if (this.varianceWindow.length > MAX_VARIANCE_SAMPLES) {
      this.varianceWindow.shift();
    }
    const cutoff = nowMs - VARIANCE_WINDOW_MS;
    while (
      this.varianceWindow.length > 0 &&
      this.varianceWindow[0].tMs < cutoff
    ) {
      this.varianceWindow.shift();
    }
  }

  private updateWalkingState(nowMs: number): void {
    const variance = this.getSignalVariance();
    const timeSinceStepMs =
      this.lastStepMonoMs !== null ? nowMs - this.lastStepMonoMs : Infinity;
    const recentShock =
      this.lastShockMonoMs !== null && nowMs - this.lastShockMonoMs < 1500;

    if (recentShock) {
      this.walkingState = "irregular";
      return;
    }

    if (
      timeSinceStepMs > this.cfg.stationaryTimeoutMs &&
      variance < this.cfg.stationaryVarianceThreshold
    ) {
      this.walkingState = "stationary";
      return;
    }

    if (
      timeSinceStepMs <= this.cfg.maxStepIntervalMs &&
      this.recentPeriodsMs.length >= 2 &&
      this.computePeriodCv() <= this.cfg.maxWalkingPeriodCv
    ) {
      this.walkingState = "walking";
      return;
    }

    this.walkingState = "irregular";
  }
}
