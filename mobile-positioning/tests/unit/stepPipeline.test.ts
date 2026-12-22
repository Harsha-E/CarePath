import { describe, expect, it } from "vitest";
import { StepPipeline } from "../../src/pdr/StepPipeline.ts";
import {
  SensorManager,
  type SensorEnvironment,
} from "../../src/sensors/SensorManager.ts";
import type { StepEvent } from "../../src/types/steps.ts";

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
    stepMs: (ms: number) => {
      monoMs += ms;
      utcMs += ms;
    },
  };
}

describe("SensorManager -> StepPipeline integration (SIMULATED)", () => {
  it("flows normalized devicemotion samples into steps, scalar distance, and calibration", () => {
    const sim = createTestEnv();
    const sensors = new SensorManager({ env: sim.env });
    const pipeline = new StepPipeline({
      lengthConfig: { initialK: 0.5, calibrationAdaptRate: 0.5 },
    });

    const detectedSteps: StepEvent[] = [];
    pipeline.subscribe({
      onStep: (ev) => detectedSteps.push(ev),
    });
    sensors.subscribe({
      onMotion: (sample) => {
        pipeline.processMotion(sample);
      },
    });

    pipeline.startCalibration();
    expect(sensors.start()).toBe(true);

    const dtMs = 20;
    const freqHz = 1.8;
    for (let i = 0; i < 250; i++) {
      const tSec = (i * dtMs) / 1000;
      const wave = 2.2 * Math.sin(2 * Math.PI * freqHz * tSec);
      sim.dispatchMotion({
        acceleration: { x: 0, y: 0, z: wave },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 + wave },
      });
      sim.stepMs(dtMs);
    }

    const snap = pipeline.getSnapshot();
    expect(detectedSteps.length).toBeGreaterThanOrEqual(7);
    expect(snap.stepCount).toBe(detectedSteps.length);
    expect(snap.walkingState).toBe("walking");
    expect(snap.cumulativeDistanceM).toBeGreaterThan(3.0);
    expect(snap.cumulativeDistanceSigmaM).toBeGreaterThan(0);

    const cal = pipeline.finishCalibration(6.0);
    expect(cal.accepted).toBe(true);
    expect(pipeline.getSnapshot().isCalibrated).toBe(true);

    pipeline.reset();
    expect(pipeline.getSnapshot().stepCount).toBe(0);
    expect(pipeline.getSnapshot().cumulativeDistanceM).toBe(0);
    expect(pipeline.getSnapshot().walkingState).toBe("stationary");
    sensors.dispose();
  });
});
