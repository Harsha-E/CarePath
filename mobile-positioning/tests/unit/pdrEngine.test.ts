import { describe, expect, it } from "vitest";
import { facilityToThree } from "../../src/contracts/reexports.ts";
import { PDRPositionEngine } from "../../src/pdr/PDRPositionEngine.ts";
import {
  PositionConfidenceManager,
  isPositiveSemidefinite3x3,
} from "../../src/pdr/PositionConfidenceManager.ts";
import { degToRad } from "../../src/sensors/DeviceOrientationFrame.ts";
import type { FusedMotionIncrement } from "../../src/types/pdr.ts";

function makeIncrement(
  stepLengthM: number,
  headingDeg: number,
  overrides: Partial<FusedMotionIncrement> = {}
): FusedMotionIncrement {
  return {
    accepted: true,
    stepLengthM,
    stepLengthSigmaM: 0.05,
    headingDeg,
    headingReference: "facility",
    headingAccuracyDeg: 5,
    stepHeadingNoiseRad: degToRad(1.0),
    biasProcessNoiseRad: 0,
    source: "pdr_fused",
    stepQuality: 0.95,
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

function baseInit() {
  return {
    facilityId: "fac_citygen_01",
    versionId: "ver_0001",
    buildingId: "bld_main",
    floorId: "flr_main_00",
    x: 5.0,
    y: 0.5,
    zM: 4.0,
    headingDeg: 0,
    headingReference: "facility" as const,
    accuracyRadiusM: 1.0,
    headingAccuracyDeg: 5.0,
    source: "manual_pin" as const,
  };
}

describe("PDRPositionEngine (SIMULATED — not real-device validation)", () => {
  it("propagates cardinal CarePath headings (0° N, 90° E, 180° S, 270° W) and preserves zM", () => {
    const engine = new PDRPositionEngine();
    engine.initializePose({ ...baseInit(), x: 0, y: 0, zM: 4.0 });

    engine.propagate(makeIncrement(1.0, 0)); // +Y
    expect(engine.getRoundedPosition()).toEqual({ x: 0, y: 1, zM: 4 });

    engine.propagate(makeIncrement(1.0, 90)); // +X
    expect(engine.getRoundedPosition()).toEqual({ x: 1, y: 1, zM: 4 });

    engine.propagate(makeIncrement(1.0, 180)); // -Y
    expect(engine.getRoundedPosition()).toEqual({ x: 1, y: 0, zM: 4 });

    engine.propagate(makeIncrement(1.0, 270)); // -X
    const backToOrigin = engine.getRoundedPosition()!;
    expect(backToOrigin).toEqual({ x: 0, y: 0, zM: 4 });
    expect(Object.is(backToOrigin.x, 0)).toBe(true);
    expect(Object.is(backToOrigin.y, 0)).toBe(true);
  });

  it("normalizes IEEE 754 negative zero to +0 on emitted rounded coordinates without altering float64 internals", () => {
    const engine = new PDRPositionEngine();
    engine.initializePose({ ...baseInit(), x: -0.0001, y: -0.0002, zM: -0.0001 });

    const internal = engine.getState()!;
    expect(internal.x).toBe(-0.0001);
    expect(internal.y).toBe(-0.0002);

    const rounded = engine.getRoundedPosition()!;
    expect(Object.is(rounded.x, 0)).toBe(true);
    expect(Object.is(rounded.y, 0)).toBe(true);
    expect(Object.is(rounded.zM, 0)).toBe(true);
  });

  it("closes a rectangular walking loop and stays compatible with facilityToThree()", () => {
    const engine = new PDRPositionEngine();
    engine.initializePose({ ...baseInit(), x: 2.0, y: 3.0, zM: 4.0 });

    for (let i = 0; i < 6; i++) engine.propagate(makeIncrement(0.7, 0));
    for (let i = 0; i < 4; i++) engine.propagate(makeIncrement(0.7, 90));
    for (let i = 0; i < 6; i++) engine.propagate(makeIncrement(0.7, 180));
    for (let i = 0; i < 4; i++) engine.propagate(makeIncrement(0.7, 270));

    const pos = engine.getRoundedPosition()!;
    expect(pos.x).toBeCloseTo(2.0, 3);
    expect(pos.y).toBeCloseTo(3.0, 3);
    expect(pos.zM).toBe(4.0);
    expect(facilityToThree(pos.x, pos.y, pos.zM)).toEqual([2.0, 4.0, -3.0]);
  });

  it("retains full float64 precision internally while rounding emitted output to 1 mm", () => {
    const engine = new PDRPositionEngine();
    engine.initializePose({ ...baseInit(), x: 0, y: 0, zM: 0 });

    // 1000 tiny diagonal steps of 0.0004 m at 45 deg
    for (let i = 0; i < 1000; i++) {
      engine.propagate(makeIncrement(0.0004, 45));
    }
    const raw = engine.getState()!;
    const rounded = engine.getRoundedPosition()!;
    const expected = 0.4 * Math.SQRT1_2;
    expect(raw.x).toBeCloseTo(expected, 10);
    expect(rounded.x).toBe(Math.round(expected * 1000) / 1000);
  });

  it("rejects invalid initialization parameters and clears state on reset()", () => {
    const engine = new PDRPositionEngine();
    expect(() => engine.initializePose({ ...baseInit(), facilityId: "" })).toThrow(RangeError);
    expect(() => engine.initializePose({ ...baseInit(), buildingId: "bad id!" })).toThrow(RangeError);
    expect(() => engine.initializePose({ ...baseInit(), x: Number.NaN })).toThrow(RangeError);
    expect(() => engine.initializePose({ ...baseInit(), accuracyRadiusM: -1 })).toThrow(RangeError);
    expect(() => engine.initializePose({ ...baseInit(), headingAccuracyDeg: 200 })).toThrow(RangeError);
    expect(() => engine.propagate(makeIncrement(0.7, 0))).toThrow();

    engine.initializePose(baseInit());
    expect(engine.isInitialized()).toBe(true);
    engine.reset();
    expect(engine.isInitialized()).toBe(false);
    expect(engine.getStepsPropagated()).toBe(0);
  });

  it("tracks correlated persistent heading-bias covariance across a long straight walk", () => {
    const biased = new PositionConfidenceManager({
      minBiasSigmaRad: 0,
    });
    const unbiased = new PositionConfidenceManager({
      minBiasSigmaRad: 0,
    });

    // Compare identical 20m straight walk North:
    // - biased: persistent 5° initial heading bias, 0 independent step noise
    // - unbiased: 0° persistent heading bias, 0 independent step noise
    biased.initialize(0, 5.0);
    unbiased.initialize(0, 0.0);

    for (let i = 0; i < 20; i++) {
      biased.propagateStep(
        makeIncrement(1.0, 0, {
          stepLengthSigmaM: 0.0,
          stepHeadingNoiseRad: 0.0,
          biasProcessNoiseRad: 0.0,
        })
      );
      unbiased.propagateStep(
        makeIncrement(1.0, 0, {
          stepLengthSigmaM: 0.0,
          stepHeadingNoiseRad: 0.0,
          biasProcessNoiseRad: 0.0,
        })
      );
    }

    const pBiased = biased.getCovariance()!;
    const pUnbiased = unbiased.getCovariance()!;

    // Exact correlated cross-track std dev: N * L * sigma_b = 20 * sin/rad(5°)
    const expectedCrossSigma = 20 * degToRad(5.0);
    expect(Math.sqrt(pBiased[0][0])).toBeCloseTo(expectedCrossSigma, 4);
    // Cross-covariance P[0][2] = 20 * sigma_b^2 retained!
    expect(pBiased[0][2]).toBeCloseTo(20 * degToRad(5.0) ** 2, 6);
    // Symmetric and PSD
    expect(pBiased[0][2]).toBeCloseTo(pBiased[2][0], 10);
    expect(isPositiveSemidefinite3x3(pBiased)).toBe(true);
    // Zero bias stays zero cross-track variance
    expect(pUnbiased[0][0]).toBeCloseTo(0, 10);
    expect(biased.getAccuracyRadiusM()).toBeGreaterThan(unbiased.getAccuracyRadiusM());
  });
});
