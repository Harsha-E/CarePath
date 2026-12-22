import { describe, expect, it } from "vitest";
import {
  HeadingEstimator,
  shortestSignedAngleDeg,
} from "../../src/pdr/HeadingEstimator.ts";
import type {
  MagnetometerSample,
  MotionSample,
  OrientationSample,
} from "../../src/types/sensors.ts";

function makeMotion(params: {
  tMs: number;
  dtSec?: number | null;
  omega?: { x: number; y: number; z: number };
  gravity?: { x: number; y: number; z: number };
  screenAngle?: number;
}): MotionSample {
  const g = params.gravity ?? { x: 0, y: 0, z: 9.81 };
  return {
    timestampMonotonicMs: params.tMs,
    timestampUtcMs: 1734847200000 + Math.round(params.tMs),
    dtSec: params.dtSec ?? 0.05,
    dtClamped: false,
    acceleration: g,
    accelerationSource: "including_gravity",
    accelerationIncludingGravity: g,
    rotationRateRadPerSec: params.omega ?? { x: 0, y: 0, z: 0 },
    rotationRateDegPerSec: null,
    reportedIntervalMs: 50,
    screenOrientationAngleDeg: params.screenAngle ?? 0,
  };
}

function makeOrientation(params: {
  tMs: number;
  compassHeadingDeg: number;
  headingSource?: OrientationSample["headingSource"];
  compassAccuracyDeg?: number | null;
  betaDeg?: number;
  gammaDeg?: number;
  screenAngle?: number;
}): OrientationSample {
  return {
    timestampMonotonicMs: params.tMs,
    timestampUtcMs: 1734847200000 + Math.round(params.tMs),
    alphaDeg: 360 - params.compassHeadingDeg,
    betaDeg: params.betaDeg ?? 0,
    gammaDeg: params.gammaDeg ?? 0,
    absolute: params.headingSource !== "relative_alpha",
    compassHeadingDeg: params.compassHeadingDeg,
    compassAccuracyDeg: params.compassAccuracyDeg ?? 10,
    headingSource: params.headingSource ?? "absolute_alpha",
    screenOrientationAngleDeg: params.screenAngle ?? 0,
  };
}

function makeMag(tMs: number, magnitudeUt: number): MagnetometerSample {
  return {
    timestampMonotonicMs: tMs,
    timestampUtcMs: 1734847200000 + Math.round(tMs),
    fieldUt: { x: 0, y: magnitudeUt, z: 0 },
    magnitudeUt,
  };
}

describe("HeadingEstimator (SIMULATED — not real-device validation)", () => {
  it("computes shortest signed angles across 0/360 wraparound", () => {
    expect(shortestSignedAngleDeg(350, 10)).toBeCloseTo(20, 6);
    expect(shortestSignedAngleDeg(10, 350)).toBeCloseTo(-20, 6);
    expect(shortestSignedAngleDeg(90, 90)).toBeCloseTo(0, 6);
    expect(shortestSignedAngleDeg(0, 180)).toBe(-180);
  });

  it("integrates CarePath CW heading from flat gyroscope yaw (right=+, left=-)", () => {
    const est = new HeadingEstimator();
    est.resetToKnownHeading(0, "relative", 5);

    // Turning right (CW) produces negative W3C omega.z (-90 deg/s = -pi/2 rad/s).
    est.processMotion(makeMotion({ tMs: 0, dtSec: null, omega: { x: 0, y: 0, z: 0 } }));
    for (let i = 1; i <= 20; i++) {
      est.processMotion(
        makeMotion({ tMs: i * 50, omega: { x: 0, y: 0, z: -Math.PI / 2 } })
      );
    }
    expect(est.getSnapshot().deviceHeadingDeg).toBeCloseTo(90, 2);
    expect(est.getSnapshot().walkingHeadingDeg).toBeCloseTo(90, 2);

    // Turning left (CCW) produces positive omega.z (+90 deg/s) for 2s -> -180 -> 270 deg.
    for (let i = 21; i <= 60; i++) {
      est.processMotion(
        makeMotion({ tMs: i * 50, omega: { x: 0, y: 0, z: Math.PI / 2 } })
      );
    }
    expect(est.getSnapshot().walkingHeadingDeg).toBeCloseTo(270, 2);
  });

  it("wraps strictly within [0, 360) across North boundary", () => {
    const est = new HeadingEstimator();
    est.resetToKnownHeading(359, "relative", 5);
    est.processMotion(makeMotion({ tMs: 0, dtSec: null }));
    // Turn right +2 deg over 0.1s (20 deg/s CW -> -20 deg/s CCW)
    const omega = (-20 * Math.PI) / 180;
    est.processMotion(makeMotion({ tMs: 100, omega: { x: 0, y: 0, z: omega } }));

    const h = est.getSnapshot().walkingHeadingDeg!;
    expect(h).toBeCloseTo(1, 2);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(360);
  });

  it("projects world-up yaw identically for tilted 45° and upright 90° portrait holds", () => {
    const w = Math.PI / 2; // 90 deg/s

    // Upright portrait (beta = +90 deg -> proper accel = (0, +9.81, 0))
    const upright = new HeadingEstimator();
    upright.resetToKnownHeading(0, "relative", 5);
    const gUp = { x: 0, y: 9.81, z: 0 };
    upright.processMotion(makeMotion({ tMs: 0, dtSec: null, gravity: gUp }));
    for (let i = 1; i <= 20; i++) {
      upright.processMotion(
        makeMotion({ tMs: i * 50, gravity: gUp, omega: { x: 0, y: -w, z: 0 } })
      );
    }
    expect(upright.getSnapshot().walkingHeadingDeg).toBeCloseTo(90, 2);

    // 45° tilted hold
    const tilted = new HeadingEstimator();
    tilted.resetToKnownHeading(0, "relative", 5);
    const s = Math.SQRT1_2;
    const g45 = { x: 0, y: 9.81 * s, z: 9.81 * s };
    tilted.processMotion(makeMotion({ tMs: 0, dtSec: null, gravity: g45 }));
    for (let i = 1; i <= 20; i++) {
      tilted.processMotion(
        makeMotion({
          tMs: i * 50,
          gravity: g45,
          omega: { x: 0, y: -w * s, z: -w * s },
        })
      );
    }
    expect(tilted.getSnapshot().walkingHeadingDeg).toBeCloseTo(90, 2);
  });

  it("learns stationary gyro bias only when walkingState is stationary", () => {
    const est = new HeadingEstimator({ gyroBiasLearnRate: 0.05 });
    est.setWalkingState("stationary");

    // Constant 0.02 rad/s drift (< 0.05 stationary threshold) for 4s
    for (let i = 0; i <= 80; i++) {
      est.processMotion(
        makeMotion({ tMs: i * 50, omega: { x: 0, y: 0, z: 0.02 } })
      );
    }
    expect(est.getSnapshot().gyroBiasRadPerSec.z).toBeGreaterThan(0.01);
  });

  it("separates deviceHeadingDeg from walkingHeadingDeg using walkingOffsetDeg", () => {
    const est = new HeadingEstimator();
    est.setBuildingCalibration({
      northOffsetVerified: true,
      trueNorthOffsetDeg: 0,
      magneticDeclinationDeg: 0,
    });
    // Initial compass says phone points East (90°).
    est.processOrientation(makeOrientation({ tMs: 0, compassHeadingDeg: 90 }));
    expect(est.getSnapshot().deviceHeadingDeg).toBeCloseTo(90, 2);

    // Visitor actually faces North (0°), e.g. at a QR anchor.
    est.resetToKnownHeading(0, "facility", 5);
    expect(est.getSnapshot().walkingHeadingDeg).toBeCloseTo(0, 2);
    expect(est.getSnapshot().deviceHeadingDeg).toBeCloseTo(90, 2);
    expect(est.getSnapshot().walkingOffsetDeg).toBeCloseTo(-90, 2);

    // Smooth +45° right body turn rotates both together.
    est.processMotion(makeMotion({ tMs: 0, dtSec: null }));
    for (let i = 1; i <= 10; i++) {
      est.processMotion(
        makeMotion({ tMs: i * 50, omega: { x: 0, y: 0, z: -Math.PI / 2 } })
      );
    }
    expect(est.getSnapshot().deviceHeadingDeg).toBeCloseTo(135, 2);
    expect(est.getSnapshot().walkingHeadingDeg).toBeCloseTo(45, 2);
  });

  it("does not silently rotate walkingHeadingDeg during abrupt device-only reorientation", () => {
    const est = new HeadingEstimator({ maxWalkingTurnRateDegPerSec: 120 });
    est.resetToKnownHeading(0, "relative", 5);
    const initialAcc = est.getSnapshot().headingAccuracyDeg!;

    est.processMotion(makeMotion({ tMs: 0, dtSec: null }));
    // Abrupt wrist twist at 172 deg/s CW (-3.0 rad/s CCW) for 0.15s
    for (let i = 1; i <= 3; i++) {
      est.processMotion(
        makeMotion({ tMs: i * 50, omega: { x: 0, y: 0, z: -3.0 } })
      );
    }

    const snap = est.getSnapshot(150);
    expect(snap.deviceReorientationFlag).toBe(true);
    expect(snap.deviceHeadingDeg!).toBeGreaterThan(20);
    // Walking heading must remain held steady at 0°.
    expect(snap.walkingHeadingDeg).toBeCloseTo(0, 2);
    expect(snap.headingAccuracyDeg!).toBeGreaterThan(initialAcc);
  });

  it("compensates screen rotation changes while holding walking heading steady", () => {
    const est = new HeadingEstimator();
    est.resetToKnownHeading(0, "relative", 5);
    est.processMotion(makeMotion({ tMs: 0, dtSec: null, screenAngle: 0 }));

    est.processMotion(makeMotion({ tMs: 100, dtSec: 0.1, screenAngle: 90 }));
    const snap = est.getSnapshot(100);
    expect(snap.screenOrientationAngleDeg).toBe(90);
    expect(snap.deviceHeadingDeg).toBeCloseTo(90, 2);
    expect(snap.walkingHeadingDeg).toBeCloseTo(0, 2);
    expect(snap.deviceReorientationFlag).toBe(true);
  });

  it("forces relative reference when northOffsetVerified is false", () => {
    const est = new HeadingEstimator({
      buildingCalibration: {
        northOffsetVerified: false,
        trueNorthOffsetDeg: 18.5,
        magneticDeclinationDeg: -0.8,
      },
    });
    est.processOrientation(makeOrientation({ tMs: 0, compassHeadingDeg: 120 }));
    const snap = est.getSnapshot();
    expect(snap.headingReference).toBe("relative");
    expect(snap.magneticHealth).toBe("uncalibrated_building");
    expect(snap.acceptedCompassUpdates).toBe(0);
    expect(snap.deviceHeadingDeg).toBeNull();
  });

  it("applies City General calibration math and low-gain complementary updates", () => {
    const est = new HeadingEstimator({
      magGain: 0.05,
      buildingCalibration: {
        northOffsetVerified: true,
        trueNorthOffsetDeg: 18.5,
        magneticDeclinationDeg: -0.8,
      },
    });

    // Magnetic 19.3 + (-0.8) - 18.5 = 0.0 deg Facility North
    est.processOrientation(makeOrientation({ tMs: 0, compassHeadingDeg: 19.3 }));
    expect(est.getSnapshot().headingReference).toBe("facility");
    expect(est.getSnapshot().walkingHeadingDeg).toBeCloseTo(0, 2);
    expect(est.getSnapshot().acceptedCompassUpdates).toBe(1);

    // Small 10 deg offset (within 15 deg divergence gate) nudges by 5% = 0.5 deg (never snaps!)
    est.processOrientation(makeOrientation({ tMs: 500, compassHeadingDeg: 29.3 }));
    expect(est.getSnapshot().walkingHeadingDeg).toBeCloseTo(0.5, 2);
    expect(est.getSnapshot().acceptedCompassUpdates).toBe(2);
  });

  it("rejects magnetic disturbances across magnitude, divergence, accuracy, and tilt gates", () => {
    const est = new HeadingEstimator({
      minFieldUt: 25,
      maxFieldUt: 65,
      maxFieldDeviationUt: 12,
      maxGyroMagDivergenceDeg: 15,
      maxCompassAccuracyDeg: 25,
      maxEulerTiltDeg: 70,
      buildingCalibration: {
        northOffsetVerified: true,
        trueNorthOffsetDeg: 0,
        magneticDeclinationDeg: 0,
      },
    });

    // Seed clean baseline at 45 uT and 0° heading
    est.processMagnetometer(makeMag(0, 45));
    est.processOrientation(makeOrientation({ tMs: 10, compassHeadingDeg: 0 }));
    expect(est.getSnapshot().acceptedCompassUpdates).toBe(1);

    // 1. Out-of-range field norm (90 uT near elevator motor)
    est.processMagnetometer(makeMag(200, 90));
    est.processOrientation(makeOrientation({ tMs: 210, compassHeadingDeg: 0 }));
    expect(est.getSnapshot().magneticHealth).toBe("disturbed");

    // 2. Clean norm range but sudden +15 uT anomaly from baseline (60 vs 45)
    est.processMagnetometer(makeMag(400, 60));
    est.processOrientation(makeOrientation({ tMs: 410, compassHeadingDeg: 0 }));

    // 3. Poor iOS accuracy (> 25 deg)
    est.processMagnetometer(makeMag(600, 45));
    est.processOrientation(
      makeOrientation({
        tMs: 610,
        compassHeadingDeg: 0,
        headingSource: "webkit_compass",
        compassAccuracyDeg: 40,
      })
    );

    // 4. Extreme Android Euler tilt (|beta| = 80 > 70)
    est.processOrientation(
      makeOrientation({
        tMs: 810,
        compassHeadingDeg: 0,
        headingSource: "absolute_alpha",
        betaDeg: 80,
      })
    );

    // 5. Gyro/compass divergence (compass jumps +40 deg while gyro delta is 0)
    est.processOrientation(
      makeOrientation({ tMs: 1010, compassHeadingDeg: 40 })
    );

    const snap = est.getSnapshot();
    expect(snap.acceptedCompassUpdates).toBe(1);
    expect(snap.rejectedCompassUpdates).toBe(5);
    expect(snap.magneticHealth).toBe("disturbed");
    // Last magnetometer reading (t=600, 45 uT) was valid and fresh at t=1010,
    // while compass failed the gyro/compass divergence gate (orthogonal states).
    expect(snap.magneticFieldCheck).toBe("validated");
    expect(snap.headingAccuracyDeg!).toBeGreaterThanOrEqual(10);
    expect(snap.headingAccuracyDeg!).toBeLessThanOrEqual(180);
  });

  it("distinguishes validated, unavailable (missing/stale), and disturbed magneticFieldCheck states", () => {
    const est = new HeadingEstimator({
      magnetometerFreshMs: 1000,
      minFieldUt: 25,
      maxFieldUt: 65,
      maxFieldDeviationUt: 12,
      buildingCalibration: {
        northOffsetVerified: true,
        trueNorthOffsetDeg: 0,
        magneticDeclinationDeg: 0,
      },
    });

    // 1. Missing magnetometer: compass still accepted conservatively, but NEVER clean/validated.
    expect(est.getSnapshot(0).magneticFieldCheck).toBe("unavailable");
    est.processOrientation(makeOrientation({ tMs: 0, compassHeadingDeg: 0 }));
    let snap = est.getSnapshot(0);
    expect(snap.acceptedCompassUpdates).toBe(1);
    expect(snap.magneticFieldCheck).toBe("unavailable");
    expect(snap.magneticHealth).toBe("unavailable");
    expect(snap.magneticHealth).not.toBe("clean");

    // 2. Fresh valid magnetometer -> validated + clean.
    est.processMagnetometer(makeMag(100, 45));
    est.processOrientation(makeOrientation({ tMs: 150, compassHeadingDeg: 0 }));
    snap = est.getSnapshot(150);
    expect(snap.magneticFieldCheck).toBe("validated");
    expect(snap.magneticHealth).toBe("clean");

    // 3. Fresh out-of-range magnetometer -> disturbed + compass rejected.
    est.processMagnetometer(makeMag(300, 88));
    est.processOrientation(makeOrientation({ tMs: 350, compassHeadingDeg: 0 }));
    snap = est.getSnapshot(350);
    expect(snap.magneticFieldCheck).toBe("disturbed");
    expect(snap.magneticHealth).toBe("disturbed");
    expect(snap.rejectedCompassUpdates).toBe(1);

    // 4. Recovers to validated + clean on fresh normal reading.
    est.processMagnetometer(makeMag(500, 45));
    est.processOrientation(makeOrientation({ tMs: 550, compassHeadingDeg: 0 }));
    snap = est.getSnapshot(550);
    expect(snap.magneticFieldCheck).toBe("validated");
    expect(snap.magneticHealth).toBe("clean");

    // 5. Reading becomes stale (> 1000 ms old) -> transitions back to unavailable.
    expect(est.getSnapshot(1600).magneticFieldCheck).toBe("unavailable");
    est.processOrientation(makeOrientation({ tMs: 1650, compassHeadingDeg: 0 }));
    snap = est.getSnapshot(1650);
    expect(snap.magneticFieldCheck).toBe("unavailable");
    expect(snap.magneticHealth).toBe("unavailable");
    expect(snap.magneticHealth).not.toBe("clean");

    // 6. Reset clears magnetometer state back to unavailable.
    est.reset();
    expect(est.getSnapshot(1700).magneticFieldCheck).toBe("unavailable");
  });
});
