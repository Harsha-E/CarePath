import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import commonSchema from "@schemas/common.schema.json";
import positionEstimateSchema from "@schemas/position_estimate.schema.json";
import { HeadingPipeline } from "../../src/pdr/HeadingPipeline.ts";
import { PositioningPipeline } from "../../src/pdr/PositioningPipeline.ts";
import {
  MOCK_MANIFEST_URL,
  MockBundleProvider,
} from "../../src/qr/MockBundleProvider.ts";
import { PositionCorrectionManager } from "../../src/qr/PositionCorrectionManager.ts";
import { QRAnchorResolver } from "../../src/qr/QRAnchorResolver.ts";
import type { PositionEstimate } from "../../src/contracts/reexports.ts";

function createValidator() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(commonSchema);
  ajv.addSchema(positionEstimateSchema);
  const validate = ajv.getSchema(positionEstimateSchema.$id);
  if (!validate) throw new Error("Failed to compile position_estimate.schema.json");
  return validate;
}

async function setupSystem(opts: { beforeCommitHook?: () => void } = {}) {
  let monoMs = 1000;
  let utcMs = 1734847200000;
  const provider = new MockBundleProvider();
  const bundle = await provider.loadBundle(MOCK_MANIFEST_URL);
  const resolver = new QRAnchorResolver(provider);
  const heading = new HeadingPipeline();
  const positioning = new PositioningPipeline({
    nowMonotonicMs: () => monoMs,
    nowUtcMs: () => utcMs,
  });
  const correction = new PositionCorrectionManager({
    resolver,
    positioningPipeline: positioning,
    headingPipeline: heading,
    options: {
      nowMonotonicMs: () => monoMs,
      nowUtcMs: () => utcMs,
      beforeCommitHook: opts.beforeCommitHook,
    },
  });

  return {
    bundle,
    heading,
    positioning,
    correction,
    advanceMs: (ms: number) => {
      monoMs += ms;
      utcMs += ms;
    },
  };
}

describe("PositionCorrectionManager — QR relocalization & atomic transactions", () => {
  it("initializes from qra_001 with 1.0 m default radius, 15 deg nominal heading uncertainty, and validates schema", async () => {
    const validate = createValidator();
    const sys = await setupSystem();
    const q1 = sys.bundle.qrAnchors.anchors[0];
    const emitted: PositionEstimate[] = [];
    sys.positioning.subscribe({ onSnapshot: (s) => emitted.push(s.estimate) });

    sys.positioning.updateContext({
      sensorHealth: "active",
      heading: sys.heading.getSnapshot(),
    });

    const res = sys.correction.processRawScan(
      JSON.stringify(q1.qr_payload),
      "mock_fixture"
    );
    expect(res.applied).toBe(true);
    if (res.applied) {
      expect(res.accuracyRadiusM).toBe(1.0);
      expect(res.headingAccuracyDeg).toBe(15.0);
      expect(res.nominalVisitorHeadingDeg).toBe(0);
    }

    const snap = sys.positioning.getSnapshot();
    expect(snap.estimate.source).toBe("qr_anchor");
    expect(snap.estimate.last_anchor_id).toBe("qra_001");
    expect(snap.estimate.x).toBe(5.0);
    expect(snap.estimate.y).toBe(0.5);
    expect(snap.estimate.z_m).toBe(0.0);
    expect(snap.estimate.accuracy_radius_m).toBe(1.0);
    expect(snap.estimate.heading_accuracy_deg).toBe(15.0);
    expect(validate(snap.estimate)).toBe(true);

    // Subsequent gyro turn refines the nominal QR heading.
    sys.heading.processMotion({
      timestampMonotonicMs: 1000,
      timestampUtcMs: 1734847200000,
      dtSec: null,
      dtClamped: false,
      acceleration: { x: 0, y: 0, z: 9.81 },
      accelerationSource: "including_gravity",
      accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
      rotationRateRadPerSec: { x: 0, y: 0, z: 0 },
      rotationRateDegPerSec: null,
      reportedIntervalMs: 50,
      screenOrientationAngleDeg: 0,
    });
    for (let i = 1; i <= 10; i++) {
      sys.heading.processMotion({
        timestampMonotonicMs: 1000 + i * 50,
        timestampUtcMs: 1734847200000 + i * 50,
        dtSec: 0.05,
        dtClamped: false,
        acceleration: { x: 0, y: 0, z: 9.81 },
        accelerationSource: "including_gravity",
        accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 },
        rotationRateRadPerSec: { x: 0, y: 0, z: -Math.PI / 2 },
        rotationRateDegPerSec: null,
        reportedIntervalMs: 50,
        screenOrientationAngleDeg: 0,
      });
    }
    expect(sys.heading.getSnapshot().walkingHeadingDeg).toBeCloseTo(45, 1);

    // Next accepted step resumes PDR tracking while keeping last_anchor_id.
    const afterStep = sys.positioning.processStep(
      {
        stepIndex: 1,
        timestampMonotonicMs: 1550,
        timestampUtcMs: 1734847200550,
        periodMs: 550,
        peakAccelMs2: 1.6,
        valleyAccelMs2: -1.4,
        amplitudeMs2: 3.0,
        quality: 0.9,
        accelerationSource: "including_gravity",
        walkingState: "walking",
      },
      {
        stepLengthM: 0.7,
        uncertaintyM: 0.08,
        method: "weinberg_default",
        calibrationFactorK: 0.5,
        clamped: false,
      },
      sys.heading.getSnapshot(),
      "active"
    );
    expect(afterStep.estimate.source).toBe("pdr");
    expect(afterStep.estimate.last_anchor_id).toBe("qra_001");
    expect(validate(afterStep.estimate)).toBe(true);
    expect(emitted.every((e) => validate(e))).toBe(true);
  });

  it("handles same-floor drift residual, cross-floor transition (qra_002 -> qra_003), and duplicate debounce", async () => {
    const validate = createValidator();
    const sys = await setupSystem();
    const [q1, q2, q3] = sys.bundle.qrAnchors.anchors;
    const statuses: string[] = [];
    sys.positioning.subscribe({
      onSnapshot: (s) => {
        statuses.push(s.estimate.status);
        expect(validate(s.estimate)).toBe(true);
      },
    });
    sys.positioning.updateContext({
      sensorHealth: "active",
      heading: sys.heading.getSnapshot(),
    });

    // Init at qra_001
    expect(sys.correction.processRawScan(JSON.stringify(q1.qr_payload), "mock_fixture").applied).toBe(true);

    // Duplicate within debounce window rejected
    const dup = sys.correction.processRawScan(JSON.stringify(q1.qr_payload), "mock_fixture");
    expect(!dup.applied && dup.code).toBe("DUPLICATE_SCAN");

    // Same-floor relocalization at qra_002 computes residual and resets drift
    sys.advanceMs(5000);
    const sameFloor = sys.correction.processRawScan(JSON.stringify(q2.qr_payload), "mock_fixture");
    expect(sameFloor.applied).toBe(true);
    if (sameFloor.applied) {
      expect(sameFloor.floorChanged).toBe(false);
      expect(sameFloor.residualM).toBeCloseTo(Math.hypot(17.5 - 5.0, 6.0 - 0.5), 2);
    }

    // Cross-floor transition qra_002 (G, z=0) -> qra_003 (L1, z=4.0)
    sys.advanceMs(5000);
    const crossFloor = sys.correction.processRawScan(JSON.stringify(q3.qr_payload), "mock_fixture");
    expect(crossFloor.applied).toBe(true);
    if (crossFloor.applied) {
      expect(crossFloor.floorChanged).toBe(true);
      expect(crossFloor.floorId).toBe("flr_main_01");
      expect(crossFloor.nominalVisitorHeadingDeg).toBe(180);
    }
    const post = sys.positioning.getSnapshot();
    expect(post.estimate.floor_id).toBe("flr_main_01");
    expect(post.estimate.z_m).toBe(4.0);
    expect(post.diagnostics.trajectory).toHaveLength(1);
    expect(statuses).toContain("floor_transition");
  });

  async function setupSeeded(beforeCommitHook?: () => void) {
    const sys = await setupSystem({ beforeCommitHook });
    sys.positioning.updateContext({
      sensorHealth: "active",
      heading: sys.heading.getSnapshot(),
    });
    const q1 = sys.bundle.qrAnchors.anchors[0];
    expect(
      sys.correction.processRawScan(JSON.stringify(q1.qr_payload), "mock_fixture")
        .applied
    ).toBe(true);
    sys.advanceMs(4000);
    return {
      sys,
      beforePos: sys.positioning.captureCheckpoint(),
      beforeHdg: sys.heading.captureCheckpoint(),
    };
  }

  it("atomic failure 1: preserves ALL prior state when position prep is valid and heading prep fails", async () => {
    const { sys, beforePos, beforeHdg } = await setupSeeded();
    const q2 = sys.bundle.qrAnchors.anchors[1];
    const res = sys.correction.processRawScan(
      JSON.stringify(q2.qr_payload),
      "mock_fixture",
      { headingAccuracyDeg: 999 }
    );
    expect(!res.applied && res.code).toBe("HEADING_PREPARE_FAILED");
    expect(sys.positioning.captureCheckpoint()).toEqual(beforePos);
    expect(sys.heading.captureCheckpoint()).toEqual(beforeHdg);
  });

  it("atomic failure 2: preserves ALL prior state when heading prep is valid and position prep fails (bad accuracy)", async () => {
    const { sys, beforePos, beforeHdg } = await setupSeeded();
    const q2 = sys.bundle.qrAnchors.anchors[1];
    const res = sys.correction.processRawScan(
      JSON.stringify(q2.qr_payload),
      "mock_fixture",
      { accuracyRadiusM: -5 }
    );
    expect(!res.applied && res.code).toBe("POSITION_PREPARE_FAILED");
    expect(sys.positioning.captureCheckpoint()).toEqual(beforePos);
    expect(sys.heading.captureCheckpoint()).toEqual(beforeHdg);
  });

  it("atomic failure 3: preserves ALL prior state on facility mismatch during position prep", async () => {
    const { sys, beforePos, beforeHdg } = await setupSeeded();
    const q2 = sys.bundle.qrAnchors.anchors[1];
    const otherResolved = {
      anchor: { ...q2, id: "qra_other", short_code: "OTH-01" },
      building: sys.bundle.facility.buildings[0],
      floor: sys.bundle.facility.buildings[0].floors[0],
      navNode: sys.bundle.navGraph.nodes[0],
      nominalVisitorHeadingDeg: 90,
      mintedVersionMismatch: false,
      mintedVersionId: null,
      warnings: [],
      bundleFacilityId: "fac_other_hospital",
      bundleVersionId: "ver_0001",
      sourceMode: "mock_fixture" as const,
      origin: "mock_fixture" as const,
    };
    const res = sys.correction.applyResolvedAnchor(otherResolved);
    expect(!res.applied && res.code).toBe("FACILITY_MISMATCH");
    expect(sys.positioning.captureCheckpoint()).toEqual(beforePos);
    expect(sys.heading.captureCheckpoint()).toEqual(beforeHdg);
  });

  it("atomic failure 4: preserves ALL prior state when cross-validation between prepared heading and position fails", async () => {
    const { sys, beforePos, beforeHdg } = await setupSeeded();
    const q2 = sys.bundle.qrAnchors.anchors[1];
    const origPrepare = sys.positioning.prepareAnchorCorrection.bind(
      sys.positioning
    );
    // Simulate a prepared position returning an inconsistent heading vs headingPrep.
    sys.positioning.prepareAnchorCorrection = (params) => {
      const r = origPrepare(params);
      if (!r.ok) return r;
      return {
        ok: true,
        prepared: {
          ...r.prepared,
          nextPose: {
            ...r.prepared.nextPose,
            headingDeg: (r.prepared.nextPose.headingDeg + 45) % 360,
          },
        },
      };
    };

    const res = sys.correction.processRawScan(
      JSON.stringify(q2.qr_payload),
      "mock_fixture"
    );
    expect(!res.applied && res.code).toBe("VALIDATION_FAILED");
    expect(sys.positioning.captureCheckpoint()).toEqual(beforePos);
    expect(sys.heading.captureCheckpoint()).toEqual(beforeHdg);
  });

  it("atomic failure 5: rolls back BOTH pipelines if coordinator throws immediately before commit", async () => {
    let shouldThrow = false;
    const { sys, beforePos, beforeHdg } = await setupSeeded(() => {
      if (shouldThrow) throw new Error("Simulated commit failure");
    });
    shouldThrow = true;
    const q2 = sys.bundle.qrAnchors.anchors[1];
    const res = sys.correction.processRawScan(
      JSON.stringify(q2.qr_payload),
      "mock_fixture"
    );
    expect(!res.applied && res.code).toBe("COMMIT_FAILED");
    expect(sys.positioning.captureCheckpoint()).toEqual(beforePos);
    expect(sys.heading.captureCheckpoint()).toEqual(beforeHdg);
  });
});
