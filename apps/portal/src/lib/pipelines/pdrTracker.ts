/**
 * Pipeline: Pedestrian Dead Reckoning (PDR) Auto Step & Walking-Distance Tracker
 *
 * Uses DeviceMotionEvent linear acceleration magnitude with a low-pass gravity
 * baseline and refractory peak-detection window to count steps and accumulate
 * walked distance (meters). Works cleanly on mobile browsers and gracefully
 * degrades when motion sensors are unavailable on desktop.
 */

export interface PdrState {
  steps: number;
  distanceM: number;
  strideM: number;
  lastStepAtMs: number;
  sensorActive: boolean;
}

export interface PdrStepDetectorOptions {
  strideM?: number;
  peakThresholdMs2?: number;
  minStepIntervalMs?: number;
}

export class PdrStepDetector {
  private strideM: number;
  private peakThreshold: number;
  private minIntervalMs: number;
  private gravityEstimate = 9.81;
  private prevAbove = false;
  private steps = 0;
  private lastStepAtMs = 0;

  constructor(options: PdrStepDetectorOptions = {}) {
    this.strideM = options.strideM ?? 0.72;
    this.peakThreshold = options.peakThresholdMs2 ?? 1.45;
    this.minIntervalMs = options.minStepIntervalMs ?? 280;
  }

  /**
   * Process one accelerometer sample (m/s^2, including gravity if linear is unavailable).
   * Returns `true` if a new step was detected.
   */
  processSample(ax: number, ay: number, az: number, timestampMs: number): boolean {
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return false;
    const mag = Math.sqrt(ax * ax + ay * ay + az * az);
    // Low-pass filter tracks resting gravity (~9.81 m/s^2)
    this.gravityEstimate = this.gravityEstimate * 0.9 + mag * 0.1;
    const linearDyn = mag - this.gravityEstimate;

    const isAbove = linearDyn > this.peakThreshold;
    const risingEdge = isAbove && !this.prevAbove;
    this.prevAbove = isAbove;

    if (risingEdge && timestampMs - this.lastStepAtMs >= this.minIntervalMs) {
      this.steps += 1;
      this.lastStepAtMs = timestampMs;
      return true;
    }
    return false;
  }

  manualStep(timestampMs = Date.now()): void {
    this.steps += 1;
    this.lastStepAtMs = timestampMs;
  }

  reset(): void {
    this.steps = 0;
    this.lastStepAtMs = 0;
    this.prevAbove = false;
  }

  setStrideM(strideM: number): void {
    if (strideM > 0.3 && strideM < 1.3) this.strideM = strideM;
  }

  getState(sensorActive: boolean): PdrState {
    return {
      steps: this.steps,
      distanceM: Number((this.steps * this.strideM).toFixed(2)),
      strideM: this.strideM,
      lastStepAtMs: this.lastStepAtMs,
      sensorActive,
    };
  }
}
