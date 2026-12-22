export type SensorPermissionState =
  | "unknown"
  | "prompt"
  | "granted"
  | "denied"
  | "unsupported";

export type SensorStreamHealth =
  | "idle"
  | "active"
  | "paused"
  | "interrupted"
  | "unavailable"
  | "permission_denied";

export type AccelerationSource = "linear" | "including_gravity" | "none";

export type CompassHeadingSource =
  | "webkit_compass"
  | "absolute_alpha"
  | "relative_alpha"
  | "none";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SensorCapabilities {
  isSecureContext: boolean;
  deviceMotionSupported: boolean;
  deviceOrientationSupported: boolean;
  absoluteOrientationEventSupported: boolean;
  motionPermissionRequired: boolean;
  orientationPermissionRequired: boolean;
  magnetometerApiSupported: boolean;
  cameraSupported: boolean;
  barcodeDetectorSupported: boolean;
  userAgentSummary: string;
}

export interface SensorPermissions {
  motion: SensorPermissionState;
  orientation: SensorPermissionState;
  magnetometer: SensorPermissionState;
}

export interface MotionSample {
  /** Monotonic timestamp (ms) from performance.now() for dt integration. */
  timestampMonotonicMs: number;
  /** Unix epoch UTC integer ms for CarePath contract alignment. */
  timestampUtcMs: number;
  /** Delta time since previous accepted motion sample (seconds), clamped to [0, maxDtSec]. */
  dtSec: number | null;
  /** True if raw dt exceeded maxDtSec and was clamped (e.g. tab resume or jitter). */
  dtClamped: boolean;
  /** Acceleration in m/s^2 (preferred linear if available, else including gravity). */
  acceleration: Vec3;
  accelerationSource: AccelerationSource;
  /** Raw acceleration including gravity (m/s^2), if provided by the device. */
  accelerationIncludingGravity: Vec3 | null;
  /** Angular velocity in rad/s (converted from browser deg/s). */
  rotationRateRadPerSec: Vec3 | null;
  /** Raw browser rotationRate in deg/s, useful for diagnostics. */
  rotationRateDegPerSec: Vec3 | null;
  /** Browser-reported event interval (ms), if finite and > 0. */
  reportedIntervalMs: number | null;
  screenOrientationAngleDeg: number;
}

export interface OrientationSample {
  timestampMonotonicMs: number;
  timestampUtcMs: number;
  /** Raw DeviceOrientation alpha (deg, [0, 360) CCW about Z). */
  alphaDeg: number | null;
  /** Raw DeviceOrientation beta (deg, [-180, 180] pitch). */
  betaDeg: number | null;
  /** Raw DeviceOrientation gamma (deg, [-90, 90] roll). */
  gammaDeg: number | null;
  /** True when the browser indicates an Earth-referenced frame. */
  absolute: boolean;
  /** Normalized CW compass heading in [0, 360) when available. */
  compassHeadingDeg: number | null;
  /** Browser-reported compass accuracy in degrees (iOS webkitCompassAccuracy), if available. */
  compassAccuracyDeg: number | null;
  headingSource: CompassHeadingSource;
  screenOrientationAngleDeg: number;
}

export interface MagnetometerSample {
  timestampMonotonicMs: number;
  timestampUtcMs: number;
  /** Magnetic flux density in microtesla (uT). */
  fieldUt: Vec3;
  /** Vector magnitude in microtesla (uT). */
  magnitudeUt: number;
}

export interface SensorError {
  code:
    | "INSECURE_CONTEXT"
    | "UNSUPPORTED"
    | "PERMISSION_DENIED"
    | "PERMISSION_ERROR"
    | "STREAM_INTERRUPTED"
    | "MAGNETOMETER_ERROR"
    | "INVALID_SAMPLE";
  sensor: "motion" | "orientation" | "magnetometer" | "system";
  message: string;
  timestampUtcMs: number;
}

export interface SensorDiagnosticsSnapshot {
  capabilities: SensorCapabilities;
  permissions: SensorPermissions;
  health: SensorStreamHealth;
  isRunning: boolean;
  isPausedByVisibility: boolean;
  lastMotion: MotionSample | null;
  lastOrientation: OrientationSample | null;
  lastMagnetometer: MagnetometerSample | null;
  motionRateHz: number;
  orientationRateHz: number;
  magnetometerRateHz: number;
  acceptedMotionSamples: number;
  acceptedOrientationSamples: number;
  acceptedMagnetometerSamples: number;
  invalidMotionSamples: number;
  invalidOrientationSamples: number;
  invalidMagnetometerSamples: number;
  interruptionCount: number;
  lastError: SensorError | null;
  screenOrientationAngleDeg: number;
  updatedAtUtcMs: number;
}
