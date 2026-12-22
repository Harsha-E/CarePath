/**
 * Native Android Kotlin SensorManager bridge receiver (TypeScript side only).
 *
 * Ownership boundary:
 * - CP-2 owns this receiver, payload validation, and lifecycle contract.
 * - Android Host (separate repo/owner) owns Kotlin SensorManager, permissions, and transport.
 */

import { CarePathCp2Error } from "./errors.ts";
import type {
  MagAccuracy,
  RawSensorSample,
  ScreenAngleDeg,
  SensorCapabilities,
  SensorFrameSource,
  Vec3,
} from "./types.ts";
import { isFiniteVec3 } from "./vec3.ts";

export interface NativeSensorSampleV1 {
  timestampUtcMs: number;
  screenAngleDeg: ScreenAngleDeg;
  screenRemapped?: boolean;
  accelWithGravity?: Vec3 | null;
  linearAccel?: Vec3 | null;
  gyroRadPerSec?: Vec3 | null;
  magUt?: Vec3 | null;
  magAccuracy?: MagAccuracy | null;
  osHeading?: {
    deg: number;
    frame: "true_north" | "magnetic_north" | "device_relative";
    accuracyDeg: number | null;
  } | null;
}

export interface NativeSensorBatchV1 {
  bridgeVersion: 1;
  batchId: number;
  samples: NativeSensorSampleV1[];
}

export type NativeBridgeState = "idle" | "ready" | "streaming" | "paused" | "stopped" | "error";

export type NativeBridgeErrorCode =
  | "PERMISSION_DENIED"
  | "SENSOR_UNAVAILABLE"
  | "BRIDGE_DISCONNECTED"
  | "INVALID_PAYLOAD"
  | "UNSUPPORTED_BRIDGE_VERSION";

export interface NativeSensorBridgeHost {
  subscribeSamples(listener: (batch: NativeSensorBatchV1) => void): () => void;
  subscribeError(listener: (err: { code: NativeBridgeErrorCode; message: string }) => void): () => void;
  subscribeState?(listener: (state: NativeBridgeState) => void): () => void;
  start(): Promise<void>;
  stop(): void;
  capabilities?: Partial<SensorCapabilities>;
}

const VALID_ANGLES = new Set<number>([0, 90, 180, 270]);
const VALID_MAG_ACC = new Set<string>(["unreliable", "low", "medium", "high"]);
const VALID_OS_FRAMES = new Set<string>(["true_north", "magnetic_north", "device_relative"]);

function validateOptionalVec3(v: Vec3 | null | undefined, label: string): Vec3 | null {
  if (v === null || v === undefined) return null;
  if (!isFiniteVec3(v)) {
    throw new CarePathCp2Error("INVALID_PAYLOAD", `Invalid non-finite vector in ${label}`);
  }
  return { x: v.x, y: v.y, z: v.z };
}

function mapBridgeErrorCode(code: NativeBridgeErrorCode): CarePathCp2Error["code"] {
  switch (code) {
    case "PERMISSION_DENIED":
      return "SENSOR_PERMISSION_DENIED";
    case "SENSOR_UNAVAILABLE":
      return "SENSOR_UNAVAILABLE";
    case "BRIDGE_DISCONNECTED":
      return "BRIDGE_DISCONNECTED";
    case "UNSUPPORTED_BRIDGE_VERSION":
      return "UNSUPPORTED_BRIDGE_VERSION";
    default:
      return "INVALID_PAYLOAD";
  }
}

export class AndroidNativeBridgeAdapter implements SensorFrameSource {
  readonly capabilities: SensorCapabilities;
  private readonly host: NativeSensorBridgeHost;
  private unsubscribers: Array<() => void> = [];
  private lastBatchId: number | null = null;
  private state: NativeBridgeState = "idle";

  constructor(host: NativeSensorBridgeHost) {
    this.host = host;
    this.capabilities = {
      hasAccel: host.capabilities?.hasAccel ?? true,
      hasGyro: host.capabilities?.hasGyro ?? true,
      hasRawMag: host.capabilities?.hasRawMag ?? true,
      hasOsHeading: host.capabilities?.hasOsHeading ?? true,
    };
  }

  getState(): NativeBridgeState {
    return this.state;
  }

  async start(
    onSample: (sample: RawSensorSample) => void,
    onError: (error: Error) => void
  ): Promise<void> {
    this.stop();
    this.lastBatchId = null;
    this.state = "ready";

    if (this.host.subscribeState) {
      this.unsubscribers.push(
        this.host.subscribeState((next) => {
          this.state = next;
        })
      );
    }

    this.unsubscribers.push(
      this.host.subscribeError((err) => {
        this.state = "error";
        onError(new CarePathCp2Error(mapBridgeErrorCode(err.code), err.message));
      })
    );

    this.unsubscribers.push(
      this.host.subscribeSamples((batch) => {
        try {
          if (!batch || batch.bridgeVersion !== 1) {
            throw new CarePathCp2Error(
              "UNSUPPORTED_BRIDGE_VERSION",
              `Unsupported native bridgeVersion: ${String((batch as { bridgeVersion?: unknown })?.bridgeVersion)}`
            );
          }
          if (!Number.isInteger(batch.batchId) || batch.batchId < 0) {
            throw new CarePathCp2Error("INVALID_PAYLOAD", "batchId must be a non-negative integer");
          }
          if (this.lastBatchId !== null && batch.batchId <= this.lastBatchId) {
            throw new CarePathCp2Error(
              "INVALID_PAYLOAD",
              `Out-of-order batchId ${batch.batchId} <= ${this.lastBatchId}`
            );
          }
          if (!Array.isArray(batch.samples)) {
            throw new CarePathCp2Error("INVALID_PAYLOAD", "batch.samples must be an array");
          }
          this.lastBatchId = batch.batchId;

          for (const raw of batch.samples) {
            if (!Number.isFinite(raw.timestampUtcMs) || raw.timestampUtcMs < 0) {
              throw new CarePathCp2Error("INVALID_PAYLOAD", "Invalid sample timestampUtcMs");
            }
            if (!VALID_ANGLES.has(raw.screenAngleDeg)) {
              throw new CarePathCp2Error(
                "INVALID_PAYLOAD",
                `Invalid screenAngleDeg: ${String(raw.screenAngleDeg)}`
              );
            }
            if (raw.magAccuracy && !VALID_MAG_ACC.has(raw.magAccuracy)) {
              throw new CarePathCp2Error(
                "INVALID_PAYLOAD",
                `Invalid magAccuracy: ${String(raw.magAccuracy)}`
              );
            }
            let osHeading: RawSensorSample["osHeading"] = null;
            if (raw.osHeading) {
              if (
                !Number.isFinite(raw.osHeading.deg) ||
                !VALID_OS_FRAMES.has(raw.osHeading.frame) ||
                (raw.osHeading.accuracyDeg !== null && !Number.isFinite(raw.osHeading.accuracyDeg))
              ) {
                throw new CarePathCp2Error("INVALID_PAYLOAD", "Invalid osHeading in native batch");
              }
              osHeading = {
                deg: raw.osHeading.deg,
                frame: raw.osHeading.frame,
                accuracyDeg: raw.osHeading.accuracyDeg,
              };
            }

            onSample({
              timestampMs: raw.timestampUtcMs,
              screenAngleDeg: raw.screenAngleDeg,
              screenRemapped: raw.screenRemapped ?? false,
              accelWithGravity: validateOptionalVec3(raw.accelWithGravity, "accelWithGravity"),
              linearAccel: validateOptionalVec3(raw.linearAccel, "linearAccel"),
              gyroRadPerSec: validateOptionalVec3(raw.gyroRadPerSec, "gyroRadPerSec"),
              magUt: validateOptionalVec3(raw.magUt, "magUt"),
              magAccuracy: raw.magAccuracy ?? null,
              osHeading,
              adapterSource: "android_native",
            });
          }
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
      })
    );

    await this.host.start();
    if (this.state === "ready") {
      this.state = "streaming";
    }
  }

  stop(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.host.stop();
    this.state = "stopped";
  }
}
