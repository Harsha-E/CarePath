import {
  convertRotationRateDegToRad,
  extractCompassHeading,
  isFiniteNumber,
  parseFiniteVec3,
  resolveScreenOrientationAngleDeg,
  vec3Magnitude,
} from "./DeviceOrientationFrame.ts";
import type {
  AccelerationSource,
  MagnetometerSample,
  MotionSample,
  OrientationSample,
  SensorCapabilities,
  SensorDiagnosticsSnapshot,
  SensorError,
  SensorPermissionState,
  SensorPermissions,
  SensorStreamHealth,
  Vec3,
} from "../types/sensors.ts";

export interface PermissionRequestableConstructor {
  requestPermission?: () => Promise<"granted" | "denied">;
}

export interface MagnetometerLike {
  x?: number | null;
  y?: number | null;
  z?: number | null;
  addEventListener(type: "reading" | "error", listener: EventListener): void;
  removeEventListener(type: "reading" | "error", listener: EventListener): void;
  start(): void;
  stop(): void;
}

export interface SensorEventTarget {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface SensorEnvironment {
  window: SensorEventTarget & {
    isSecureContext?: boolean;
    DeviceMotionEvent?: PermissionRequestableConstructor;
    DeviceOrientationEvent?: PermissionRequestableConstructor;
    ondeviceorientationabsolute?: unknown;
    Magnetometer?: new (options?: { frequency?: number }) => MagnetometerLike;
    screen?: {
      orientation?: {
        angle?: number;
        addEventListener?: (type: string, listener: EventListener) => void;
        removeEventListener?: (type: string, listener: EventListener) => void;
      };
    };
    orientation?: number;
    navigator?: {
      userAgent?: string;
      mediaDevices?: {
        getUserMedia?: unknown;
      };
    };
    BarcodeDetector?: unknown;
    setInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
    clearInterval: (id: ReturnType<typeof setInterval>) => void;
  };
  document: SensorEventTarget & {
    visibilityState: string;
  };
  nowMonotonicMs: () => number;
  nowUtcMs: () => number;
}

export interface SensorManagerOptions {
  /** Maximum valid dt (s) before clamping spikes from tab resume/jitter. */
  maxDtSec?: number;
  /** Time without any valid sample before declaring stream interrupted. */
  staleThresholdMs?: number;
  /** Watchdog polling interval (ms). */
  watchdogIntervalMs?: number;
  /** Target frequency (Hz) when Chromium Generic Sensor Magnetometer is available. */
  magnetometerFrequencyHz?: number;
  /** Optional injected environment for deterministic unit testing. */
  env?: SensorEnvironment;
}

export type SensorListener = {
  onMotion?: (sample: MotionSample) => void;
  onOrientation?: (sample: OrientationSample) => void;
  onMagnetometer?: (sample: MagnetometerSample) => void;
  onDiagnostics?: (snapshot: SensorDiagnosticsSnapshot) => void;
};

interface DeviceMotionLikeEvent extends Event {
  acceleration?: { x?: number | null; y?: number | null; z?: number | null } | null;
  accelerationIncludingGravity?: {
    x?: number | null;
    y?: number | null;
    z?: number | null;
  } | null;
  rotationRate?: {
    alpha?: number | null;
    beta?: number | null;
    gamma?: number | null;
  } | null;
  interval?: number;
}

interface DeviceOrientationLikeEvent extends Event {
  alpha?: number | null;
  beta?: number | null;
  gamma?: number | null;
  absolute?: boolean;
  webkitCompassHeading?: number | null;
  webkitCompassAccuracy?: number | null;
}

const DEFAULT_MAX_DT_SEC = 0.25;
const DEFAULT_STALE_THRESHOLD_MS = 500;
const DEFAULT_WATCHDOG_INTERVAL_MS = 250;
const DEFAULT_MAG_FREQUENCY_HZ = 20;
const RATE_WINDOW_MS = 2000;
const MAX_RATE_TIMESTAMPS = 120;

function createBrowserEnvironment(): SensorEnvironment {
  if (typeof window === "undefined" || typeof document === "undefined") {
    throw new Error(
      "SensorManager requires a browser environment or an injected SensorEnvironment."
    );
  }
  const win = window as unknown as SensorEnvironment["window"];
  return {
    window: {
      isSecureContext: window.isSecureContext,
      DeviceMotionEvent: (
        window as unknown as { DeviceMotionEvent?: PermissionRequestableConstructor }
      ).DeviceMotionEvent,
      DeviceOrientationEvent: (
        window as unknown as {
          DeviceOrientationEvent?: PermissionRequestableConstructor;
        }
      ).DeviceOrientationEvent,
      ...("ondeviceorientationabsolute" in window
        ? {
            ondeviceorientationabsolute: (
              window as unknown as { ondeviceorientationabsolute?: unknown }
            ).ondeviceorientationabsolute,
          }
        : {}),
      Magnetometer: (
        window as unknown as {
          Magnetometer?: new (options?: { frequency?: number }) => MagnetometerLike;
        }
      ).Magnetometer,
      screen: win.screen,
      orientation: win.orientation,
      navigator: win.navigator,
      BarcodeDetector: (window as unknown as { BarcodeDetector?: unknown })
        .BarcodeDetector,
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
      setInterval: window.setInterval.bind(window),
      clearInterval: window.clearInterval.bind(window),
    },
    document: {
      get visibilityState() {
        return document.visibilityState;
      },
      addEventListener: document.addEventListener.bind(document),
      removeEventListener: document.removeEventListener.bind(document),
    },
    nowMonotonicMs: () => performance.now(),
    nowUtcMs: () => Math.round(Date.now()),
  };
}

class RollingRateTracker {
  private timestamps: number[] = [];

  record(nowMs: number): void {
    this.timestamps.push(nowMs);
    if (this.timestamps.length > MAX_RATE_TIMESTAMPS) {
      this.timestamps.shift();
    }
    this.prune(nowMs);
  }

  getRateHz(nowMs: number): number {
    this.prune(nowMs);
    if (this.timestamps.length < 2) return 0;
    const spanSec =
      (this.timestamps[this.timestamps.length - 1] - this.timestamps[0]) / 1000;
    if (spanSec <= 0) return 0;
    return Math.round(((this.timestamps.length - 1) / spanSec) * 10) / 10;
  }

  reset(): void {
    this.timestamps = [];
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - RATE_WINDOW_MS;
    while (this.timestamps.length > 0 && this.timestamps[0] < cutoff) {
      this.timestamps.shift();
    }
  }
}

/**
 * Manages browser motion/orientation/magnetometer acquisition, platform
 * permissions (including iOS 13+ user-gesture gating), normalization,
 * invalid-sample rejection, interruption monitoring, and battery-safe lifecycle.
 *
 * Does not persist movement histories and does not depend on GPS or React.
 */
export class SensorManager {
  private readonly env: SensorEnvironment;
  private readonly maxDtSec: number;
  private readonly staleThresholdMs: number;
  private readonly watchdogIntervalMs: number;
  private readonly magnetometerFrequencyHz: number;

  private readonly motionListeners = new Set<(sample: MotionSample) => void>();
  private readonly orientationListeners = new Set<
    (sample: OrientationSample) => void
  >();
  private readonly magnetometerListeners = new Set<
    (sample: MagnetometerSample) => void
  >();
  private readonly diagnosticsListeners = new Set<
    (snapshot: SensorDiagnosticsSnapshot) => void
  >();

  private capabilities: SensorCapabilities;
  private permissions: SensorPermissions;
  private health: SensorStreamHealth = "idle";
  private isRunning = false;
  private isPausedByVisibility = false;
  private receivedAbsoluteOrientation = false;

  private lastMotion: MotionSample | null = null;
  private lastOrientation: OrientationSample | null = null;
  private lastMagnetometer: MagnetometerSample | null = null;
  private lastMotionMonoMs: number | null = null;
  private lastAnySampleMonoMs: number | null = null;

  private readonly motionRate = new RollingRateTracker();
  private readonly orientationRate = new RollingRateTracker();
  private readonly magnetometerRate = new RollingRateTracker();

  private acceptedMotionSamples = 0;
  private acceptedOrientationSamples = 0;
  private acceptedMagnetometerSamples = 0;
  private invalidMotionSamples = 0;
  private invalidOrientationSamples = 0;
  private invalidMagnetometerSamples = 0;
  private interruptionCount = 0;
  private lastError: SensorError | null = null;
  private screenOrientationAngleDeg: number;

  private magnetometer: MagnetometerLike | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastDiagnosticsEmitMonoMs = 0;

  private readonly boundHandleMotion: EventListener;
  private readonly boundHandleOrientation: EventListener;
  private readonly boundHandleAbsoluteOrientation: EventListener;
  private readonly boundHandleVisibilityChange: EventListener;
  private readonly boundHandleScreenOrientationChange: EventListener;
  private readonly boundHandleMagnetometerReading: EventListener;
  private readonly boundHandleMagnetometerError: EventListener;

  constructor(options: SensorManagerOptions = {}) {
    this.env = options.env ?? createBrowserEnvironment();
    this.maxDtSec = options.maxDtSec ?? DEFAULT_MAX_DT_SEC;
    this.staleThresholdMs = options.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS;
    this.watchdogIntervalMs =
      options.watchdogIntervalMs ?? DEFAULT_WATCHDOG_INTERVAL_MS;
    this.magnetometerFrequencyHz =
      options.magnetometerFrequencyHz ?? DEFAULT_MAG_FREQUENCY_HZ;

    this.capabilities = this.detectCapabilities();
    this.permissions = this.initialPermissions(this.capabilities);
    this.screenOrientationAngleDeg = resolveScreenOrientationAngleDeg(
      this.env.window
    );

    this.boundHandleMotion = (ev) =>
      this.handleMotionEvent(ev as DeviceMotionLikeEvent);
    this.boundHandleOrientation = (ev) =>
      this.handleOrientationEvent(ev as DeviceOrientationLikeEvent, false);
    this.boundHandleAbsoluteOrientation = (ev) =>
      this.handleOrientationEvent(ev as DeviceOrientationLikeEvent, true);
    this.boundHandleVisibilityChange = () => this.handleVisibilityChange();
    this.boundHandleScreenOrientationChange = () =>
      this.handleScreenOrientationChange();
    this.boundHandleMagnetometerReading = () => this.handleMagnetometerReading();
    this.boundHandleMagnetometerError = (ev) =>
      this.handleMagnetometerError(ev);
  }

  getCapabilities(): SensorCapabilities {
    return { ...this.capabilities };
  }

  getPermissions(): SensorPermissions {
    return { ...this.permissions };
  }

  getDiagnostics(): SensorDiagnosticsSnapshot {
    const nowMono = this.env.nowMonotonicMs();
    return {
      capabilities: { ...this.capabilities },
      permissions: { ...this.permissions },
      health: this.health,
      isRunning: this.isRunning,
      isPausedByVisibility: this.isPausedByVisibility,
      lastMotion: this.lastMotion,
      lastOrientation: this.lastOrientation,
      lastMagnetometer: this.lastMagnetometer,
      motionRateHz: this.motionRate.getRateHz(nowMono),
      orientationRateHz: this.orientationRate.getRateHz(nowMono),
      magnetometerRateHz: this.magnetometerRate.getRateHz(nowMono),
      acceptedMotionSamples: this.acceptedMotionSamples,
      acceptedOrientationSamples: this.acceptedOrientationSamples,
      acceptedMagnetometerSamples: this.acceptedMagnetometerSamples,
      invalidMotionSamples: this.invalidMotionSamples,
      invalidOrientationSamples: this.invalidOrientationSamples,
      invalidMagnetometerSamples: this.invalidMagnetometerSamples,
      interruptionCount: this.interruptionCount,
      lastError: this.lastError,
      screenOrientationAngleDeg: this.screenOrientationAngleDeg,
      updatedAtUtcMs: this.env.nowUtcMs(),
    };
  }

  subscribe(listener: SensorListener): () => void {
    if (listener.onMotion) this.motionListeners.add(listener.onMotion);
    if (listener.onOrientation)
      this.orientationListeners.add(listener.onOrientation);
    if (listener.onMagnetometer)
      this.magnetometerListeners.add(listener.onMagnetometer);
    if (listener.onDiagnostics) {
      this.diagnosticsListeners.add(listener.onDiagnostics);
      listener.onDiagnostics(this.getDiagnostics());
    }
    return () => {
      if (listener.onMotion) this.motionListeners.delete(listener.onMotion);
      if (listener.onOrientation)
        this.orientationListeners.delete(listener.onOrientation);
      if (listener.onMagnetometer)
        this.magnetometerListeners.delete(listener.onMagnetometer);
      if (listener.onDiagnostics)
        this.diagnosticsListeners.delete(listener.onDiagnostics);
    };
  }

  /**
   * Request platform sensor permissions. Must be called directly from a user
   * gesture (button tap) on iOS 13+ Safari.
   */
  async requestPermissions(): Promise<SensorPermissions> {
    this.capabilities = this.detectCapabilities();

    if (!this.capabilities.isSecureContext) {
      this.recordError(
        "INSECURE_CONTEXT",
        "system",
        "HTTPS is required for browser motion and orientation sensors."
      );
      this.health = "unavailable";
      this.emitDiagnostics(true);
      return this.getPermissions();
    }

    // Initiate iOS 13+ permission prompts synchronously inside the same user
    // gesture via Promise.all so awaiting the first does not lose activation.
    const pendingRequests: Array<Promise<void>> = [];

    if (
      this.capabilities.deviceMotionSupported &&
      this.capabilities.motionPermissionRequired
    ) {
      pendingRequests.push(
        this.requestSinglePermission(
          this.env.window.DeviceMotionEvent,
          "motion"
        ).then((state) => {
          this.permissions.motion = state;
        })
      );
    } else if (this.capabilities.deviceMotionSupported) {
      this.permissions.motion = "granted";
    } else {
      this.permissions.motion = "unsupported";
    }

    if (
      this.capabilities.deviceOrientationSupported &&
      this.capabilities.orientationPermissionRequired
    ) {
      pendingRequests.push(
        this.requestSinglePermission(
          this.env.window.DeviceOrientationEvent,
          "orientation"
        ).then((state) => {
          this.permissions.orientation = state;
        })
      );
    } else if (this.capabilities.deviceOrientationSupported) {
      this.permissions.orientation = "granted";
    } else {
      this.permissions.orientation = "unsupported";
    }

    if (pendingRequests.length > 0) {
      await Promise.all(pendingRequests);
    }

    const hasGranted =
      this.permissions.motion === "granted" ||
      this.permissions.orientation === "granted";
    const hasDenied =
      this.permissions.motion === "denied" ||
      this.permissions.orientation === "denied";

    if (!hasGranted && hasDenied) {
      this.health = "permission_denied";
    } else if (
      this.permissions.motion === "unsupported" &&
      this.permissions.orientation === "unsupported"
    ) {
      this.health = "unavailable";
    } else if (!this.isRunning) {
      this.health = "idle";
    }

    this.emitDiagnostics(true);
    return this.getPermissions();
  }

  start(): boolean {
    if (this.isRunning) return true;

    this.capabilities = this.detectCapabilities();
    if (!this.capabilities.isSecureContext) {
      this.recordError(
        "INSECURE_CONTEXT",
        "system",
        "Cannot start sensors outside a secure HTTPS context."
      );
      this.health = "unavailable";
      this.emitDiagnostics(true);
      return false;
    }

    const canListenMotion =
      this.capabilities.deviceMotionSupported &&
      this.permissions.motion === "granted";
    const canListenOrientation =
      this.capabilities.deviceOrientationSupported &&
      this.permissions.orientation === "granted";

    if (!canListenMotion && !canListenOrientation) {
      if (
        this.permissions.motion === "denied" ||
        this.permissions.orientation === "denied"
      ) {
        this.health = "permission_denied";
        this.recordError(
          "PERMISSION_DENIED",
          "system",
          "Motion/orientation permission was denied."
        );
      } else {
        this.health = "unavailable";
        this.recordError(
          "UNSUPPORTED",
          "system",
          "No permitted motion or orientation sensors are available."
        );
      }
      this.emitDiagnostics(true);
      return false;
    }

    this.isRunning = true;
    this.isPausedByVisibility = this.env.document.visibilityState === "hidden";
    this.lastMotionMonoMs = null;
    this.lastAnySampleMonoMs = this.env.nowMonotonicMs();
    this.receivedAbsoluteOrientation = false;

    this.env.document.addEventListener(
      "visibilitychange",
      this.boundHandleVisibilityChange
    );
    this.env.window.addEventListener(
      "orientationchange",
      this.boundHandleScreenOrientationChange
    );
    this.env.window.screen?.orientation?.addEventListener?.(
      "change",
      this.boundHandleScreenOrientationChange
    );

    if (this.isPausedByVisibility) {
      this.health = "paused";
    } else {
      this.attachSensorListeners();
      this.startWatchdog();
      this.health = "active";
    }

    this.emitDiagnostics(true);
    return true;
  }

  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.isPausedByVisibility = false;

    this.detachSensorListeners();
    this.stopWatchdog();

    this.env.document.removeEventListener(
      "visibilitychange",
      this.boundHandleVisibilityChange
    );
    this.env.window.removeEventListener(
      "orientationchange",
      this.boundHandleScreenOrientationChange
    );
    this.env.window.screen?.orientation?.removeEventListener?.(
      "change",
      this.boundHandleScreenOrientationChange
    );

    this.motionRate.reset();
    this.orientationRate.reset();
    this.magnetometerRate.reset();
    this.lastMotionMonoMs = null;
    this.health = "idle";
    this.emitDiagnostics(true);
  }

  dispose(): void {
    this.stop();
    this.motionListeners.clear();
    this.orientationListeners.clear();
    this.magnetometerListeners.clear();
    this.diagnosticsListeners.clear();
  }

  private detectCapabilities(): SensorCapabilities {
    const win = this.env.window;
    const isSecureContext = win.isSecureContext !== false;
    const deviceMotionSupported = typeof win.DeviceMotionEvent !== "undefined";
    const deviceOrientationSupported =
      typeof win.DeviceOrientationEvent !== "undefined";
    const absoluteOrientationEventSupported =
      "ondeviceorientationabsolute" in win;
    const motionPermissionRequired =
      typeof win.DeviceMotionEvent?.requestPermission === "function";
    const orientationPermissionRequired =
      typeof win.DeviceOrientationEvent?.requestPermission === "function";
    const magnetometerApiSupported = typeof win.Magnetometer === "function";
    const cameraSupported =
      typeof win.navigator?.mediaDevices?.getUserMedia === "function";
    const barcodeDetectorSupported = typeof win.BarcodeDetector !== "undefined";

    return {
      isSecureContext,
      deviceMotionSupported,
      deviceOrientationSupported,
      absoluteOrientationEventSupported,
      motionPermissionRequired,
      orientationPermissionRequired,
      magnetometerApiSupported,
      cameraSupported,
      barcodeDetectorSupported,
      userAgentSummary: win.navigator?.userAgent ?? "unknown",
    };
  }

  private initialPermissions(caps: SensorCapabilities): SensorPermissions {
    return {
      motion: !caps.deviceMotionSupported
        ? "unsupported"
        : caps.motionPermissionRequired
          ? "prompt"
          : "granted",
      orientation: !caps.deviceOrientationSupported
        ? "unsupported"
        : caps.orientationPermissionRequired
          ? "prompt"
          : "granted",
      magnetometer: caps.magnetometerApiSupported ? "prompt" : "unsupported",
    };
  }

  private async requestSinglePermission(
    ctor: PermissionRequestableConstructor | undefined,
    sensor: "motion" | "orientation"
  ): Promise<SensorPermissionState> {
    if (!ctor || typeof ctor.requestPermission !== "function") {
      return "unsupported";
    }
    try {
      const result = await ctor.requestPermission();
      if (result === "granted") return "granted";
      this.recordError(
        "PERMISSION_DENIED",
        sensor,
        `User denied ${sensor} sensor permission.`
      );
      return "denied";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.recordError(
        "PERMISSION_ERROR",
        sensor,
        `Failed to request ${sensor} permission: ${msg}`
      );
      return "denied";
    }
  }

  private attachSensorListeners(): void {
    if (
      this.capabilities.deviceMotionSupported &&
      this.permissions.motion === "granted"
    ) {
      this.env.window.addEventListener("devicemotion", this.boundHandleMotion);
    }

    if (
      this.capabilities.deviceOrientationSupported &&
      this.permissions.orientation === "granted"
    ) {
      this.env.window.addEventListener(
        "deviceorientationabsolute",
        this.boundHandleAbsoluteOrientation
      );
      this.env.window.addEventListener(
        "deviceorientation",
        this.boundHandleOrientation
      );
    }

    this.startMagnetometerIfSupported();
  }

  private detachSensorListeners(): void {
    this.env.window.removeEventListener("devicemotion", this.boundHandleMotion);
    this.env.window.removeEventListener(
      "deviceorientationabsolute",
      this.boundHandleAbsoluteOrientation
    );
    this.env.window.removeEventListener(
      "deviceorientation",
      this.boundHandleOrientation
    );
    this.stopMagnetometer();
  }

  private startMagnetometerIfSupported(): void {
    if (!this.capabilities.magnetometerApiSupported || !this.env.window.Magnetometer) {
      return;
    }
    try {
      const mag = new this.env.window.Magnetometer({
        frequency: this.magnetometerFrequencyHz,
      });
      mag.addEventListener("reading", this.boundHandleMagnetometerReading);
      mag.addEventListener("error", this.boundHandleMagnetometerError);
      mag.start();
      this.magnetometer = mag;
      this.permissions.magnetometer = "granted";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.permissions.magnetometer = "denied";
      this.recordError("MAGNETOMETER_ERROR", "magnetometer", msg);
      this.magnetometer = null;
    }
  }

  private stopMagnetometer(): void {
    if (!this.magnetometer) return;
    try {
      this.magnetometer.removeEventListener(
        "reading",
        this.boundHandleMagnetometerReading
      );
      this.magnetometer.removeEventListener(
        "error",
        this.boundHandleMagnetometerError
      );
      this.magnetometer.stop();
    } catch {
      // Ignore teardown errors from already-stopped browser sensor instances.
    }
    this.magnetometer = null;
  }

  private startWatchdog(): void {
    this.stopWatchdog();
    this.watchdogTimer = this.env.window.setInterval(() => {
      if (!this.isRunning || this.isPausedByVisibility) return;
      const nowMono = this.env.nowMonotonicMs();
      if (
        this.lastAnySampleMonoMs !== null &&
        nowMono - this.lastAnySampleMonoMs > this.staleThresholdMs &&
        this.health !== "interrupted"
      ) {
        this.health = "interrupted";
        this.interruptionCount += 1;
        this.recordError(
          "STREAM_INTERRUPTED",
          "system",
          `No valid sensor sample received for over ${this.staleThresholdMs} ms.`
        );
        this.emitDiagnostics(true);
      }
    }, this.watchdogIntervalMs);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      this.env.window.clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private handleVisibilityChange(): void {
    if (!this.isRunning) return;
    if (this.env.document.visibilityState === "hidden") {
      this.isPausedByVisibility = true;
      this.detachSensorListeners();
      this.stopWatchdog();
      this.lastMotionMonoMs = null;
      this.health = "paused";
      this.emitDiagnostics(true);
    } else {
      this.isPausedByVisibility = false;
      this.lastMotionMonoMs = null;
      this.lastAnySampleMonoMs = this.env.nowMonotonicMs();
      this.attachSensorListeners();
      this.startWatchdog();
      this.health = "active";
      this.emitDiagnostics(true);
    }
  }

  private handleScreenOrientationChange(): void {
    this.screenOrientationAngleDeg = resolveScreenOrientationAngleDeg(
      this.env.window
    );
    this.emitDiagnostics(true);
  }

  private handleMotionEvent(event: DeviceMotionLikeEvent): void {
    if (!this.isRunning || this.isPausedByVisibility) return;

    const linear = parseFiniteVec3(event.acceleration);
    const withGravity = parseFiniteVec3(event.accelerationIncludingGravity);
    const rot = event.rotationRate
      ? convertRotationRateDegToRad(event.rotationRate)
      : null;

    let acceleration: Vec3 | null = null;
    let accelerationSource: AccelerationSource = "none";

    if (linear) {
      acceleration = linear;
      accelerationSource = "linear";
    } else if (withGravity) {
      acceleration = withGravity;
      accelerationSource = "including_gravity";
    }

    if (!acceleration) {
      this.invalidMotionSamples += 1;
      this.recordError(
        "INVALID_SAMPLE",
        "motion",
        "Rejected DeviceMotion event with missing or non-finite acceleration."
      );
      this.emitDiagnostics(false);
      return;
    }

    const nowMono = this.env.nowMonotonicMs();
    const nowUtc = this.env.nowUtcMs();

    let dtSec: number | null = null;
    let dtClamped = false;
    if (this.lastMotionMonoMs !== null) {
      const rawDtSec = (nowMono - this.lastMotionMonoMs) / 1000;
      if (rawDtSec < 0) {
        this.invalidMotionSamples += 1;
        this.emitDiagnostics(false);
        return;
      }
      if (rawDtSec === 0) {
        // Coarse browser timers (e.g. Safari/Firefox) can stamp consecutive
        // events identically; keep the sample without polluting invalid counts.
        dtSec = null;
      } else if (rawDtSec > this.maxDtSec) {
        dtSec = this.maxDtSec;
        dtClamped = true;
      } else {
        dtSec = rawDtSec;
      }
    }

    this.lastMotionMonoMs = nowMono;
    this.lastAnySampleMonoMs = nowMono;
    if (this.health === "interrupted") {
      this.health = "active";
    }

    const reportedIntervalMs =
      isFiniteNumber(event.interval) && event.interval > 0
        ? event.interval
        : null;

    const sample: MotionSample = {
      timestampMonotonicMs: nowMono,
      timestampUtcMs: nowUtc,
      dtSec,
      dtClamped,
      acceleration,
      accelerationSource,
      accelerationIncludingGravity: withGravity,
      rotationRateRadPerSec: rot?.radPerSec ?? null,
      rotationRateDegPerSec: rot?.degPerSec ?? null,
      reportedIntervalMs,
      screenOrientationAngleDeg: this.screenOrientationAngleDeg,
    };

    this.lastMotion = sample;
    this.acceptedMotionSamples += 1;
    this.motionRate.record(nowMono);

    for (const listener of this.motionListeners) {
      listener(sample);
    }
    this.emitDiagnostics(false);
  }

  private handleOrientationEvent(
    event: DeviceOrientationLikeEvent,
    fromAbsoluteEvent: boolean
  ): void {
    if (!this.isRunning || this.isPausedByVisibility) return;

    if (fromAbsoluteEvent) {
      this.receivedAbsoluteOrientation = true;
    } else if (this.receivedAbsoluteOrientation && event.absolute !== true) {
      // Avoid double-counting relative updates when Android emits absolute events.
      return;
    }

    const alphaDeg = isFiniteNumber(event.alpha) ? event.alpha : null;
    const betaDeg = isFiniteNumber(event.beta) ? event.beta : null;
    const gammaDeg = isFiniteNumber(event.gamma) ? event.gamma : null;
    const hasWebkitCompass =
      isFiniteNumber(event.webkitCompassHeading) &&
      event.webkitCompassHeading >= 0;

    if (alphaDeg === null && betaDeg === null && gammaDeg === null && !hasWebkitCompass) {
      this.invalidOrientationSamples += 1;
      this.recordError(
        "INVALID_SAMPLE",
        "orientation",
        "Rejected DeviceOrientation event with no finite angles."
      );
      this.emitDiagnostics(false);
      return;
    }

    const nowMono = this.env.nowMonotonicMs();
    const nowUtc = this.env.nowUtcMs();
    const absolute = fromAbsoluteEvent || event.absolute === true;

    const compass = extractCompassHeading({
      alphaDeg,
      absolute,
      webkitCompassHeading: event.webkitCompassHeading,
      webkitCompassAccuracy: event.webkitCompassAccuracy,
    });

    this.lastAnySampleMonoMs = nowMono;
    if (this.health === "interrupted") {
      this.health = "active";
    }

    const sample: OrientationSample = {
      timestampMonotonicMs: nowMono,
      timestampUtcMs: nowUtc,
      alphaDeg,
      betaDeg,
      gammaDeg,
      absolute,
      compassHeadingDeg: compass.compassHeadingDeg,
      compassAccuracyDeg: compass.compassAccuracyDeg,
      headingSource: compass.headingSource,
      screenOrientationAngleDeg: this.screenOrientationAngleDeg,
    };

    this.lastOrientation = sample;
    this.acceptedOrientationSamples += 1;
    this.orientationRate.record(nowMono);

    for (const listener of this.orientationListeners) {
      listener(sample);
    }
    this.emitDiagnostics(false);
  }

  private handleMagnetometerReading(): void {
    if (!this.isRunning || this.isPausedByVisibility || !this.magnetometer) {
      return;
    }
    const fieldUt = parseFiniteVec3(this.magnetometer);
    if (!fieldUt) {
      this.invalidMagnetometerSamples += 1;
      this.emitDiagnostics(false);
      return;
    }

    const nowMono = this.env.nowMonotonicMs();
    this.lastAnySampleMonoMs = nowMono;
    if (this.health === "interrupted") {
      this.health = "active";
    }

    const sample: MagnetometerSample = {
      timestampMonotonicMs: nowMono,
      timestampUtcMs: this.env.nowUtcMs(),
      fieldUt,
      magnitudeUt: vec3Magnitude(fieldUt),
    };

    this.lastMagnetometer = sample;
    this.acceptedMagnetometerSamples += 1;
    this.magnetometerRate.record(nowMono);

    for (const listener of this.magnetometerListeners) {
      listener(sample);
    }
    this.emitDiagnostics(false);
  }

  private handleMagnetometerError(event: Event): void {
    const detail = (event as { error?: { name?: string; message?: string } }).error;
    const msg = detail?.message ?? detail?.name ?? "Magnetometer stream error";
    this.permissions.magnetometer =
      detail?.name === "NotAllowedError" ? "denied" : "unsupported";
    this.recordError("MAGNETOMETER_ERROR", "magnetometer", msg);
    this.stopMagnetometer();
    this.emitDiagnostics(true);
  }

  private recordError(
    code: SensorError["code"],
    sensor: SensorError["sensor"],
    message: string
  ): void {
    this.lastError = {
      code,
      sensor,
      message,
      timestampUtcMs: this.env.nowUtcMs(),
    };
  }

  private emitDiagnostics(force: boolean): void {
    if (this.diagnosticsListeners.size === 0) return;
    const nowMono = this.env.nowMonotonicMs();
    // Throttle routine UI refreshes to ~10 Hz while pushing state transitions immediately.
    if (!force && nowMono - this.lastDiagnosticsEmitMonoMs < 100) return;
    this.lastDiagnosticsEmitMonoMs = nowMono;
    const snapshot = this.getDiagnostics();
    for (const listener of this.diagnosticsListeners) {
      listener(snapshot);
    }
  }
}
