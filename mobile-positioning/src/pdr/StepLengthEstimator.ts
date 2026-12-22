import type {
  StepCalibrationResult,
  StepEvent,
  StepLengthConfig,
  StepLengthEstimate,
} from "../types/steps.ts";

const DEFAULT_WEINBERG_K = 0.5;
const REFERENCE_HEIGHT_M = 1.72;
const MIN_CALIBRATION_K = 0.25;
const MAX_CALIBRATION_K = 0.85;
const MIN_CALIBRATION_STEPS = 3;

const DEFAULT_MIN_STEP_M = 0.35;
const DEFAULT_MAX_STEP_M = 1.15;
const DEFAULT_UNCALIBRATED_REL_SIGMA = 0.15;
const DEFAULT_CALIBRATED_REL_SIGMA = 0.07;
const DEFAULT_ADAPT_RATE = 0.45;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function seedKFromHeight(heightM: number): number {
  // Cautious proportional seeding relative to reference adult height.
  const scaled = DEFAULT_WEINBERG_K * (heightM / REFERENCE_HEIGHT_M);
  return clamp(scaled, 0.32, 0.68);
}

/**
 * Weinberg empirical step-length estimator:
 *   L = K * (a_max - a_min)^(1/4)
 *
 * Supports user-height seeding, cautious calibration blending from a known
 * walked distance, physiological clamping, and explicit 1-sigma uncertainty.
 */
export class StepLengthEstimator {
  private readonly initialDefaultK: number;
  private readonly minStepLengthM: number;
  private readonly maxStepLengthM: number;
  private readonly uncalibratedRelSigma: number;
  private readonly calibratedRelSigma: number;
  private readonly adaptRate: number;

  private currentK: number;
  private calibrated = false;

  constructor(config: StepLengthConfig = {}) {
    this.minStepLengthM = config.minStepLengthM ?? DEFAULT_MIN_STEP_M;
    this.maxStepLengthM = config.maxStepLengthM ?? DEFAULT_MAX_STEP_M;
    this.uncalibratedRelSigma =
      config.uncalibratedRelSigma ?? DEFAULT_UNCALIBRATED_REL_SIGMA;
    this.calibratedRelSigma =
      config.calibratedRelSigma ?? DEFAULT_CALIBRATED_REL_SIGMA;
    this.adaptRate = clamp(config.calibrationAdaptRate ?? DEFAULT_ADAPT_RATE, 0.05, 1.0);

    if (
      config.initialK !== undefined &&
      Number.isFinite(config.initialK) &&
      config.initialK > 0
    ) {
      this.initialDefaultK = clamp(
        config.initialK,
        MIN_CALIBRATION_K,
        MAX_CALIBRATION_K
      );
    } else if (
      config.userHeightM !== undefined &&
      Number.isFinite(config.userHeightM) &&
      config.userHeightM >= 1.2 &&
      config.userHeightM <= 2.3
    ) {
      this.initialDefaultK = seedKFromHeight(config.userHeightM);
    } else {
      this.initialDefaultK = DEFAULT_WEINBERG_K;
    }

    this.currentK = this.initialDefaultK;
  }

  getCalibrationFactorK(): number {
    return this.currentK;
  }

  isCalibrated(): boolean {
    return this.calibrated;
  }

  resetCalibration(): void {
    this.currentK = this.initialDefaultK;
    this.calibrated = false;
  }

  /**
   * Estimate distance travelled for a single detected step.
   */
  estimate(step: StepEvent): StepLengthEstimate {
    const safeAmplitude = Math.max(step.amplitudeMs2, 0.01);
    const rawLengthM = this.currentK * Math.pow(safeAmplitude, 0.25);
    const clampedLengthM = clamp(
      rawLengthM,
      this.minStepLengthM,
      this.maxStepLengthM
    );
    const clamped = rawLengthM !== clampedLengthM;

    const baseRelSigma = this.calibrated
      ? this.calibratedRelSigma
      : this.uncalibratedRelSigma;
    const qualityInflation = (1 - clamp(step.quality, 0, 1)) * 0.08;
    const clampInflation = clamped ? 0.05 : 0;
    const uncertaintyM =
      clampedLengthM * (baseRelSigma + qualityInflation + clampInflation);

    return {
      stepLengthM: Math.round(clampedLengthM * 1000) / 1000,
      uncertaintyM: Math.round(uncertaintyM * 1000) / 1000,
      method: this.calibrated ? "weinberg_calibrated" : "weinberg_default",
      calibrationFactorK: Math.round(this.currentK * 10000) / 10000,
      clamped,
    };
  }

  /**
   * Cautiously calibrate K using a known walked distance (m) and the step
   * amplitudes recorded over that straight segment.
   */
  calibrate(
    knownDistanceM: number,
    steps: ReadonlyArray<Pick<StepEvent, "amplitudeMs2">>
  ): StepCalibrationResult {
    const previousK = this.currentK;

    if (!Number.isFinite(knownDistanceM) || knownDistanceM <= 0) {
      return {
        accepted: false,
        reason: "Known distance must be a positive finite number.",
        previousK,
        updatedK: previousK,
        observedK: null,
        stepsUsed: steps.length,
      };
    }

    if (steps.length < MIN_CALIBRATION_STEPS) {
      return {
        accepted: false,
        reason: `At least ${MIN_CALIBRATION_STEPS} steps are required for calibration.`,
        previousK,
        updatedK: previousK,
        observedK: null,
        stepsUsed: steps.length,
      };
    }

    let basisSum = 0;
    for (const s of steps) {
      if (!Number.isFinite(s.amplitudeMs2) || s.amplitudeMs2 <= 0) {
        return {
          accepted: false,
          reason: "Step amplitudes must all be positive finite numbers.",
          previousK,
          updatedK: previousK,
          observedK: null,
          stepsUsed: steps.length,
        };
      }
      basisSum += Math.pow(s.amplitudeMs2, 0.25);
    }

    if (basisSum <= 0) {
      return {
        accepted: false,
        reason: "Invalid step amplitude sum.",
        previousK,
        updatedK: previousK,
        observedK: null,
        stepsUsed: steps.length,
      };
    }

    const observedK = knownDistanceM / basisSum;
    if (observedK < MIN_CALIBRATION_K || observedK > MAX_CALIBRATION_K) {
      return {
        accepted: false,
        reason: `Observed factor K=${observedK.toFixed(3)} is outside plausible range [${MIN_CALIBRATION_K}, ${MAX_CALIBRATION_K}].`,
        previousK,
        updatedK: previousK,
        observedK: Math.round(observedK * 10000) / 10000,
        stepsUsed: steps.length,
      };
    }

    // Cautious exponential blend: first calibration uses adaptRate;
    // subsequent refinements blend even more conservatively (half rate).
    const blend = this.calibrated ? this.adaptRate * 0.5 : this.adaptRate;
    this.currentK = previousK + blend * (observedK - previousK);
    this.calibrated = true;

    return {
      accepted: true,
      previousK: Math.round(previousK * 10000) / 10000,
      updatedK: Math.round(this.currentK * 10000) / 10000,
      observedK: Math.round(observedK * 10000) / 10000,
      stepsUsed: steps.length,
    };
  }
}
