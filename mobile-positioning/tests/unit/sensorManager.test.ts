import { describe, expect, it, vi } from "vitest";
import { gravityUnitVectorFromTilt } from "../../src/sensors/DeviceOrientationFrame.ts";
import {
  SensorManager,
  type MagnetometerLike,
  type SensorEnvironment,
} from "../../src/sensors/SensorManager.ts";
import type {
  MotionSample,
  OrientationSample,
} from "../../src/types/sensors.ts";

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) {
      listener(event as unknown as Event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

interface MockEnvHandle {
  env: SensorEnvironment;
  winTarget: FakeEventTarget;
  docTarget: FakeEventTarget;
  screenOrientationTarget: FakeEventTarget;
  setVisibility: (state: string) => void;
  setScreenAngle: (angle: number) => void;
  advanceTimeMs: (ms: number) => void;
  fireWatchdog: () => void;
}

function createMockEnv(
  overrides: {
    isSecureContext?: boolean;
    hasMotion?: boolean;
    hasOrientation?: boolean;
    hasAbsoluteOrientationEvent?: boolean;
    motionRequestPermission?: () => Promise<"granted" | "denied">;
    orientationRequestPermission?: () => Promise<"granted" | "denied">;
    magnetometerCtor?: new (options?: { frequency?: number }) => MagnetometerLike;
  } = {}
): MockEnvHandle {
  const winTarget = new FakeEventTarget();
  const docTarget = new FakeEventTarget();
  const screenOrientationTarget = new FakeEventTarget();

  let visibilityState = "visible";
  let screenAngle = 0;
  let monoMs = 1000;
  let utcMs = 1734847200000;
  let timerIdSeq = 1;
  const timers = new Map<number, () => void>();

  const screenOrientation = {
    get angle() {
      return screenAngle;
    },
    addEventListener: screenOrientationTarget.addEventListener.bind(
      screenOrientationTarget
    ),
    removeEventListener: screenOrientationTarget.removeEventListener.bind(
      screenOrientationTarget
    ),
  };

  const hasMotion = overrides.hasMotion ?? true;
  const hasOrientation = overrides.hasOrientation ?? true;

  const env: SensorEnvironment = {
    window: {
      isSecureContext: overrides.isSecureContext ?? true,
      DeviceMotionEvent: hasMotion
        ? { requestPermission: overrides.motionRequestPermission }
        : undefined,
      DeviceOrientationEvent: hasOrientation
        ? { requestPermission: overrides.orientationRequestPermission }
        : undefined,
      ...(overrides.hasAbsoluteOrientationEvent
        ? { ondeviceorientationabsolute: null }
        : {}),
      Magnetometer: overrides.magnetometerCtor,
      screen: { orientation: screenOrientation },
      navigator: { userAgent: "VitestSimulatedMobile/1.0" },
      addEventListener: winTarget.addEventListener.bind(winTarget),
      removeEventListener: winTarget.removeEventListener.bind(winTarget),
      setInterval: (fn) => {
        const id = timerIdSeq++;
        timers.set(id, fn);
        return id as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: (id) => {
        timers.delete(id as unknown as number);
      },
    },
    document: {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: docTarget.addEventListener.bind(docTarget),
      removeEventListener: docTarget.removeEventListener.bind(docTarget),
    },
    nowMonotonicMs: () => monoMs,
    nowUtcMs: () => utcMs,
  };

  return {
    env,
    winTarget,
    docTarget,
    screenOrientationTarget,
    setVisibility: (state) => {
      visibilityState = state;
      docTarget.dispatch("visibilitychange");
    },
    setScreenAngle: (angle) => {
      screenAngle = angle;
      screenOrientationTarget.dispatch("change");
    },
    advanceTimeMs: (ms) => {
      monoMs += ms;
      utcMs += ms;
    },
    fireWatchdog: () => {
      for (const fn of timers.values()) fn();
    },
  };
}

describe("SensorManager (SIMULATED — not real-device validation)", () => {
  it("reports unavailable and refuses to start in insecure HTTP context", async () => {
    const mock = createMockEnv({ isSecureContext: false });
    const manager = new SensorManager({ env: mock.env });

    expect(manager.getCapabilities().isSecureContext).toBe(false);
    await manager.requestPermissions();
    expect(manager.start()).toBe(false);
    expect(manager.getDiagnostics().health).toBe("unavailable");
    expect(manager.getDiagnostics().lastError?.code).toBe("INSECURE_CONTEXT");
  });

  it("handles completely unavailable motion and orientation APIs", async () => {
    const mock = createMockEnv({ hasMotion: false, hasOrientation: false });
    const manager = new SensorManager({ env: mock.env });

    const perms = await manager.requestPermissions();
    expect(perms.motion).toBe("unsupported");
    expect(perms.orientation).toBe("unsupported");
    expect(manager.start()).toBe(false);
    expect(manager.getDiagnostics().health).toBe("unavailable");
  });

  it("requests iOS-style permissions and handles denial cleanly", async () => {
    const motionReq = vi.fn(async () => "denied" as const);
    const orientReq = vi.fn(async () => "denied" as const);
    const mock = createMockEnv({
      motionRequestPermission: motionReq,
      orientationRequestPermission: orientReq,
    });
    const manager = new SensorManager({ env: mock.env });

    expect(manager.getPermissions().motion).toBe("prompt");
    expect(manager.start()).toBe(false);

    const perms = await manager.requestPermissions();
    expect(motionReq).toHaveBeenCalledTimes(1);
    expect(orientReq).toHaveBeenCalledTimes(1);
    expect(perms.motion).toBe("denied");
    expect(perms.orientation).toBe("denied");
    expect(manager.getDiagnostics().health).toBe("permission_denied");
  });

  it("handles permission request throwing an exception without crashing", async () => {
    const mock = createMockEnv({
      motionRequestPermission: async () => {
        throw new Error("Not called inside user gesture");
      },
      orientationRequestPermission: async () => "granted",
    });
    const manager = new SensorManager({ env: mock.env });

    const perms = await manager.requestPermissions();
    expect(perms.motion).toBe("denied");
    expect(perms.orientation).toBe("granted");
    expect(manager.getDiagnostics().lastError?.code).toBe("PERMISSION_ERROR");
  });

  it("normalizes linear acceleration, converts gyro deg/s to rad/s, and clamps large dt spikes", () => {
    const mock = createMockEnv();
    const manager = new SensorManager({ env: mock.env, maxDtSec: 0.25 });
    const samples: MotionSample[] = [];
    manager.subscribe({ onMotion: (s) => samples.push(s) });

    expect(manager.start()).toBe(true);

    mock.winTarget.dispatch("devicemotion", {
      acceleration: { x: 0.1, y: 0.2, z: 0.3 },
      accelerationIncludingGravity: { x: 0.1, y: 0.2, z: 10.1 },
      rotationRate: { alpha: 90, beta: 0, gamma: -180 },
      interval: 16.6,
    });

    mock.advanceTimeMs(1000); // Simulate jitter/stall > 250 ms maxDtSec
    mock.winTarget.dispatch("devicemotion", {
      acceleration: null,
      accelerationIncludingGravity: { x: 0, y: 1.5, z: 9.7 },
      rotationRate: { alpha: 0, beta: 0, gamma: 0 },
    });

    expect(samples).toHaveLength(2);
    expect(samples[0].accelerationSource).toBe("linear");
    expect(samples[0].dtSec).toBeNull();
    expect(samples[0].rotationRateRadPerSec?.z).toBeCloseTo(Math.PI / 2, 6);
    expect(samples[0].rotationRateRadPerSec?.y).toBeCloseTo(-Math.PI, 6);

    expect(samples[1].accelerationSource).toBe("including_gravity");
    expect(samples[1].dtSec).toBe(0.25);
    expect(samples[1].dtClamped).toBe(true);
  });

  it("rejects NaN, Infinity, and missing motion/orientation readings", () => {
    const mock = createMockEnv();
    const manager = new SensorManager({ env: mock.env });
    const motionOut: MotionSample[] = [];
    const orientOut: OrientationSample[] = [];
    manager.subscribe({
      onMotion: (s) => motionOut.push(s),
      onOrientation: (s) => orientOut.push(s),
    });

    manager.start();

    mock.winTarget.dispatch("devicemotion", {
      acceleration: { x: Number.NaN, y: 0, z: 0 },
      accelerationIncludingGravity: { x: Number.POSITIVE_INFINITY, y: 0, z: 0 },
    });
    mock.winTarget.dispatch("devicemotion", {
      acceleration: null,
      accelerationIncludingGravity: null,
    });
    mock.winTarget.dispatch("deviceorientation", {
      alpha: Number.NaN,
      beta: null,
      gamma: null,
    });

    const diag = manager.getDiagnostics();
    expect(motionOut).toHaveLength(0);
    expect(orientOut).toHaveLength(0);
    expect(diag.invalidMotionSamples).toBe(2);
    expect(diag.invalidOrientationSamples).toBe(1);
    expect(diag.lastError?.code).toBe("INVALID_SAMPLE");
  });

  it("detects interrupted streams via watchdog and recovers on next valid sample", () => {
    const mock = createMockEnv();
    const manager = new SensorManager({
      env: mock.env,
      staleThresholdMs: 500,
    });

    manager.start();
    mock.advanceTimeMs(600);
    mock.fireWatchdog();

    let diag = manager.getDiagnostics();
    expect(diag.health).toBe("interrupted");
    expect(diag.interruptionCount).toBe(1);

    mock.advanceTimeMs(20);
    mock.winTarget.dispatch("devicemotion", {
      acceleration: { x: 0, y: 0.5, z: 0 },
    });

    diag = manager.getDiagnostics();
    expect(diag.health).toBe("active");
    expect(diag.acceptedMotionSamples).toBe(1);
  });

  it("prefers deviceorientationabsolute, supports webkitCompassHeading, and tracks screen rotation", () => {
    const mock = createMockEnv();
    const manager = new SensorManager({ env: mock.env });
    const samples: OrientationSample[] = [];
    manager.subscribe({ onOrientation: (s) => samples.push(s) });

    manager.start();
    mock.setScreenAngle(90);

    mock.winTarget.dispatch("deviceorientationabsolute", {
      alpha: 90,
      beta: 10,
      gamma: 0,
      absolute: true,
    });
    // Subsequent relative event must be ignored after absolute stream is active.
    mock.winTarget.dispatch("deviceorientation", {
      alpha: 12,
      beta: 0,
      gamma: 0,
      absolute: false,
    });
    // iOS compass heading event (absolute/webkit)
    mock.winTarget.dispatch("deviceorientation", {
      alpha: 0,
      beta: 0,
      gamma: 0,
      absolute: true,
      webkitCompassHeading: 185.5,
      webkitCompassAccuracy: 7.2,
    });

    expect(samples).toHaveLength(2);
    expect(samples[0].headingSource).toBe("absolute_alpha");
    expect(samples[0].compassHeadingDeg).toBeCloseTo(270, 6);
    expect(samples[0].screenOrientationAngleDeg).toBe(90);

    expect(samples[1].headingSource).toBe("webkit_compass");
    expect(samples[1].compassHeadingDeg).toBeCloseTo(185.5, 6);
    expect(samples[1].compassAccuracyDeg).toBeCloseTo(7.2, 6);
  });

  it("pauses on visibilitychange hidden, resumes when visible, and cleans listeners on stop", () => {
    const mock = createMockEnv();
    const manager = new SensorManager({ env: mock.env });

    manager.start();
    expect(mock.winTarget.listenerCount("devicemotion")).toBe(1);

    mock.setVisibility("hidden");
    expect(manager.getDiagnostics().health).toBe("paused");
    expect(mock.winTarget.listenerCount("devicemotion")).toBe(0);

    mock.setVisibility("visible");
    expect(manager.getDiagnostics().health).toBe("active");
    expect(mock.winTarget.listenerCount("devicemotion")).toBe(1);

    manager.stop();
    expect(mock.winTarget.listenerCount("devicemotion")).toBe(0);
    expect(mock.winTarget.listenerCount("deviceorientation")).toBe(0);
    expect(mock.winTarget.listenerCount("deviceorientationabsolute")).toBe(0);
    expect(mock.docTarget.listenerCount("visibilitychange")).toBe(0);
  });

  it("handles coarse identical timestamps without false invalid counts and computes W3C gravity tilt signs", () => {
    const mock = createMockEnv({ hasAbsoluteOrientationEvent: true });
    const manager = new SensorManager({ env: mock.env });
    expect(manager.getCapabilities().absoluteOrientationEventSupported).toBe(true);

    const out: MotionSample[] = [];
    manager.subscribe({ onMotion: (s) => out.push(s) });
    manager.start();

    mock.winTarget.dispatch("devicemotion", { acceleration: { x: 0, y: 0, z: 0 } });
    mock.winTarget.dispatch("devicemotion", { acceleration: { x: 0.1, y: 0, z: 0 } }); // same monoMs
    expect(out).toHaveLength(2);
    expect(out[1].dtSec).toBeNull();
    expect(manager.getDiagnostics().invalidMotionSamples).toBe(0);

    // W3C gravity down vector checks:
    // Flat face-up -> gravity along -Z
    const flat = gravityUnitVectorFromTilt(0, 0);
    expect(flat.x).toBeCloseTo(0, 6);
    expect(flat.y).toBeCloseTo(0, 6);
    expect(flat.z).toBeCloseTo(-1, 6);
    // Upright portrait (beta = +90 deg) -> gravity along -Y
    const upright = gravityUnitVectorFromTilt(90, 0);
    expect(upright.y).toBeCloseTo(-1, 6);
    expect(upright.z).toBeCloseTo(0, 6);
    // Tilted right (gamma = +90 deg, beta = 0) -> gravity along +X
    const rightTilt = gravityUnitVectorFromTilt(0, 90);
    expect(rightTilt.x).toBeCloseTo(1, 6);
    expect(rightTilt.z).toBeCloseTo(0, 6);
  });

  it("reports permission_denied when only supported sensor is denied", async () => {
    const mock = createMockEnv({
      hasMotion: true,
      hasOrientation: false,
      motionRequestPermission: async () => "denied",
    });
    const manager = new SensorManager({ env: mock.env });
    await manager.requestPermissions();
    expect(manager.getDiagnostics().health).toBe("permission_denied");
  });

  it("initiates iOS motion and orientation permission prompts in parallel within one gesture", async () => {
    const callOrder: string[] = [];
    let resolveMotion!: (v: "granted") => void;
    const mock = createMockEnv({
      motionRequestPermission: () => {
        callOrder.push("motion_start");
        return new Promise<"granted">((res) => {
          resolveMotion = res;
        });
      },
      orientationRequestPermission: async () => {
        callOrder.push("orientation_start");
        return "granted";
      },
    });
    const manager = new SensorManager({ env: mock.env });
    const pending = manager.requestPermissions();
    // Both requests must start before the first resolves.
    expect(callOrder).toEqual(["motion_start", "orientation_start"]);
    resolveMotion("granted");
    const perms = await pending;
    expect(perms.motion).toBe("granted");
    expect(perms.orientation).toBe("granted");
  });
});
