import { describe, expect, it } from "vitest";
import { DriftMonitor } from "../../src/pdr/DriftMonitor.ts";
import {
  PositionConfidenceManager,
  isPositiveSemidefinite3x3,
  largestEigenvalue2x2,
} from "../../src/pdr/PositionConfidenceManager.ts";
import { degToRad } from "../../src/sensors/DeviceOrientationFrame.ts";
import type { HeadingSnapshot } from "../../src/types/heading.ts";
import type { FusedMotionIncrement } from "../../src/types/pdr.ts";

function makeHeading(overrides: Partial<HeadingSnapshot> = {}): HeadingSnapshot {
  return {
    deviceHeadingDeg: 0,
    walkingHeadingDeg: 0,
    walkingOffsetDeg: 0,
    headingReference: "facility",
    headingAccuracyDeg: 8,
    headingConfidence: 0.88,
    magneticHealth: "clean",
    magneticFieldCheck: "validated",
    gyroBiasRadPerSec: { x: 0, y: 0, z: 0 },
    deviceReorientationFlag: false,
    reorientationReason: null,
    acceptedCompassUpdates: 2,
    rejectedCompassUpdates: 0,
    disturbanceReason: null,
    screenOrientationAngleDeg: 0,
    lastWorldUpYawRateRadPerSec: 0,
    updatedAtUtcMs: 1734847201000,
    ...overrides,
  };
}

function makeInc(overrides: Partial<FusedMotionIncrement> = {}): FusedMotionIncrement {
  return {
    accepted: true,
    stepLengthM: 0.75,
    stepLengthSigmaM: 0.08,
    headingDeg: 0,
    headingReference: "facility",
    headingAccuracyDeg: 8,
    stepHeadingNoiseRad: degToRad(1.5),
    biasProcessNoiseRad: degToRad(0.4),
    source: "pdr_fused",
    stepQuality: 0.9,
    walkingState: "walking",
    magneticHealth: "clean",
    magneticFieldCheck: "validated",
    deviceReorientationFlag: false,
    warnings: [],
    timestampMonotonicMs: 1000,
    timestampUtcMs: 1734847201000,
    ...overrides,
  };
}

describe("PositionConfidenceManager & DriftMonitor (SIMULATED)", () => {
  it("computes largest eigenvalue, 95% accuracy radius, and monotonic confidence", () => {
    expect(largestEigenvalue2x2(4, 0, 1)).toBeCloseTo(4, 8);
    expect(largestEigenvalue2x2(2, 1, 2)).toBeCloseTo(3, 8);

    const mgr = new PositionConfidenceManager({ k95: 2.4477 });
    mgr.initialize(1.0, 5.0);
    const r0 = mgr.getAccuracyRadiusM();
    const c0 = mgr.getConfidence({
      heading: makeHeading(),
      sensorHealth: "active",
      lastWalkingState: "walking",
    });

    for (let i = 0; i < 15; i++) mgr.propagateStep(makeInc());

    const r1 = mgr.getAccuracyRadiusM();
    const c1 = mgr.getConfidence({
      heading: makeHeading(),
      sensorHealth: "active",
      lastWalkingState: "walking",
    });

    expect(r0).toBeCloseTo(1.0, 2);
    expect(r1).toBeGreaterThan(r0);
    expect(c1).toBeLessThan(c0);
    expect(c1).toBeGreaterThanOrEqual(0);
    expect(c1).toBeLessThanOrEqual(1);
    expect(isPositiveSemidefinite3x3(mgr.getCovariance()!)).toBe(true);
  });

  it("scales confidence lower for unavailable and disturbed magnetic states", () => {
    const mgr = new PositionConfidenceManager();
    mgr.initialize(1.2, 8.0);

    const cClean = mgr.getConfidence({
      heading: makeHeading({ magneticHealth: "clean", magneticFieldCheck: "validated" }),
      sensorHealth: "active",
    });
    const cUnavail = mgr.getConfidence({
      heading: makeHeading({ magneticHealth: "unavailable", magneticFieldCheck: "unavailable" }),
      sensorHealth: "active",
    });
    const cDist = mgr.getConfidence({
      heading: makeHeading({ magneticHealth: "disturbed", magneticFieldCheck: "disturbed" }),
      sensorHealth: "active",
    });

    expect(cUnavail).toBeLessThan(cClean);
    expect(cDist).toBeLessThan(cUnavail);
  });

  it("distinguishes correlated heading bias from independent step noise", () => {
    const correlated = new PositionConfidenceManager({ minBiasSigmaRad: 0 });
    const independentOnly = new PositionConfidenceManager({ minBiasSigmaRad: 0 });

    correlated.initialize(0, 4.0);
    independentOnly.initialize(0, 0.0);

    for (let i = 0; i < 25; i++) {
      correlated.propagateStep(
        makeInc({
          stepLengthM: 0.8,
          stepLengthSigmaM: 0,
          stepHeadingNoiseRad: 0,
          biasProcessNoiseRad: 0,
        })
      );
      independentOnly.propagateStep(
        makeInc({
          stepLengthM: 0.8,
          stepLengthSigmaM: 0,
          stepHeadingNoiseRad: degToRad(4.0),
          biasProcessNoiseRad: 0,
        })
      );
    }

    // Correlated bias grows as N^2, independent noise grows only as N.
    expect(correlated.getAccuracyRadiusM()).toBeGreaterThan(
      independentOnly.getAccuracyRadiusM() * 3
    );
  });

  it("enforces strict DriftMonitor lifecycle priority and treats stationary visitors as TRACKING", () => {
    const drift = new DriftMonitor();
    expect(
      drift.evaluate({
        isInitialized: false,
        sensorHealth: "active",
        accuracyRadiusM: 1,
        heading: makeHeading(),
        x: null,
        y: null,
        floorBoundsM: null,
        nowMonoMs: 0,
      }).lifecycleState
    ).toBe("WAITING_FOR_QR");

    drift.onInitialize(0);

    // Ordinary stationary visitor with healthy sensors stays TRACKING (even after 30 s).
    const stationary = drift.evaluate({
      isInitialized: true,
      sensorHealth: "active",
      accuracyRadiusM: 1.5,
      heading: makeHeading(),
      x: 5,
      y: 5,
      floorBoundsM: { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
      nowMonoMs: 30000,
    });
    expect(stationary.lifecycleState).toBe("TRACKING");

    // Sensor unavailable overrides everything else.
    expect(
      drift.evaluate({
        isInitialized: true,
        sensorHealth: "permission_denied",
        accuracyRadiusM: 15,
        heading: makeHeading(),
        x: 5,
        y: 5,
        floorBoundsM: null,
        nowMonoMs: 30500,
      }).lifecycleState
    ).toBe("SENSOR_UNAVAILABLE");

    // Accuracy > 12 m -> POSITION_LOST (beats RELOCALIZATION_REQUIRED & LOW_CONFIDENCE).
    expect(
      drift.evaluate({
        isInitialized: true,
        sensorHealth: "active",
        accuracyRadiusM: 12.5,
        heading: makeHeading({ deviceReorientationFlag: true }),
        x: 50,
        y: 50,
        floorBoundsM: { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
        nowMonoMs: 31000,
      }).lifecycleState
    ).toBe("POSITION_LOST");

    // Out-of-bounds -> RELOCALIZATION_REQUIRED.
    expect(
      drift.evaluate({
        isInitialized: true,
        sensorHealth: "active",
        accuracyRadiusM: 2.0,
        heading: makeHeading(),
        x: 30,
        y: 5,
        floorBoundsM: { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
        nowMonoMs: 32000,
      }).lifecycleState
    ).toBe("RELOCALIZATION_REQUIRED");

    // Accuracy > 3.5 m -> LOW_CONFIDENCE.
    expect(
      drift.evaluate({
        isInitialized: true,
        sensorHealth: "active",
        accuracyRadiusM: 4.0,
        heading: makeHeading(),
        x: 5,
        y: 5,
        floorBoundsM: { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
        nowMonoMs: 33000,
      }).lifecycleState
    ).toBe("LOW_CONFIDENCE");

    // Prolonged stream interruption (> 10 s) -> POSITION_LOST.
    drift.evaluate({
      isInitialized: true,
      sensorHealth: "interrupted",
      accuracyRadiusM: 2.0,
      heading: makeHeading(),
      x: 5,
      y: 5,
      floorBoundsM: null,
      nowMonoMs: 40000,
    });
    const outage = drift.evaluate({
      isInitialized: true,
      sensorHealth: "interrupted",
      accuracyRadiusM: 2.0,
      heading: makeHeading(),
      x: 5,
      y: 5,
      floorBoundsM: null,
      nowMonoMs: 51000,
    });
    expect(outage.lifecycleState).toBe("POSITION_LOST");
    expect(outage.interruptionCount).toBe(1);

    // Sustained magnetic disturbance (> 5 s) -> LOW_CONFIDENCE.
    drift.evaluate({
      isInitialized: true,
      sensorHealth: "active",
      accuracyRadiusM: 2.0,
      heading: makeHeading({ magneticHealth: "disturbed", magneticFieldCheck: "disturbed" }),
      x: 5,
      y: 5,
      floorBoundsM: null,
      nowMonoMs: 52000,
    });
    const magLow = drift.evaluate({
      isInitialized: true,
      sensorHealth: "active",
      accuracyRadiusM: 2.0,
      heading: makeHeading({ magneticHealth: "disturbed", magneticFieldCheck: "disturbed" }),
      x: 5,
      y: 5,
      floorBoundsM: null,
      nowMonoMs: 58000,
    });
    expect(magLow.lifecycleState).toBe("LOW_CONFIDENCE");

    // Reset clears timers and counters.
    drift.reset();
    const afterReset = drift.evaluate({
      isInitialized: false,
      sensorHealth: "active",
      accuracyRadiusM: 99,
      heading: makeHeading(),
      x: null,
      y: null,
      floorBoundsM: null,
      nowMonoMs: 60000,
    });
    expect(afterReset.distanceSinceResetM).toBe(0);
    expect(afterReset.interruptionCount).toBe(0);
    expect(afterReset.lifecycleState).toBe("WAITING_FOR_QR");
  });
});
