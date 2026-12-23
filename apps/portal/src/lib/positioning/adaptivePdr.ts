/**
 * Adaptive Pedestrian Dead Reckoning (PDR) Step Detector & Stride Estimator
 *
 * Adapted algorithmically from standard smartphone PDR techniques (Weinberg stride
 * model + adaptive peak-to-valley energy gating, compatible with MIT-licensed
 * Navigine/Indoor-Positioning pedometer concepts).
 *
 * Features:
 * - Low-pass gravity baseline removal (handles gravity-included DeviceMotionEvent).
 * - Adaptive peak threshold + peak-to-valley rejection (blocks shaking/desk taps).
 * - Weinberg stride estimator: stride = k * (aMax - aMin)^0.25, clamped safely.
 * - Carry-mode heuristic: "hand" vs "pocket" vs "unknown".
 * - Per-step confidence score & accumulated horizontal uncertainty growth.
 */

export type PhoneCarryMode = "hand" | "pocket" | "unknown";

export interface DetectedStepEvent {
  stepIndex: number;
  strideM: number;
  confidence: number;
  carryMode: PhoneCarryMode;
  peakAccelMs2: number;
  valleyAccelMs2: number;
  timestampMs: number;
}

export interface AdaptivePdrOptions {
  defaultStrideM?: number;
  minStrideM?: number;
  maxStrideM?: number;
  weinbergK?: number;
  baseThresholdMs2?: number;
  minStepIntervalMs?: number;
  maxStepIntervalMs?: number;
}

export class AdaptivePdrEngine {
  private readonly minStrideM: number;
  private readonly maxStrideM: number;
  private readonly weinbergK: number;
  private readonly baseThreshold: number;
  private readonly minIntervalMs: number;
  private readonly maxIntervalMs: number;
  private defaultStrideM: number;

  private gravity = 9.81;
  private prevAbove = false;
  private windowMax = 0;
  private windowMin = 0;
  private steps = 0;
  private totalDistanceM = 0;
  private lastStepAtMs = 0;
  private carryMode: PhoneCarryMode = "unknown";
  private recentEnergies: number[] = [];

  constructor(options: AdaptivePdrOptions = {}) {
    this.defaultStrideM = options.defaultStrideM ?? 0.72;
    this.minStrideM = options.minStrideM ?? 0.42;
    this.maxStrideM = options.maxStrideM ?? 1.05;
    this.weinbergK = options.weinbergK ?? 0.48;
    this.baseThreshold = options.baseThresholdMs2 ?? 1.15;
    this.minIntervalMs = options.minStepIntervalMs ?? 290;
    this.maxIntervalMs = options.maxStepIntervalMs ?? 1800;
  }

  /**
   * Process one accelerometer sample (m/s^2).
   * Returns a DetectedStepEvent on a valid step, or null otherwise.
   */
  processSample(ax: number, ay: number, az: number, timestampMs: number): DetectedStepEvent | null {
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return null;
    const mag = Math.sqrt(ax * ax + ay * ay + az * az);

    // Track resting gravity slowly so walking transients stay in linearDyn
    this.gravity = this.gravity * 0.92 + mag * 0.08;
    const dyn = mag - this.gravity;

    if (dyn > this.windowMax) this.windowMax = dyn;
    if (dyn < this.windowMin) this.windowMin = dyn;

    // Adaptive threshold responds smoothly to pocket (stronger) vs hand (gentler) motion
    const avgEnergy =
      this.recentEnergies.length > 0
        ? this.recentEnergies.reduce((s, e) => s + e, 0) / this.recentEnergies.length
        : 2.2;
    const adaptiveThreshold = Math.max(
      this.baseThreshold * 0.85,
      Math.min(this.baseThreshold * 1.9, avgEnergy * 0.42)
    );

    const isAbove = dyn > adaptiveThreshold;
    const risingEdge = isAbove && !this.prevAbove;
    this.prevAbove = isAbove;

    if (!risingEdge) return null;

    const dt = this.lastStepAtMs > 0 ? timestampMs - this.lastStepAtMs : this.minIntervalMs + 1;
    if (dt < this.minIntervalMs) return null;

    // False-step rejection: require sufficient peak-to-valley swing
    const p2v = Math.max(0, this.windowMax - this.windowMin);
    if (p2v < 1.35 && this.steps > 0) {
      this.windowMax = dyn;
      this.windowMin = 0;
      return null;
    }

    // Estimate stride length via Weinberg fourth-root model
    const rawStride = p2v > 0.5 ? this.weinbergK * Math.pow(p2v, 0.25) : this.defaultStrideM;
    const strideM = Number(Math.max(this.minStrideM, Math.min(this.maxStrideM, rawStride)).toFixed(3));

    // Simple carry-mode heuristic from dynamic acceleration amplitude
    this.recentEnergies.push(p2v);
    if (this.recentEnergies.length > 8) this.recentEnergies.shift();
    const smoothEnergy =
      this.recentEnergies.reduce((s, e) => s + e, 0) / this.recentEnergies.length;
    this.carryMode = smoothEnergy > 4.2 ? "pocket" : smoothEnergy > 1.3 ? "hand" : "unknown";

    // Higher confidence when cadence is steady and peak-to-valley is crisp
    const cadenceOk = dt >= 350 && dt <= 950;
    const energyOk = p2v >= 1.8 && p2v <= 9.5;
    const confidence = Number(
      Math.max(0.35, Math.min(0.95, 0.5 + (cadenceOk ? 0.25 : 0) + (energyOk ? 0.2 : -0.1))).toFixed(2)
    );

    const peak = this.windowMax;
    const valley = this.windowMin;
    this.windowMax = 0;
    this.windowMin = 0;

    this.steps += 1;
    this.totalDistanceM = Number((this.totalDistanceM + strideM).toFixed(3));
    this.lastStepAtMs = timestampMs;

    return {
      stepIndex: this.steps,
      strideM,
      confidence,
      carryMode: this.carryMode,
      peakAccelMs2: Number(peak.toFixed(2)),
      valleyAccelMs2: Number(valley.toFixed(2)),
      timestampMs,
    };
  }

  /** Approximate 1-sigma drift uncertainty contributed by PDR distance walked (~12% uncalibrated). */
  getUncertaintyGrowthM(strideM: number, confidence: number): number {
    const baseFactor = confidence >= 0.75 ? 0.1 : 0.18;
    return Number((strideM * baseFactor).toFixed(3));
  }

  reset(): void {
    this.steps = 0;
    this.totalDistanceM = 0;
    this.lastStepAtMs = 0;
    this.prevAbove = false;
    this.windowMax = 0;
    this.windowMin = 0;
    this.recentEnergies = [];
  }

  getSummary(): { steps: number; totalDistanceM: number; carryMode: PhoneCarryMode } {
    return {
      steps: this.steps,
      totalDistanceM: this.totalDistanceM,
      carryMode: this.carryMode,
    };
  }

  setDefaultStrideM(strideM: number): void {
    if (strideM >= this.minStrideM && strideM <= this.maxStrideM) {
      this.defaultStrideM = strideM;
    }
  }
}
