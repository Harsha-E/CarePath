import { describe, expect, it } from "vitest";
import { SensorFusion } from "../../src/pdr/SensorFusion.ts";
import type { HeadingSnapshot } from "../../src/types/heading.ts";
import type { StepEvent, StepLengthEstimate } from "../../src/types/steps.ts";

function makeStep(overrides: Partial<StepEvent> = {}): StepEvent {
  return {
    stepIndex: 1,
    timestampMonotonicMs: 1000,
    timestampUtcMs: 1734847201000,
    periodMs: 550,
    peakAccelMs2: 1.7,
    valleyAccelMs2: -1.5,
    amplitudeMs2: 3.2,
    quality: 0.9,
    accelerationSource: "including_gravity",
    walkingState: "walking",
    ...overrides,
  };
}

function makeLength(overrides: Partial<StepLengthEstimate> = {}): StepLengthEstimate {
  return {
    stepLengthM: 0.72,
    uncertaintyM: 0.08,
    method: "weinberg_default",
    calibrationFactorK: 0.5,
    clamped: false,
    ...overrides,
  };
}

function makeHeading(overrides: Partial<HeadingSnapshot> = {}): HeadingSnapshot {
  return {
    deviceHeadingDeg: 0,
    walkingHeadingDeg: 0,
    walkingOffsetDeg: 0,
    headingReference: "facility",
    headingAccuracyDeg: 10,
    headingConfidence: 0.85,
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

describe("SensorFusion (SIMULATED — not real-device validation)", () => {
  it("selects pdr_fused ONLY when facility + clean + validated", () => {
    const fusion = new SensorFusion();
    const res = fusion.fuse({
      isInitialized: true,
      step: makeStep(),
      stepLength: makeLength(),
      heading: makeHeading(),
      sensorHealth: "active",
    });

    expect(res.accepted).toBe(true);
    if (res.accepted) {
      expect(res.source).toBe("pdr_fused");
      expect(res.warnings).toHaveLength(0);
    }
  });

  it("falls back to pdr and inflates uncertainty for unavailable, disturbed, and relative states", () => {
    const fusion = new SensorFusion();
    const clean = fusion.fuse({
      isInitialized: true,
      step: makeStep(),
      stepLength: makeLength(),
      heading: makeHeading(),
      sensorHealth: "active",
    });
    const unavail = fusion.fuse({
      isInitialized: true,
      step: makeStep(),
      stepLength: makeLength(),
      heading: makeHeading({
        magneticHealth: "unavailable",
        magneticFieldCheck: "unavailable",
      }),
      sensorHealth: "active",
    });
    const disturbed = fusion.fuse({
      isInitialized: true,
      step: makeStep(),
      stepLength: makeLength(),
      heading: makeHeading({
        magneticHealth: "disturbed",
        magneticFieldCheck: "disturbed",
      }),
      sensorHealth: "active",
    });
    const relative = fusion.fuse({
      isInitialized: true,
      step: makeStep(),
      stepLength: makeLength(),
      heading: makeHeading({
        headingReference: "relative",
        magneticHealth: "uncalibrated_building",
        magneticFieldCheck: "unavailable",
      }),
      sensorHealth: "active",
    });

    expect(clean.accepted && unavail.accepted && disturbed.accepted && relative.accepted).toBe(true);
    if (clean.accepted && unavail.accepted && disturbed.accepted && relative.accepted) {
      expect(unavail.source).toBe("pdr");
      expect(disturbed.source).toBe("pdr");
      expect(relative.source).toBe("pdr");
      expect(unavail.biasProcessNoiseRad).toBeGreaterThan(clean.biasProcessNoiseRad);
      expect(disturbed.biasProcessNoiseRad).toBeGreaterThan(unavail.biasProcessNoiseRad);
    }
  });

  it("inflates uncertainty during irregular walking, low quality, and device reorientation", () => {
    const fusion = new SensorFusion();
    const clean = fusion.fuse({
      isInitialized: true,
      step: makeStep(),
      stepLength: makeLength(),
      heading: makeHeading(),
      sensorHealth: "active",
    });
    const degraded = fusion.fuse({
      isInitialized: true,
      step: makeStep({ walkingState: "irregular", quality: 0.4 }),
      stepLength: makeLength(),
      heading: makeHeading({ deviceReorientationFlag: true }),
      sensorHealth: "active",
    });

    expect(clean.accepted && degraded.accepted).toBe(true);
    if (clean.accepted && degraded.accepted) {
      expect(degraded.stepLengthSigmaM).toBeGreaterThan(clean.stepLengthSigmaM);
      expect(degraded.stepHeadingNoiseRad).toBeGreaterThan(clean.stepHeadingNoiseRad);
      expect(degraded.warnings.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("rejects propagation when uninitialized, unavailable, denied, or given invalid samples", () => {
    const fusion = new SensorFusion();

    expect(
      fusion.fuse({
        isInitialized: false,
        step: makeStep(),
        stepLength: makeLength(),
        heading: makeHeading(),
        sensorHealth: "active",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep(),
        stepLength: makeLength(),
        heading: makeHeading(),
        sensorHealth: "unavailable",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep(),
        stepLength: makeLength(),
        heading: makeHeading(),
        sensorHealth: "permission_denied",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep(),
        stepLength: makeLength(),
        heading: makeHeading({ walkingHeadingDeg: null }),
        sensorHealth: "active",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep(),
        stepLength: makeLength({ stepLengthM: Number.NaN }),
        heading: makeHeading(),
        sensorHealth: "active",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep(),
        stepLength: makeLength({ stepLengthM: 5.0 }),
        heading: makeHeading(),
        sensorHealth: "active",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep({ quality: 1.5 }),
        stepLength: makeLength(),
        heading: makeHeading(),
        sensorHealth: "active",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep(),
        stepLength: makeLength(),
        heading: makeHeading({ headingAccuracyDeg: null }),
        sensorHealth: "active",
      }).accepted
    ).toBe(false);

    expect(
      fusion.fuse({
        isInitialized: true,
        step: makeStep({ timestampUtcMs: 1734847210000 }),
        stepLength: makeLength(),
        heading: makeHeading({ updatedAtUtcMs: 1734847201000 }),
        sensorHealth: "active",
      }).accepted
    ).toBe(false);
  });
});
