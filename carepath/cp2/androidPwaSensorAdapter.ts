/**
 * Android Chrome PWA SensorFrameSource adapter (v3.1).
 *
 * Normalizes Android Chrome DeviceMotionEvent (and optional injected W3C Generic Sensor API
 * readings) into the canonical RawSensorSample contract:
 * - Android right-handed device frame (+X right, +Y screen up, +Z out of screen)
 * - accel in m/s^2, gyro in rad/s (converts DeviceMotion deg/s!), mag in uT, timestamp in UTC ms.
 *
 * Note: iOS support is explicitly deferred; no webkitCompassHeading code exists here.
 */

import { DEG_TO_RAD } from "./angles.ts";
import { CarePathCp2Error } from "./errors.ts";
import type {
  MagAccuracy,
  RawSensorSample,
  ScreenAngleDeg,
  SensorCapabilities,
  SensorFrameSource,
  Vec3,
} from "./types.ts";

export interface BrowserDeviceMotionLike {
  accelerationIncludingGravity?: { x: number | null; y: number | null; z: number | null } | null;
  acceleration?: { x: number | null; y: number | null; z: number | null } | null;
  rotationRate?: { alpha: number | null; beta: number | null; gamma: number | null } | null;
}

export interface AndroidPwaEventHost {
  getScreenAngleDeg(): number;
  getTimestampUtcMs(): number;
  addDeviceMotionListener(listener: (ev: BrowserDeviceMotionLike) => void): () => void;
  addMagnetometerListener?(
    listener: (reading: { x: number; y: number; z: number; accuracy?: MagAccuracy }) => void
  ): () => void;
  requestPermissions?(): Promise<"granted" | "denied">;
  capabilities?: Partial<SensorCapabilities>;
}

export function normalizeScreenAngle(angleDeg: number): ScreenAngleDeg {
  const normalized = ((Math.round(angleDeg / 90) * 90) % 360 + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

function toVec3OrNull(
  v: { x: number | null; y: number | null; z: number | null } | null | undefined
): Vec3 | null {
  if (!v) return null;
  if (
    typeof v.x !== "number" ||
    typeof v.y !== "number" ||
    typeof v.z !== "number" ||
    !Number.isFinite(v.x) ||
    !Number.isFinite(v.y) ||
    !Number.isFinite(v.z)
  ) {
    return null;
  }
  return { x: v.x, y: v.y, z: v.z };
}

/**
 * Convert DeviceMotionEvent.rotationRate ({ alpha, beta, gamma } in deg/s)
 * to Android right-handed device gyro (rad/s): x=beta, y=gamma, z=alpha.
 */
export function normalizeDeviceMotionGyro(
  rotationRate: { alpha: number | null; beta: number | null; gamma: number | null } | null | undefined
): Vec3 | null {
  if (!rotationRate) return null;
  const { alpha, beta, gamma } = rotationRate;
  if (
    typeof alpha !== "number" ||
    typeof beta !== "number" ||
    typeof gamma !== "number" ||
    !Number.isFinite(alpha) ||
    !Number.isFinite(beta) ||
    !Number.isFinite(gamma)
  ) {
    return null;
  }
  return {
    x: beta * DEG_TO_RAD,
    y: gamma * DEG_TO_RAD,
    z: alpha * DEG_TO_RAD,
  };
}

export class AndroidPwaSensorAdapter implements SensorFrameSource {
  readonly capabilities: SensorCapabilities;
  private readonly host: AndroidPwaEventHost;
  private unsubscribers: Array<() => void> = [];
  private latestMag: { vec: Vec3; accuracy: MagAccuracy | null } | null = null;

  constructor(host: AndroidPwaEventHost) {
    this.host = host;
    this.capabilities = {
      hasAccel: host.capabilities?.hasAccel ?? true,
      hasGyro: host.capabilities?.hasGyro ?? true,
      hasRawMag: host.capabilities?.hasRawMag ?? Boolean(host.addMagnetometerListener),
      hasOsHeading: host.capabilities?.hasOsHeading ?? false,
    };
  }

  async start(
    onSample: (sample: RawSensorSample) => void,
    onError: (error: Error) => void
  ): Promise<void> {
    this.stop();

    if (this.host.requestPermissions) {
      const result = await this.host.requestPermissions();
      if (result !== "granted") {
        const err = new CarePathCp2Error(
          "SENSOR_PERMISSION_DENIED",
          "Android PWA sensor permission denied by user"
        );
        onError(err);
        throw err;
      }
    }

    if (this.host.addMagnetometerListener) {
      this.unsubscribers.push(
        this.host.addMagnetometerListener((reading) => {
          if (
            Number.isFinite(reading.x) &&
            Number.isFinite(reading.y) &&
            Number.isFinite(reading.z)
          ) {
            this.latestMag = {
              vec: { x: reading.x, y: reading.y, z: reading.z },
              accuracy: reading.accuracy ?? null,
            };
          }
        })
      );
    }

    this.unsubscribers.push(
      this.host.addDeviceMotionListener((ev) => {
        const sample: RawSensorSample = {
          timestampMs: this.host.getTimestampUtcMs(),
          screenAngleDeg: normalizeScreenAngle(this.host.getScreenAngleDeg()),
          screenRemapped: false,
          accelWithGravity: toVec3OrNull(ev.accelerationIncludingGravity),
          linearAccel: toVec3OrNull(ev.acceleration),
          gyroRadPerSec: normalizeDeviceMotionGyro(ev.rotationRate),
          magUt: this.latestMag ? this.latestMag.vec : null,
          magAccuracy: this.latestMag ? this.latestMag.accuracy : null,
          osHeading: null,
          adapterSource: "android_pwa",
        };
        onSample(sample);
      })
    );
  }

  stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.latestMag = null;
  }
}
