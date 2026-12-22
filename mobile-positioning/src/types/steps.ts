import type { AccelerationSource } from "./sensors.ts";

export type WalkingState = "stationary" | "walking" | "irregular";

export interface StepEvent {
  /** Monotonically increasing step counter (1-based). */
  stepIndex: number;
  /** Monotonic timestamp (ms) at peak detection. */
  timestampMonotonicMs: number;
  /** Unix epoch UTC integer ms at peak detection. */
  timestampUtcMs: number;
  /** Time since previous accepted step (ms), or null for the first step. */
  periodMs: number | null;
  /** Band-pass filtered acceleration peak (m/s^2). */
  peakAccelMs2: number;
  /** Preceding band-pass filtered acceleration valley (m/s^2). */
  valleyAccelMs2: number;
  /** Peak-to-valley dynamic acceleration swing (m/s^2). */
  amplitudeMs2: number;
  /** Detection quality score in [0, 1] from amplitude, cadence, and shock checks. */
  quality: number;
  /** Source acceleration stream used for this detection. */
  accelerationSource: AccelerationSource;
  /** Walking state evaluated after accepting this step. */
  walkingState: WalkingState;
}

export type StepLengthMethod = "weinberg_default" | "weinberg_calibrated";

export interface StepLengthEstimate {
  /** Estimated step length in meters, clamped to physiological bounds. */
  stepLengthM: number;
  /** 1-sigma uncertainty of this step length estimate in meters. */
  uncertaintyM: number;
  /** Whether default or calibrated Weinberg coefficient was used. */
  method: StepLengthMethod;
  /** Weinberg coefficient K applied for this step. */
  calibrationFactorK: number;
  /** True if raw Weinberg output hit min/max bounds and was clamped. */
  clamped: boolean;
}

export interface StepDetectorConfig {
  /** High-pass cutoff frequency (Hz) to remove residual DC drift. */
  highPassCutoffHz?: number;
  /** Low-pass cutoff frequency (Hz) to suppress taps and sensor noise. */
  lowPassCutoffHz?: number;
  /** Low-pass time constant (s) for gravity vector estimation. */
  gravityTimeConstantSec?: number;
  /** Minimum filtered peak acceleration (m/s^2) required for a valid step. */
  minPeakAccelMs2?: number;
  /** Minimum peak-to-valley swing (m/s^2) required for a valid step. */
  minAmplitudeMs2?: number;
  /** Drop from candidate peak (m/s^2) required to confirm a local maximum. */
  peakDropHysteresisMs2?: number;
  /** Upper filtered peak bound (m/s^2); higher spikes rejected as shakes/drops. */
  maxPeakAccelMs2?: number;
  /** Upper peak-to-valley swing bound (m/s^2); higher rejected as shock. */
  maxAmplitudeMs2?: number;
  /** Minimum inter-step interval (ms) to reject duplicate heel-strike bounces. */
  minStepIntervalMs?: number;
  /** Maximum inter-step interval (ms) considered continuous walking. */
  maxStepIntervalMs?: number;
  /** Time without steps (ms) before returning to stationary (with low variance). */
  stationaryTimeoutMs?: number;
  /** Filtered signal variance threshold (m^2/s^4) below which device is considered still. */
  stationaryVarianceThreshold?: number;
  /** Maximum period coefficient of variation (std/mean) allowed for steady "walking". */
  maxWalkingPeriodCv?: number;
  /** Nominal fallback dt (s) used only when browser timer yields dtSec === null after init. */
  fallbackDtSec?: number;
}

export interface StepLengthConfig {
  /** Optional visitor height (m) used to seed K cautiously when uncalibrated. */
  userHeightM?: number;
  /** Explicit initial Weinberg coefficient K (overrides height seed). */
  initialK?: number;
  /** Minimum physiologically plausible step length (m). */
  minStepLengthM?: number;
  /** Maximum physiologically plausible step length (m). */
  maxStepLengthM?: number;
  /** Relative 1-sigma uncertainty before calibration (fraction of step length). */
  uncalibratedRelSigma?: number;
  /** Relative 1-sigma uncertainty after calibration (fraction of step length). */
  calibratedRelSigma?: number;
  /** Blending rate (0, 1] used when updating K from calibration measurements. */
  calibrationAdaptRate?: number;
}

export interface StepCalibrationResult {
  accepted: boolean;
  reason?: string;
  previousK: number;
  updatedK: number;
  observedK: number | null;
  stepsUsed: number;
}

export interface StepPipelineSnapshot {
  stepCount: number;
  walkingState: WalkingState;
  cadenceStepsPerMin: number;
  lastStep: StepEvent | null;
  lastStepLength: StepLengthEstimate | null;
  /** Cumulative scalar stride distance (m) — NOT 2D X/Y position. */
  cumulativeDistanceM: number;
  /** Total 1-sigma uncertainty accumulated in scalar distance (RSS, m). */
  cumulativeDistanceSigmaM: number;
  rejectedFalseSteps: number;
  rejectedDuplicateSteps: number;
  filteredAccelMs2: number;
  signalVariance: number;
  calibrationFactorK: number;
  isCalibrated: boolean;
  updatedAtUtcMs: number;
}
