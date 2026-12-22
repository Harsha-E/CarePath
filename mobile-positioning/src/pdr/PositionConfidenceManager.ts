import { degToRad, radToDeg } from "../sensors/DeviceOrientationFrame.ts";
import type { HeadingSnapshot } from "../types/heading.ts";
import type {
  ConfidenceConfig,
  FusedMotionIncrement,
  Matrix3,
} from "../types/pdr.ts";
import type { SensorStreamHealth } from "../types/sensors.ts";

const DEFAULT_CONFIDENCE_CONFIG: Required<ConfidenceConfig> = {
  // 2D Rayleigh 95% circular error bound: sqrt(-2 * ln(0.05)) ≈ 2.4477
  k95: 2.4477,
  confidenceScaleM: 4.5,
  magUnavailableHealthFactor: 0.9,
  magDisturbedHealthFactor: 0.72,
  reorientationHealthFactor: 0.8,
  interruptedHealthFactor: 0.5,
  irregularHealthFactor: 0.88,
  minBiasSigmaRad: degToRad(1.0),
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function cloneMatrix3(m: Matrix3): Matrix3 {
  return [
    [m[0][0], m[0][1], m[0][2]],
    [m[1][0], m[1][1], m[1][2]],
    [m[2][0], m[2][1], m[2][2]],
  ];
}

function zeroMatrix3(): Matrix3 {
  return [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
}

function multiply3(a: Matrix3, b: Matrix3): Matrix3 {
  const out = zeroMatrix3();
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] =
        a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
  return out;
}

function transpose3(m: Matrix3): Matrix3 {
  return [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ];
}

/**
 * Enforce symmetry, finite entries, non-negative variances, and Cauchy-Schwarz
 * off-diagonal bounds so numerical roundoff cannot break PSD properties.
 */
function sanitizeCovariance(p: Matrix3): Matrix3 {
  const sym: Matrix3 = [
    [p[0][0], 0.5 * (p[0][1] + p[1][0]), 0.5 * (p[0][2] + p[2][0])],
    [0.5 * (p[0][1] + p[1][0]), p[1][1], 0.5 * (p[1][2] + p[2][1])],
    [0.5 * (p[0][2] + p[2][0]), 0.5 * (p[1][2] + p[2][1]), p[2][2]],
  ];

  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (!Number.isFinite(sym[i][j])) {
        throw new RangeError(
          `Non-finite covariance entry P[${i}][${j}] = ${sym[i][j]}`
        );
      }
    }
  }

  for (let i = 0; i < 3; i++) {
    if (sym[i][i] < 0) sym[i][i] = 0;
  }

  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      const limit = Math.sqrt(sym[i][i] * sym[j][j]);
      if (Math.abs(sym[i][j]) > limit) {
        const clamped = Math.sign(sym[i][j]) * limit;
        sym[i][j] = clamped;
        sym[j][i] = clamped;
      }
    }
  }

  return sym;
}

/**
 * Largest eigenvalue of the symmetric 2x2 horizontal covariance block:
 *   Sigma_xy = [[Pxx, Pxy], [Pxy, Pyy]]
 */
export function largestEigenvalue2x2(pxx: number, pxy: number, pyy: number): number {
  const halfTrace = 0.5 * (pxx + pyy);
  const halfDiff = 0.5 * (pxx - pyy);
  const rad = Math.sqrt(halfDiff * halfDiff + pxy * pxy);
  return Math.max(0, halfTrace + rad);
}

/**
 * Check if a symmetric 3x3 matrix is positive semidefinite within tolerance
 * using Sylvester's principal minors test (1x1, 2x2, 3x3 determinants).
 */
export function isPositiveSemidefinite3x3(m: Matrix3, eps = 1e-9): boolean {
  if (m[0][0] < -eps || m[1][1] < -eps || m[2][2] < -eps) return false;
  const m01 = m[0][0] * m[1][1] - m[0][1] * m[1][0];
  const m02 = m[0][0] * m[2][2] - m[0][2] * m[2][0];
  const m12 = m[1][1] * m[2][2] - m[1][2] * m[2][1];
  if (m01 < -eps || m02 < -eps || m12 < -eps) return false;
  const det =
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  return det >= -eps;
}

/**
 * Tracks a 3-state correlated error covariance matrix:
 *   state = [delta_x (m), delta_y (m), delta_theta_bias (rad)]
 *
 * State transition Jacobian for step length L and heading theta (CW from +Y):
 *   F = [[1, 0,  L * cos(theta)],
 *        [0, 1, -L * sin(theta)],
 *        [0, 0,  1             ]]
 *
 * Update equation:
 *   P_next = F * P * F^T + Q
 *
 * Process noise Q separates:
 * - Step-length uncertainty along [sin(theta), cos(theta)]^T.
 * - Independent per-step heading noise along [L*cos(theta), -L*sin(theta)]^T.
 * - Small persistent heading-bias random-walk noise on P[2][2].
 *
 * Initial heading uncertainty seeds P[2][2] (persistent bias variance) rather
 * than being double-counted as independent per-step noise.
 *
 * Model note: This is a first-order linearized error model for relative
 * uncertainty tracking and drift detection — NOT a guarantee of real-world
 * physical accuracy prior to Phase 7 device testing.
 */
export class PositionConfidenceManager {
  private readonly cfg: Required<ConfidenceConfig>;
  private covariance: Matrix3 | null = null;

  constructor(config: ConfidenceConfig = {}) {
    this.cfg = { ...DEFAULT_CONFIDENCE_CONFIG, ...config };
  }

  initialize(initialAccuracyRadiusM: number, initialHeadingAccuracyDeg: number): void {
    this.covariance = this.buildInitialCovariance(
      initialAccuracyRadiusM,
      initialHeadingAccuracyDeg
    );
  }

  /**
   * Pure builder returning a sanitized PSD 3x3 covariance without mutating
   * live state (used by Phase 5 atomic prepare -> validate -> commit).
   */
  buildInitialCovariance(
    initialAccuracyRadiusM: number,
    initialHeadingAccuracyDeg: number
  ): Matrix3 {
    const posSigmaM =
      this.cfg.k95 > 0
        ? Math.max(0, initialAccuracyRadiusM) / this.cfg.k95
        : Math.max(0, initialAccuracyRadiusM);
    const posVar = posSigmaM * posSigmaM;
    const biasSigmaRad = Math.max(
      this.cfg.minBiasSigmaRad,
      degToRad(clamp(initialHeadingAccuracyDeg, 0, 180))
    );
    const biasVar = biasSigmaRad * biasSigmaRad;

    return sanitizeCovariance([
      [posVar, 0, 0],
      [0, posVar, 0],
      [0, 0, biasVar],
    ]);
  }

  setCovariance(cov: Matrix3 | null): void {
    this.covariance = cov ? sanitizeCovariance(cloneMatrix3(cov)) : null;
  }

  /**
   * Propagate the 3x3 covariance across one accepted step.
   */
  propagateStep(increment: FusedMotionIncrement): void {
    if (!this.covariance) {
      throw new Error("Cannot propagate covariance before initialize().");
    }

    const L = increment.stepLengthM;
    const theta = degToRad(increment.headingDeg);
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);

    // State transition Jacobian F for persistent heading bias delta_theta_bias.
    const F: Matrix3 = [
      [1, 0, L * cosT],
      [0, 1, -L * sinT],
      [0, 0, 1],
    ];

    const propagated = multiply3(multiply3(F, this.covariance), transpose3(F));

    // Step-length variance projected along walk direction J_L = [sinT, cosT]^T.
    const varL = increment.stepLengthSigmaM * increment.stepLengthSigmaM;
    // Independent per-step heading noise projected along cross-track J_theta.
    const varThetaStep =
      increment.stepHeadingNoiseRad * increment.stepHeadingNoiseRad;
    // Small random-walk growth on persistent heading bias.
    const varBiasRw =
      increment.biasProcessNoiseRad * increment.biasProcessNoiseRad;

    const qxx = sinT * sinT * varL + L * L * cosT * cosT * varThetaStep;
    const qyy = cosT * cosT * varL + L * L * sinT * sinT * varThetaStep;
    const qxy = sinT * cosT * varL - L * L * sinT * cosT * varThetaStep;

    const next: Matrix3 = [
      [propagated[0][0] + qxx, propagated[0][1] + qxy, propagated[0][2]],
      [propagated[1][0] + qxy, propagated[1][1] + qyy, propagated[1][2]],
      [propagated[2][0], propagated[2][1], propagated[2][2] + varBiasRw],
    ];

    this.covariance = sanitizeCovariance(next);
  }

  getCovariance(): Matrix3 | null {
    return this.covariance ? cloneMatrix3(this.covariance) : null;
  }

  getLargestEigenvalueM2(): number | null {
    if (!this.covariance) return null;
    return largestEigenvalue2x2(
      this.covariance[0][0],
      this.covariance[0][1],
      this.covariance[1][1]
    );
  }

  getBiasSigmaDeg(): number | null {
    if (!this.covariance) return null;
    return Math.round(radToDeg(Math.sqrt(Math.max(0, this.covariance[2][2]))) * 100) / 100;
  }

  /**
   * 95% horizontal circular uncertainty radius derived from lambda_max(Sigma_xy).
   */
  getAccuracyRadiusM(): number {
    const lambdaMax = this.getLargestEigenvalueM2();
    if (lambdaMax === null || !Number.isFinite(lambdaMax)) {
      return 99.0;
    }
    const radius = this.cfg.k95 * Math.sqrt(Math.max(0, lambdaMax));
    return Math.round(Math.max(0, radius) * 1000) / 1000;
  }

  /**
   * Monotonic confidence score in [0, 1] combining position uncertainty radius,
   * heading reliability, sensor health, magnetic validation, and walking quality.
   */
  getConfidence(params: {
    heading: HeadingSnapshot;
    sensorHealth: SensorStreamHealth;
    lastWalkingState?: string;
  }): number {
    if (!this.covariance) return 0;
    const radiusM = this.getAccuracyRadiusM();
    if (!Number.isFinite(radiusM)) return 0;

    if (
      params.sensorHealth === "unavailable" ||
      params.sensorHealth === "permission_denied"
    ) {
      return 0;
    }

    const base = Math.exp(-radiusM / this.cfg.confidenceScaleM);
    let healthFactor = 1.0;

    if (params.sensorHealth === "interrupted") {
      healthFactor *= this.cfg.interruptedHealthFactor;
    }

    if (
      params.heading.magneticHealth === "disturbed" ||
      params.heading.magneticFieldCheck === "disturbed"
    ) {
      healthFactor *= this.cfg.magDisturbedHealthFactor;
    } else if (params.heading.magneticFieldCheck === "unavailable") {
      healthFactor *= this.cfg.magUnavailableHealthFactor;
    }

    if (params.heading.deviceReorientationFlag) {
      healthFactor *= this.cfg.reorientationHealthFactor;
    }

    if (params.lastWalkingState === "irregular") {
      healthFactor *= this.cfg.irregularHealthFactor;
    }

    // Fold heading confidence gently when available (floor 0.35 so low compass
    // confidence degrades rather than zeroing a freshly initialized manual pin).
    const hConf = params.heading.headingConfidence;
    const headingFactor =
      params.heading.headingAccuracyDeg !== null ? 0.35 + 0.65 * clamp(hConf, 0, 1) : 0.7;

    const conf = clamp(base * healthFactor * headingFactor, 0, 1);
    return Math.round(conf * 1000) / 1000;
  }

  reset(): void {
    this.covariance = null;
  }
}
