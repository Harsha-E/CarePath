import { describe, expect, it } from "vitest";
import { HeadingPipeline } from "../../src/pdr/HeadingPipeline.ts";
import {
  SensorManager,
  type SensorEnvironment,
} from "../../src/sensors/SensorManager.ts";

function createTestEnv() {
  const listeners = new Map<string, Set<EventListener>>();
  let monoMs = 1000;
  let utcMs = 1734847200000;
  let timerSeq = 1;

  const target = {
    addEventListener(type: string, fn: EventListener) {
      let s = listeners.get(type);
      if (!s) {
        s = new Set();
        listeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: Record<string, unknown>) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(ev as unknown as Event);
      }
    },
  };

  const env: SensorEnvironment = {
    window: {
      isSecureContext: true,
      DeviceMotionEvent: {},
      DeviceOrientationEvent: {},
      ondeviceorientationabsolute: null,
      addEventListener: target.addEventListener,
      removeEventListener: target.removeEventListener,
      setInterval: () => timerSeq++ as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    },
    document: {
      visibilityState: "visible",
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    nowMonotonicMs: () => monoMs,
    nowUtcMs: () => utcMs,
  };

  return {
    env,
    dispatchMotion: (ev: Record<string, unknown>) =>
      target.dispatch("devicemotion", ev),
    dispatchOrientationAbs: (ev: Record<string, unknown>) =>
      target.dispatch("deviceorientationabsolute", ev),
    stepMs: (ms: number) => {
      monoMs += ms;
      utcMs += ms;
    },
  };
}

describe("SensorManager -> HeadingPipeline integration (SIMULATED)", () => {
  it("flows motion and orientation events into facility heading, then resets cleanly", () => {
    const sim = createTestEnv();
    const sensors = new SensorManager({ env: sim.env });
    const heading = new HeadingPipeline({
      buildingCalibration: {
        northOffsetVerified: true,
        trueNorthOffsetDeg: 18.5,
        magneticDeclinationDeg: -0.8,
      },
    });

    sensors.subscribe({
      onMotion: (s) => heading.processMotion(s),
      onOrientation: (s) => heading.processOrientation(s),
    });

    expect(sensors.start()).toBe(true);

    // City General: alpha = 340.7 -> CW magnetic 19.3 -> true 18.5 -> facility 0.0
    sim.dispatchOrientationAbs({
      alpha: 340.7,
      beta: 0,
      gamma: 0,
      absolute: true,
    });
    expect(heading.getSnapshot().headingReference).toBe("facility");
    expect(heading.getSnapshot().walkingHeadingDeg).toBeCloseTo(0, 1);

    // Smooth +90 deg CW right turn over 2s (-45 deg/s CCW)
    const omegaZ = (-45 * Math.PI) / 180;
    for (let i = 0; i <= 40; i++) {
      sim.dispatchMotion({
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
        rotationRate: { alpha: i === 0 ? 0 : -45, beta: 0, gamma: 0 },
      });
      sim.stepMs(50);
    }
    expect(omegaZ).toBeLessThan(0);
    expect(heading.getSnapshot().walkingHeadingDeg).toBeCloseTo(90, 1);

    heading.reset();
    expect(heading.getSnapshot().walkingHeadingDeg).toBeNull();
    expect(heading.getSnapshot().headingReference).toBe("relative");
    sensors.dispose();
  });
});
