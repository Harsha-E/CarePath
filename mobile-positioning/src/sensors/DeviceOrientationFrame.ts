import { normalizeHeadingDeg } from "../contracts/reexports.ts";
import type { CompassHeadingSource, Vec3 } from "../types/sensors.ts";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function degToRad(deg: number): number {
  return deg * DEG_TO_RAD;
}

export function radToDeg(rad: number): number {
  return rad * RAD_TO_DEG;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function parseFiniteVec3(
  raw: { x?: number | null; y?: number | null; z?: number | null } | null | undefined
): Vec3 | null {
  if (!raw) return null;
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y) || !isFiniteNumber(raw.z)) {
    return null;
  }
  return { x: raw.x, y: raw.y, z: raw.z };
}

export function vec3Magnitude(v: Vec3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

export function convertRotationRateDegToRad(raw: {
  alpha?: number | null;
  beta?: number | null;
  gamma?: number | null;
}): { degPerSec: Vec3; radPerSec: Vec3 } | null {
  if (
    !isFiniteNumber(raw.alpha) ||
    !isFiniteNumber(raw.beta) ||
    !isFiniteNumber(raw.gamma)
  ) {
    return null;
  }
  // Map DeviceMotionRotationRate onto a consistent Vec3:
  // x = beta (pitch), y = gamma (roll), z = alpha (yaw about device +Z).
  const degPerSec: Vec3 = { x: raw.beta, y: raw.gamma, z: raw.alpha };
  const radPerSec: Vec3 = {
    x: degToRad(raw.beta),
    y: degToRad(raw.gamma),
    z: degToRad(raw.alpha),
  };
  return { degPerSec, radPerSec };
}

/**
 * Resolve current screen orientation angle (0, 90, 180, 270) safely across
 * modern Screen Orientation API and legacy iOS `window.orientation`.
 */
export function resolveScreenOrientationAngleDeg(win?: {
  screen?: { orientation?: { angle?: number } };
  orientation?: number;
}): number {
  const angle = win?.screen?.orientation?.angle ?? win?.orientation ?? 0;
  return isFiniteNumber(angle) ? normalizeHeadingDeg(angle) : 0;
}

export interface RawCompassExtraction {
  compassHeadingDeg: number | null;
  compassAccuracyDeg: number | null;
  headingSource: CompassHeadingSource;
}

/**
 * Extract a clockwise [0, 360) raw device heading from a DeviceOrientationEvent:
 * - iOS Safari exposes `webkitCompassHeading` (already CW from North).
 * - Android Chrome `deviceorientationabsolute` / `absolute === true` exposes
 *   CCW `alpha` relative to North, so CW heading is `360 - alpha` when flat.
 *   Note: upright/tilted devices require full 3D rotation-matrix/quaternion
 *   projection plus `screenOrientationAngleDeg` compensation in Phase 3
 *   `HeadingEstimator` before using this as a walking heading.
 * - Relative `deviceorientation` (`absolute === false`) exposes arbitrary
 *   reference yaw; we still return CW `360 - alpha` tagged as `"relative_alpha"`
 *   so downstream fusion never treats it as North-referenced.
 */
export function extractCompassHeading(params: {
  alphaDeg: number | null;
  absolute: boolean;
  webkitCompassHeading?: number | null;
  webkitCompassAccuracy?: number | null;
}): RawCompassExtraction {
  if (isFiniteNumber(params.webkitCompassHeading) && params.webkitCompassHeading >= 0) {
    const acc =
      isFiniteNumber(params.webkitCompassAccuracy) && params.webkitCompassAccuracy >= 0
        ? params.webkitCompassAccuracy
        : null;
    return {
      compassHeadingDeg: normalizeHeadingDeg(params.webkitCompassHeading),
      compassAccuracyDeg: acc,
      headingSource: "webkit_compass",
    };
  }

  if (isFiniteNumber(params.alphaDeg)) {
    return {
      compassHeadingDeg: normalizeHeadingDeg(360 - params.alphaDeg),
      compassAccuracyDeg: null,
      headingSource: params.absolute ? "absolute_alpha" : "relative_alpha",
    };
  }

  return {
    compassHeadingDeg: null,
    compassAccuracyDeg: null,
    headingSource: "none",
  };
}

/**
 * Approximate unit gravity (down) vector in device frame under W3C
 * DeviceOrientation Euler angles (R = Rz(alpha) * Rx(beta) * Ry(gamma)).
 * World-up (0, 0, 1) in device frame is R^T * (0, 0, 1) =
 *   (-sin(gamma) * cos(beta), sin(beta), cos(gamma) * cos(beta)),
 * so gravity (world-down) is its negation:
 *   (+sin(gamma) * cos(beta), -sin(beta), -cos(gamma) * cos(beta)).
 */
export function gravityUnitVectorFromTilt(betaDeg: number, gammaDeg: number): Vec3 {
  const b = degToRad(betaDeg);
  const g = degToRad(gammaDeg);
  const v: Vec3 = {
    x: Math.sin(g) * Math.cos(b),
    y: -Math.sin(b),
    z: -Math.cos(g) * Math.cos(b),
  };
  const mag = vec3Magnitude(v);
  return mag > 1e-6 ? { x: v.x / mag, y: v.y / mag, z: v.z / mag } : { x: 0, y: 0, z: -1 };
}
