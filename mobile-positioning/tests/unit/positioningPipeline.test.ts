import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import commonSchema from "@schemas/common.schema.json";
import positionEstimateSchema from "@schemas/position_estimate.schema.json";
import { HeadingPipeline } from "../../src/pdr/HeadingPipeline.ts";
import { PositioningPipeline } from "../../src/pdr/PositioningPipeline.ts";
import { StepPipeline } from "../../src/pdr/StepPipeline.ts";
import {
  SensorManager,
  type SensorEnvironment,
} from "../../src/sensors/SensorManager.ts";

function createPositionEstimateValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(commonSchema);
  ajv.addSchema(positionEstimateSchema);
  const validate = ajv.getSchema(positionEstimateSchema.$id);
  if (!validate) {
    throw new Error("Could not compile contracts/v1/position_estimate.schema.json");
  }
  return validate;
}

function createSimEnv() {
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
    nowMonoMs: () => monoMs,
    nowUtcMs: () => utcMs,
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

describe("Full Phase 1-4 simulated pipeline & schema validation", () => {
  it("validates lost, tracking, and low_confidence PositionEstimate outputs against contracts/v1/position_estimate.schema.json", () => {
    const validate = createPositionEstimateValidator();
    const sim = createSimEnv();
    const sensors = new SensorManager({ env: sim.env });
    const steps = new StepPipeline({ lengthConfig: { initialK: 0.5 } });
    const heading = new HeadingPipeline({
      buildingCalibration: {
        northOffsetVerified: false,
        trueNorthOffsetDeg: 0,
        magneticDeclinationDeg: 0,
      },
    });
    const positioning = new PositioningPipeline({
      nowMonotonicMs: sim.nowMonoMs,
      nowUtcMs: sim.nowUtcMs,
    });

    // 1. Before initialization -> lost (must validate with null coords/building/floor).
    const lostSnap = positioning.getSnapshot();
    expect(lostSnap.estimate.status).toBe("lost");
    expect(validate(lostSnap.estimate)).toBe(true);
    expect(lostSnap.estimate.building_id).toBeNull();
    expect(lostSnap.estimate.floor_id).toBeNull();
    expect(lostSnap.estimate.x).toBeNull();
    expect(lostSnap.estimate.y).toBeNull();

    // Wire SensorManager -> StepPipeline + HeadingPipeline -> PositioningPipeline.
    steps.subscribe({
      onStep: (step, len) => {
        positioning.processStep(
          step,
          len,
          heading.getSnapshot(),
          sensors.getDiagnostics().health
        );
      },
      onSnapshot: (s) => heading.setWalkingState(s.walkingState),
    });
    sensors.subscribe({
      onMotion: (m) => {
        steps.processMotion(m);
        heading.processMotion(m);
      },
      onOrientation: (o) => heading.processOrientation(o),
      onDiagnostics: (d) =>
        positioning.updateContext({
          sensorHealth: d.health,
          heading: heading.getSnapshot(),
          cadenceStepsPerMin: steps.getSnapshot().cadenceStepsPerMin,
          walkingState: steps.getSnapshot().walkingState,
        }),
    });

    expect(sensors.start()).toBe(true);

    // 2. Manual initialization (unverified North -> relative heading, source manual_pin).
    const initSnap = positioning.initializePose({
      facilityId: "fac_citygen_01",
      versionId: "ver_0001",
      buildingId: "bld_main",
      floorId: "flr_main_00",
      x: 5.0,
      y: 0.5,
      zM: 0.0,
      headingDeg: 0,
      headingReference: "relative",
      accuracyRadiusM: 1.0,
      headingAccuracyDeg: 10.0,
      source: "manual_pin",
    });
    heading.resetToKnownHeading(0, "relative", 10.0);

    expect(initSnap.estimate.source).toBe("manual_pin");
    expect(initSnap.estimate.status).toBe("tracking");
    expect(validate(initSnap.estimate)).toBe(true);

    // 3. Simulate straight 1.8 Hz walk North (no magnetometer -> source must be "pdr").
    const dtMs = 20;
    for (let i = 0; i < 250; i++) {
      const tSec = (i * dtMs) / 1000;
      const wave = 2.2 * Math.sin(2 * Math.PI * 1.8 * tSec);
      sim.dispatchMotion({
        acceleration: { x: 0, y: 0, z: wave },
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 + wave },
        rotationRate: { alpha: 0, beta: 0, gamma: 0 },
      });
      sim.stepMs(dtMs);
    }

    const walked = positioning.getSnapshot();
    expect(walked.diagnostics.stepCount).toBeGreaterThanOrEqual(7);
    expect(walked.estimate.y!).toBeGreaterThan(3.0);
    expect(walked.estimate.x!).toBeCloseTo(5.0, 2);
    expect(walked.estimate.z_m).toBe(0.0);
    expect(walked.estimate.source).toBe("pdr");
    expect(walked.estimate.heading_deg!).toBeGreaterThanOrEqual(0);
    expect(walked.estimate.heading_deg!).toBeLessThan(360);
    expect(Number.isInteger(walked.estimate.timestamp_ms)).toBe(true);
    expect(validate(walked.estimate)).toBe(true);

    // 4. Reject invalid contract payloads against the actual shared JSON schema.
    expect(validate({ ...walked.estimate, step_count: 99 })).toBe(false);
    expect(validate({ ...walked.estimate, floor_id: null })).toBe(false);
    expect(validate({ ...walked.estimate, heading_deg: 360 })).toBe(false);
    expect(validate({ ...walked.estimate, timestamp_ms: 1734847200000.5 })).toBe(false);
    expect(validate({ ...walked.estimate, source: "gps" })).toBe(false);
    expect(validate({ ...walked.estimate, schema_version: "2.0.0" })).toBe(false);

    // 5. Force low_confidence via long elapsed time/distance check -> low_confidence status.
    sim.stepMs(95000);
    const relocSnap = positioning.getSnapshot();
    expect(relocSnap.diagnostics.lifecycleState).toBe("RELOCALIZATION_REQUIRED");
    expect(relocSnap.estimate.status).toBe("low_confidence");
    expect(validate(relocSnap.estimate)).toBe(true);
    expect(validate({ ...relocSnap.estimate, x: null })).toBe(false);

    // 6. Verify bounded trajectory cap (<= 60 points).
    expect(relocSnap.diagnostics.trajectory.length).toBeLessThanOrEqual(60);

    // 7. Reset clears state, covariance, distance, timers, and trajectory.
    positioning.reset();
    steps.reset();
    heading.reset();
    const afterReset = positioning.getSnapshot();
    expect(afterReset.estimate.status).toBe("lost");
    expect(afterReset.diagnostics.stepCount).toBe(0);
    expect(afterReset.diagnostics.trajectory).toHaveLength(0);
    expect(afterReset.diagnostics.distanceSinceResetM).toBe(0);
    expect(validate(afterReset.estimate)).toBe(true);

    sensors.dispose();
  });
});
