/**
 * 3D sensor preprocessing, screen-rotation remapping, gravity LPF,
 * yaw-rate projection onto world vertical, continuous flat-to-upright
 * tilt-compensated magnetic azimuth, stationary (ZUPT) detection,
 * 3D gyro bias estimation, and magnetic interference detection.
 */

import { RAD_TO_DEG, clamp, smoothstep, norm360 } from "./angles.ts";
import type { Cp2Config } from "./config.ts";
import type { MagAccuracy, ScreenAngleDeg, Vec3 } from "./types.ts";
import {
  addVec3,
  crossVec3,
  dotVec3,
  isFiniteVec3,
  lerpVec3,
  normVec3,
  normalizeVec3,
  scaleVec3,
  subVec3,
} from "./vec3.ts";

const SCREEN_UP: Vec3 = { x: 0, y: 1, z: 0 };
const REAR_CAMERA: Vec3 = { x: 0, y: 0, z: -1 };

/**
 * Exact 3x3 right-handed screen-rotation remap (det = +1) into portrait-equivalent frame.
 * Matches Android Display.getRotation() / SensorManager.remapCoordinateSystem semantics.
 */
export function remapScreenAngle(v: Vec3, screenAngleDeg: ScreenAngleDeg): Vec3 {
  switch (screenAngleDeg) {
    case 0:
      return { x: v.x, y: v.y, z: v.z };
    case 90:
      return { x: -v.y, y: v.x, z: v.z };
    case 180:
      return { x: -v.x, y: -v.y, z: v.z };
    case 270:
      return { x: v.y, y: -v.x, z: v.z };
  }
}

export interface AzimuthResult {
  deg: number;
  accuracyDeg: number;
  verticalPoseFallback: boolean;
  poseTransitionPenaltyDeg: number;
  degeneratePose: boolean;
}

export class SensorCalibrationState {
  private readonly config: Cp2Config;
  private gravity: Vec3 | null = null;
  private gyroBias: Vec3 = { x: 0, y: 0, z: 0 };
  private accelNormWindow: number[] = [];
  private stationaryAccumSec = 0;
  private isStationary = false;
  private prevMagNorm: number | null = null;
  private prevMagTsMs: number | null = null;
  private magneticInterference = false;

  constructor(config: Cp2Config) {
    this.config = config;
  }

  reset(): void {
    this.gravity = null;
    this.gyroBias = { x: 0, y: 0, z: 0 };
    this.accelNormWindow = [];
    this.stationaryAccumSec = 0;
    this.isStationary = false;
    this.prevMagNorm = null;
    this.prevMagTsMs = null;
    this.magneticInterference = false;
  }

  getGravityUp(): Vec3 | null {
    if (!this.gravity) return null;
    return normalizeVec3(this.gravity, 1e-6);
  }

  getGyroBias(): Vec3 {
    return { ...this.gyroBias };
  }

  getIsStationary(): boolean {
    return this.isStationary;
  }

  getMagneticInterference(): boolean {
    return this.magneticInterference;
  }

  /**
   * Update gravity estimate and stationary detector from remapped acceleration.
   * Returns true if the sample passed sanity checks.
   */
  updateAccel(
    accelWithGravity: Vec3 | null,
    linearAccel: Vec3 | null,
    gyroRemapped: Vec3 | null,
    dtSec: number | null
  ): boolean {
    const rawAccel = accelWithGravity ?? linearAccel;
    if (!isFiniteVec3(rawAccel)) return false;

    const accelNorm = normVec3(rawAccel);
    if (accelNorm > this.config.sampling.maxAccelMps2) {
      return false;
    }

    if (isFiniteVec3(accelWithGravity)) {
      const gNorm = normVec3(accelWithGravity);
      if (
        gNorm >= this.config.sampling.minGravityNormMps2 &&
        gNorm <= this.config.sampling.maxGravityNormMps2
      ) {
        if (isFiniteVec3(linearAccel)) {
          const derivedG = subVec3(accelWithGravity, linearAccel);
          const dNorm = normVec3(derivedG);
          if (
            dNorm >= this.config.sampling.minGravityNormMps2 &&
            dNorm <= this.config.sampling.maxGravityNormMps2
          ) {
            this.gravity = this.gravity
              ? lerpVec3(this.gravity, derivedG, 1 - this.config.gravityFilter.alpha)
              : derivedG;
          }
        } else {
          this.gravity = this.gravity
            ? lerpVec3(this.gravity, accelWithGravity, 1 - this.config.gravityFilter.alpha)
            : accelWithGravity;
        }
      }
    }

    // Track rolling acceleration norm std dev for ZUPT stationary detection.
    const metric = isFiniteVec3(linearAccel)
      ? normVec3(linearAccel)
      : Math.abs(accelNorm - 9.80665);

    this.accelNormWindow.push(metric);
    if (this.accelNormWindow.length > this.config.stationary.windowSize) {
      this.accelNormWindow.shift();
    }

    const accelStd = computeStd(this.accelNormWindow);
    const gyroNorm = isFiniteVec3(gyroRemapped)
      ? normVec3(subVec3(gyroRemapped, this.gyroBias))
      : 0;

    const quiet =
      this.accelNormWindow.length >= Math.min(5, this.config.stationary.windowSize) &&
      accelStd <= this.config.stationary.accelStdThresholdMps2 &&
      (!isFiniteVec3(gyroRemapped) || gyroNorm <= this.config.stationary.gyroNormThresholdRadS);

    if (quiet && dtSec !== null && dtSec > 0) {
      this.stationaryAccumSec += dtSec;
      this.isStationary = this.stationaryAccumSec >= this.config.stationary.minDurationSec;
    } else if (!quiet) {
      this.stationaryAccumSec = 0;
      this.isStationary = false;
    }

    return true;
  }

  /**
   * Update 3D gyro bias when stationary, and project full 3D angular velocity
   * onto the gravity-aligned world vertical axis `up` to compute CW yaw rate (deg/s).
   */
  extractYawRateCwDegPerSec(gyroRemapped: Vec3): number | null {
    if (!isFiniteVec3(gyroRemapped)) return null;
    if (normVec3(gyroRemapped) > this.config.sampling.maxGyroRadPerSec) {
      return null;
    }

    if (this.isStationary) {
      const rate = this.config.stationary.biasUpdateRate;
      this.gyroBias = addVec3(
        scaleVec3(this.gyroBias, 1 - rate),
        scaleVec3(gyroRemapped, rate)
      );
    }

    const omegaCorr = subVec3(gyroRemapped, this.gyroBias);
    const up = this.getGravityUp();
    if (!up) {
      // No gravity vector yet: cannot safely determine world vertical axis.
      return null;
    }

    // Right-handed dot(omega, up) is CCW positive looking down from sky; negate for compass CW+.
    const yawRateCcwRadS = dotVec3(omegaCorr, up);
    return -yawRateCcwRadS * RAD_TO_DEG;
  }

  /**
   * Compute tilt-compensated magnetic azimuth using an orthonormal horizontal basis
   * and continuous smoothstep blending between screen-up (+Y) and rear-facing (-Z) axes.
   */
  computeMagneticAzimuth(
    magRemapped: Vec3,
    magAccuracy: MagAccuracy | null,
    timestampMs: number
  ): AzimuthResult | null {
    if (!isFiniteVec3(magRemapped)) return null;
    if (magAccuracy === "unreliable") {
      this.magneticInterference = true;
      return null;
    }

    const fieldNorm = normVec3(magRemapped);
    const inBand =
      fieldNorm >= this.config.magnetometer.minFieldUt &&
      fieldNorm <= this.config.magnetometer.maxFieldUt;

    let slewOk = true;
    if (this.prevMagNorm !== null && this.prevMagTsMs !== null && timestampMs > this.prevMagTsMs) {
      const dtSec = (timestampMs - this.prevMagTsMs) / 1000;
      const slew = Math.abs(fieldNorm - this.prevMagNorm) / dtSec;
      slewOk = slew <= this.config.magnetometer.maxFieldSlewUtPerSec;
    }

    this.prevMagNorm = fieldNorm;
    this.prevMagTsMs = timestampMs;

    if (!inBand || !slewOk) {
      this.magneticInterference = true;
      return null;
    }

    this.magneticInterference = false;

    const up = this.getGravityUp();
    if (!up) return null;

    const eastRaw = crossVec3(magRemapped, up);
    if (normVec3(eastRaw) < this.config.magnetometer.minHorizontalCrossNorm) {
      this.magneticInterference = true;
      return null;
    }

    const east = normalizeVec3(eastRaw);
    if (!east) return null;
    const north = normalizeVec3(crossVec3(up, east));
    if (!north) return null;

    // Continuous flat-to-upright forward axis blend (eliminates abrupt axis-switch jumps).
    const screenUpDot = Math.abs(dotVec3(SCREEN_UP, up));
    const w = smoothstep(
      this.config.gravityFilter.blendLowDot,
      this.config.gravityFilter.blendHighDot,
      screenUpDot
    );

    const fScreenH = subVec3(SCREEN_UP, scaleVec3(up, dotVec3(SCREEN_UP, up)));
    const fRearH = subVec3(REAR_CAMERA, scaleVec3(up, dotVec3(REAR_CAMERA, up)));
    const fBlended = addVec3(scaleVec3(fScreenH, 1 - w), scaleVec3(fRearH, w));
    const fHoriz = normalizeVec3(fBlended, this.config.gravityFilter.minForwardNorm);

    if (!fHoriz) {
      return {
        deg: 0,
        accuracyDeg: 180,
        verticalPoseFallback: w > 0.5,
        poseTransitionPenaltyDeg: this.config.gravityFilter.poseTransitionPenaltyDeg,
        degeneratePose: true,
      };
    }

    const poseTransitionPenaltyDeg =
      this.config.gravityFilter.poseTransitionPenaltyDeg * 4 * w * (1 - w);
    const magAzimuthCwDeg = norm360(
      Math.atan2(dotVec3(fHoriz, east), dotVec3(fHoriz, north)) * RAD_TO_DEG
    );

    const baseAcc =
      magAccuracy === "high"
        ? this.config.magnetometer.defaultAccuracyDeg.high
        : magAccuracy === "low"
          ? this.config.magnetometer.defaultAccuracyDeg.low
          : this.config.magnetometer.defaultAccuracyDeg.medium;

    return {
      deg: magAzimuthCwDeg,
      accuracyDeg: clamp(baseAcc + poseTransitionPenaltyDeg, 1, 180),
      verticalPoseFallback: w > 0.5,
      poseTransitionPenaltyDeg,
      degeneratePose: false,
    };
  }
}

function computeStd(values: number[]): number {
  if (values.length < 2) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  let sq = 0;
  for (const v of values) {
    const d = v - mean;
    sq += d * d;
  }
  return Math.sqrt(sq / values.length);
}
