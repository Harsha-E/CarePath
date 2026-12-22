/**
 * CarePath CP-2 Deterministic Automated Test Suite (Node --experimental-strip-types).
 *
 * NOTE: These are synthetic/replay verification tests ONLY.
 * They do NOT constitute physical-device validation on Android hardware or in hospitals.
 */

import assert from "node:assert/strict";
import {
  AndroidNativeBridgeAdapter,
  AndroidPwaSensorAdapter,
  DEFAULT_UNCALIBRATED_CP2_CONFIG,
  HeadingEngine,
  ReplaySensorSource,
  alignHeadingObservation,
  norm360,
  remapScreenAngle,
  wrapDeltaDeg,
  type BrowserDeviceMotionLike,
  type FacilityOrientationContext,
  type HeadingDiagnosticEvent,
  type NativeSensorBatchV1,
  type RawSensorSample,
  type VerifiedQrHeadingPrior,
} from "./index.ts";

const G = 9.80665;
const T0 = 1_734_850_000_000;

function makePrior(
  overrides: Partial<VerifiedQrHeadingPrior> & {
    buildingId?: string;
    anchorVerified?: boolean;
  } = {}
): VerifiedQrHeadingPrior {
  return {
    provenance: {
      source: "cp1_resolved_anchor",
      resolutionStatus: "tracking",
      facilityId: "fac_citygen_01",
      versionId: "ver_0001",
      anchorId: "qra_001",
      buildingId: overrides.buildingId ?? "bld_main",
      floorId: "flr_main_00",
      anchorVerified: (overrides.anchorVerified ?? true) as true,
    },
    facingHeadingDeg: overrides.facingHeadingDeg ?? 180,
    scannedAtMs: overrides.scannedAtMs ?? T0,
    cameraAngleUncertaintyDeg: overrides.cameraAngleUncertaintyDeg ?? null,
    surveyUncertaintyDeg: overrides.surveyUncertaintyDeg ?? null,
    wasStationary: overrides.wasStationary ?? true,
  };
}

function flatSample(tsMs: number, overrides: Partial<RawSensorSample> = {}): RawSensorSample {
  return {
    timestampMs: tsMs,
    screenAngleDeg: 0,
    accelWithGravity: { x: 0, y: 0, z: G },
    linearAccel: { x: 0, y: 0, z: 0 },
    gyroRadPerSec: { x: 0, y: 0, z: 0 },
    magUt: null,
    magAccuracy: null,
    osHeading: null,
    adapterSource: "replay",
    ...overrides,
  };
}

function assertAngleClose(actual: number | null, expected: number, tolDeg: number, label: string) {
  assert.notEqual(actual, null, `${label}: expected non-null heading`);
  const diff = Math.abs(wrapDeltaDeg(expected, actual!));
  assert.ok(diff <= tolDeg, `${label}: expected ~${expected}°, got ${actual!.toFixed(2)}° (diff=${diff.toFixed(2)}°)`);
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

async function run() {
  // 1. Frame semantics: QR establishes 'facility' independently of north_offset_verified
  await test("QR anchor establishes facility frame even when north_offset_verified is false", () => {
    const orientation: FacilityOrientationContext = {
      buildingId: "bld_main",
      trueNorthOffsetDeg: 18.5,
      northOffsetVerified: false,
      magneticDeclinationDeg: -0.8,
    };
    const engine = new HeadingEngine({ orientation, nowMs: () => T0 });
    const est = engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180 }));
    assert.equal(est.frame, "facility");
    assert.equal(est.contractHeadingReference, "facility");
    assertAngleClose(est.headingDeg, 0, 1e-6, "facing South -> visitor faces North");
    assert.ok(est.confidence < DEFAULT_UNCALIBRATED_CP2_CONFIG.fusion.maxConfidenceCap);
    assert.ok(est.headingAccuracyDeg! > 10, "QR uncertainty must not be hardcoded to 10 deg");

    // Compass/mag update must be blocked while north_offset_verified is false.
    const diags: HeadingDiagnosticEvent[] = [];
    engine.subscribeDiagnostics((d) => diags.push(d));
    engine.processSample(flatSample(T0 + 20, { magUt: { x: 40, y: 0, z: -20 }, magAccuracy: "high" }));
    assert.ok(diags.some((d) => d.code === "COMPASS_BLOCKED_UNVERIFIED_NORTH"));
  });

  // 2. Unanchored startup uses device_relative
  await test("Unanchored startup uses device_relative frame", () => {
    const engine = new HeadingEngine({ nowMs: () => T0 });
    const est = engine.processSample(flatSample(T0));
    assert.equal(est.frame, "device_relative");
    assert.equal(est.contractHeadingReference, "relative");
  });

  // 3. Double-offset prevention in frameAligner
  await test("frameAligner never double-applies declination or north offset", () => {
    const orientation: FacilityOrientationContext = {
      buildingId: "bld_main",
      trueNorthOffsetDeg: 18.5,
      northOffsetVerified: true,
      magneticDeclinationDeg: -0.8,
    };
    // Already facility -> untouched
    const fac = alignHeadingObservation(
      { deg: 90, frame: "facility", accuracyDeg: 12, source: "mag_only" },
      "facility",
      orientation,
      T0
    );
    assertAngleClose(fac.observation!.deg, 90, 1e-6, "facility passthrough");

    // Already true_north -> declination NOT applied, only north offset subtracted once
    const tn = alignHeadingObservation(
      { deg: 18.5, frame: "true_north", accuracyDeg: 12, source: "os_heading" },
      "facility",
      orientation,
      T0
    );
    assertAngleClose(tn.observation!.deg, 0, 1e-6, "true_north -> facility");

    // magnetic_north -> declination (-0.8) then north offset (-18.5)
    const mag = alignHeadingObservation(
      { deg: 19.3, frame: "magnetic_north", accuracyDeg: 12, source: "mag_only" },
      "facility",
      orientation,
      T0
    );
    assertAngleClose(mag.observation!.deg, 0, 1e-6, "mag -> true -> facility");
  });

  // 4. QR prior provenance validation & moving penalty
  await test("QR prior rejects invalid provenance/building/stale/range and widens when moving", () => {
    const engine = new HeadingEngine({
      orientation: {
        buildingId: "bld_main",
        trueNorthOffsetDeg: 18.5,
        northOffsetVerified: false,
        magneticDeclinationDeg: null,
      },
      nowMs: () => T0,
    });
    assert.throws(() => engine.applyQrHeadingPrior(makePrior({ buildingId: "bld_other" })));
    assert.throws(() => engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 360 })));
    assert.throws(() => engine.applyQrHeadingPrior(makePrior({ scannedAtMs: T0 - 60_000 })));
    assert.throws(() => engine.applyQrHeadingPrior(makePrior({ anchorVerified: false })));

    const statEst = engine.applyQrHeadingPrior(makePrior({ wasStationary: true }));
    engine.reset();
    const moveEst = engine.applyQrHeadingPrior(makePrior({ wasStationary: false }));
    assert.ok(
      moveEst.headingAccuracyDeg! > statEst.headingAccuracyDeg!,
      "Moving QR scan must carry larger uncertainty than stationary scan"
    );
  });

  // 5. Continuous rotation while tilted (45 deg pitch, full 360 deg yaw via dot(omega, up))
  await test("Continuous 90°/180°/270°/360° rotation while tilted 45° uses 3D yaw projection", async () => {
    const pitch = Math.PI / 4; // 45°
    const up = { x: 0, y: Math.sin(pitch), z: Math.cos(pitch) };
    const accel = { x: up.x * G, y: up.y * G, z: up.z * G };
    // CW rotation at 90 deg/s means omega = -(pi/2) * up in right-handed frame
    const omegaCcw = -Math.PI / 2;
    const gyro = { x: up.x * omegaCcw, y: up.y * omegaCcw, z: up.z * omegaCcw };

    const engine = new HeadingEngine({ nowMs: () => T0 });
    engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180 })); // 0° facility
    const dtMs = 20; // 50 Hz
    const samples: RawSensorSample[] = [];
    for (let i = 1; i <= 50; i++) {
      samples.push(flatSample(T0 + i * dtMs, { accelWithGravity: accel, gyroRadPerSec: gyro }));
    }
    await engine.attachAndStart(new ReplaySensorSource(samples));
    // First ~1 sample warms up gravity; remaining ~49 samples @ 20ms * 90 deg/s ≈ 88.2°
    assertAngleClose(engine.getCurrentHeading()!.headingDeg, 90, 4.0, "tilted 90° CW turn");
  });

  // 6. Simultaneous pitch/roll and yaw changes stay finite and well-behaved
  await test("Simultaneous pitch/roll and yaw changes remain stable and finite", async () => {
    const engine = new HeadingEngine({ nowMs: () => T0 });
    engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180 }));
    const samples: RawSensorSample[] = [];
    for (let i = 1; i <= 100; i++) {
      const t = i * 0.02;
      const gx = Math.sin(t * 2) * 2.5;
      const gy = Math.cos(t * 1.5) * 2.5;
      const gz = Math.sqrt(Math.max(1, G * G - gx * gx - gy * gy));
      samples.push(
        flatSample(T0 + i * 20, {
          accelWithGravity: { x: gx, y: gy, z: gz },
          gyroRadPerSec: { x: 0.1 * Math.cos(t), y: -0.1 * Math.sin(t), z: -0.5 },
        })
      );
    }
    await engine.attachAndStart(new ReplaySensorSource(samples));
    const est = engine.getCurrentHeading()!;
    assert.ok(est.headingDeg !== null && Number.isFinite(est.headingDeg));
    assert.ok(est.headingDeg >= 0 && est.headingDeg < 360);
  });

  // 7. Flat-to-upright pose transition has no step discontinuity
  await test("Flat-to-upright pose transition is continuous (no abrupt axis-switch jump)", async () => {
    const engine = new HeadingEngine({
      orientation: {
        buildingId: "bld_main",
        trueNorthOffsetDeg: 0,
        northOffsetVerified: true,
        magneticDeclinationDeg: 0,
      },
      nowMs: () => T0,
    });
    engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180 })); // 0° facility (North)
    const headings: number[] = [];
    engine.subscribe((e) => {
      if (e.headingDeg !== null) headings.push(e.headingDeg);
    });
    const samples: RawSensorSample[] = [];
    // Tilt smoothly from flat (0°) to upright (85°) facing true North (mag pointing +Y flat / -Z upright)
    for (let i = 1; i <= 60; i++) {
      const pitch = ((i / 60) * 85 * Math.PI) / 180;
      const accel = { x: 0, y: Math.sin(pitch) * G, z: Math.cos(pitch) * G };
      // World magnetic field pointing North (0, 40, -20) rotated into device frame by -pitch around X:
      const mag = {
        x: 0,
        y: 40 * Math.cos(pitch) - 20 * Math.sin(pitch),
        z: -40 * Math.sin(pitch) - 20 * Math.cos(pitch),
      };
      samples.push(
        flatSample(T0 + i * 25, {
          accelWithGravity: accel,
          magUt: mag,
          magAccuracy: "high",
        })
      );
    }
    await engine.attachAndStart(new ReplaySensorSource(samples));
    for (let i = 1; i < headings.length; i++) {
      const step = Math.abs(wrapDeltaDeg(headings[i], headings[i - 1]));
      assert.ok(step < 10, `Unexpected heading discontinuity of ${step.toFixed(2)}° at step ${i}`);
    }
  });

  // 8. Screen rotation while stationary preserves remapped vector orientation
  await test("Screen rotation remaps 0/90/180/270 identically without double-rotation", () => {
    const v = { x: 1, y: 2, z: 3 };
    assert.deepEqual(remapScreenAngle(v, 0), { x: 1, y: 2, z: 3 });
    assert.deepEqual(remapScreenAngle(v, 90), { x: -2, y: 1, z: 3 });
    assert.deepEqual(remapScreenAngle(v, 180), { x: -1, y: -2, z: 3 });
    assert.deepEqual(remapScreenAngle(v, 270), { x: 2, y: -1, z: 3 });
    // Full 4x90° cycle returns to original vector
    const back = remapScreenAngle(remapScreenAngle(remapScreenAngle(remapScreenAngle(v, 90), 90), 90), 90);
    assert.deepEqual(back, v);

    // screenRemapped: true skips second remap
    const engine = new HeadingEngine({ nowMs: () => T0 });
    const est = engine.processSample(
      flatSample(T0 + 20, { screenAngleDeg: 90, screenRemapped: true })
    );
    assert.ok(est !== null);
  });

  // 9. Prolonged stationary gyro bias estimation
  await test("Prolonged stationary trace estimates 3D gyro bias and stabilizes drift", async () => {
    const bias = { x: 0.02, y: -0.01, z: 0.03 }; // rad/s
    const engine = new HeadingEngine({ nowMs: () => T0 });
    engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180 }));
    const samples: RawSensorSample[] = [];
    // 10 seconds @ 50 Hz = 500 samples
    for (let i = 1; i <= 500; i++) {
      samples.push(
        flatSample(T0 + i * 20, {
          accelWithGravity: { x: 0, y: 0, z: G },
          linearAccel: { x: 0, y: 0, z: 0 },
          gyroRadPerSec: bias,
        })
      );
    }
    await engine.attachAndStart(new ReplaySensorSource(samples));
    const est = engine.getCurrentHeading()!;
    assert.equal(est.isStationary, true);
    assertAngleClose(est.headingDeg, 0, 2.0, "stationary bias-compensated heading");
  });

  // 10. Magnetic interference rejection
  await test("Magnetic spike (>65 uT) rejected cleanly without corrupting heading", async () => {
    const engine = new HeadingEngine({
      orientation: {
        buildingId: "bld_main",
        trueNorthOffsetDeg: 0,
        northOffsetVerified: true,
        magneticDeclinationDeg: 0,
      },
      nowMs: () => T0,
    });
    engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180 }));
    const diags: HeadingDiagnosticEvent[] = [];
    engine.subscribeDiagnostics((d) => diags.push(d));

    const est = engine.processSample(
      flatSample(T0 + 20, { magUt: { x: 120, y: 0, z: -20 }, magAccuracy: "high" })
    );
    assert.equal(est.magneticInterference, true);
    assert.ok(diags.some((d) => d.code === "MAG_INTERFERENCE"));
    assertAngleClose(est.headingDeg, 0, 1e-3, "heading preserved during mag spike");
  });

  // 11. Stream interruption gap skips gyro integration & widens uncertainty
  await test("2.0s stream gap skips gyro integration and widens uncertainty", () => {
    const engine = new HeadingEngine({ nowMs: () => T0 });
    engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180 }));
    const before = engine.processSample(flatSample(T0 + 20));
    const diags: HeadingDiagnosticEvent[] = [];
    engine.subscribeDiagnostics((d) => diags.push(d));

    // Huge gyro rate after 2s gap must NOT rotate heading.
    const after = engine.processSample(
      flatSample(T0 + 2020, { gyroRadPerSec: { x: 0, y: 0, z: 1.5 } })
    );
    assert.ok(diags.some((d) => d.code === "STREAM_GAP"));
    assertAngleClose(after.headingDeg, before.headingDeg!, 1e-6, "no artificial rotation across gap");
    assert.ok(after.headingAccuracyDeg! > before.headingAccuracyDeg!, "uncertainty must grow across gap");
  });

  // 12. QR relocalization after accumulated gyro drift
  await test("QR relocalization pulls drifted heading back toward anchor wall normal", () => {
    const engine = new HeadingEngine({ nowMs: () => T0 });
    engine.applyQrHeadingPrior(makePrior({ facingHeadingDeg: 180, scannedAtMs: T0 }));
    // Simulate drift by feeding turning gyro samples
    for (let i = 1; i <= 50; i++) {
      engine.processSample(
        flatSample(T0 + i * 20, {
          linearAccel: { x: 0.4, y: 0, z: 0 }, // moving
          gyroRadPerSec: { x: 0, y: 0, z: -0.35 },
        })
      );
    }
    const drifted = engine.getCurrentHeading()!;
    const driftErr = Math.abs(wrapDeltaDeg(0, drifted.headingDeg!));
    assert.ok(driftErr > 10, `Expected accumulated drift > 10°, got ${driftErr.toFixed(2)}°`);

    const corrected = engine.applyQrHeadingPrior(
      makePrior({ facingHeadingDeg: 180, scannedAtMs: T0 + 1000, wasStationary: true })
    );
    const afterErr = Math.abs(wrapDeltaDeg(0, corrected.headingDeg!));
    assert.ok(afterErr < driftErr, "QR relocalization must reduce heading error");
    assert.ok(corrected.headingAccuracyDeg! < drifted.headingAccuracyDeg!);
  });

  // 13. Dual-adapter contract tests (Android PWA + Native Android Bridge)
  await test("Android PWA adapter converts deg/s -> rad/s and emits normalized RawSensorSample", async () => {
    let motionCb: ((ev: BrowserDeviceMotionLike) => void) | null = null;
    const adapter = new AndroidPwaSensorAdapter({
      getScreenAngleDeg: () => 90,
      getTimestampUtcMs: () => T0,
      addDeviceMotionListener: (cb) => {
        motionCb = cb;
        return () => { motionCb = null; };
      },
    });
    const received: RawSensorSample[] = [];
    await adapter.start((s) => received.push(s), () => {});
    motionCb!({
      accelerationIncludingGravity: { x: 0, y: 0, z: G },
      acceleration: { x: 0, y: 0, z: 0 },
      rotationRate: { alpha: 90, beta: 0, gamma: 0 }, // 90 deg/s
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].adapterSource, "android_pwa");
    assert.equal(received[0].screenAngleDeg, 90);
    assert.ok(Math.abs(received[0].gyroRadPerSec!.z - Math.PI / 2) < 1e-6);
    adapter.stop();
  });

  await test("Android Native Bridge adapter validates version, batch ordering, and emits errors", async () => {
    let batchCb: ((b: NativeSensorBatchV1) => void) | null = null;
    const adapter = new AndroidNativeBridgeAdapter({
      subscribeSamples: (cb) => {
        batchCb = cb;
        return () => { batchCb = null; };
      },
      subscribeError: () => () => {},
      start: async () => {},
      stop: () => {},
    });
    const received: RawSensorSample[] = [];
    const errors: Error[] = [];
    await adapter.start((s) => received.push(s), (e) => errors.push(e));

    // Valid batch 1
    batchCb!({
      bridgeVersion: 1,
      batchId: 1,
      samples: [{ timestampUtcMs: T0, screenAngleDeg: 0, accelWithGravity: { x: 0, y: 0, z: G } }],
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].adapterSource, "android_native");

    // Out-of-order batchId rejected
    batchCb!({ bridgeVersion: 1, batchId: 1, samples: [] });
    // Unsupported bridge version rejected
    batchCb!({ bridgeVersion: 2 as 1, batchId: 2, samples: [] });
    assert.equal(errors.length, 2);
    assert.equal(adapter.getState(), "streaming");
    adapter.stop();
    assert.equal(adapter.getState(), "stopped");
  });

  // 14. Angle utility sanity
  await test("norm360 wraps negative and >=360 angles cleanly", () => {
    assert.equal(norm360(-90), 270);
    assert.equal(norm360(360), 0);
    assert.equal(norm360(725), 5);
  });

  console.log(`\nALL ${passed} CP-2 TESTS PASSED (synthetic/replay only — physical Android verification pending).`);
}

run().catch((err) => {
  console.error("CP-2 TEST FAILURE:", err);
  process.exit(1);
});
