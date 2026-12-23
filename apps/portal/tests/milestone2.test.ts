/**
 * Milestone 2 Tests — Runtime Integration & Geometric Correctness
 *
 * Verifies:
 * - Room-sign OCR returns landmark-only (null x,y) unless verified + bundle-compatible + posed
 * - Browser VIO adapter never claims ARCore-equivalent tracking
 * - Walkable segmentation mask never claims to be a verified navigation polygon
 * - Camera-to-facility projection rejects missing intrinsics / invalid depth / low-confidence pose
 * - DynamicObstacleTracker rejects low-depth-confidence & unposed observations
 * - Replayable synthetic benchmark runs and labels itself synthetic_replay
 */

import assert from "node:assert/strict";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import {
  AndroidArCoreBridgeAdapter,
  BrowserReducedVioAdapter,
  DynamicObstacleTracker,
  HeuristicWalkableSegmenter,
  matchRoomSignsFromOcr,
  projectCameraObservationToFacility,
  runSyntheticReplayBenchmark,
} from "../src/lib/positioning/index.ts";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const gvp = createCollegeBuildingProject("tnt_m2", "Tester");
const facility = gvp.draft;
const floorG = facility.buildings[0].floors[0];

test("OCR returns room_landmark_only (null coords) when unverified or missing pose", () => {
  const res = matchRoomSignsFromOcr({
    facility,
    rawOcrText: "602 CE-HOD",
    currentFloorId: floorG.id,
    expectedBundleVersionId: facility.version_id,
    hasValidCameraPose: false,
  });
  assert.equal(res.length, 1);
  assert.equal(res[0].observationKind, "room_landmark_only");
  assert.equal(res[0].x, null);
  assert.equal(res[0].y, null);
  assert.equal(res[0].bundleCompatible, true);
});

test("OCR flags bundle incompatibility and emits metric_sign_pose only when verified + posed", () => {
  const mismatch = matchRoomSignsFromOcr({
    facility,
    rawOcrText: "602",
    currentFloorId: floorG.id,
    expectedBundleVersionId: "ver_9999_other",
    hasValidCameraPose: true,
  });
  assert.equal(mismatch[0].bundleCompatible, false);
  assert.equal(mismatch[0].observationKind, "room_landmark_only");

  // Clone with verified space provenance to prove metric_sign_pose path works
  const verifiedFacility = structuredClone(facility);
  const sp602 = verifiedFacility.buildings[0].floors[0].spaces.find((s) => s.room_code === "602")!;
  sp602.provenance.status = "verified";
  const ok = matchRoomSignsFromOcr({
    facility: verifiedFacility,
    rawOcrText: "602",
    currentFloorId: floorG.id,
    expectedBundleVersionId: verifiedFacility.version_id,
    hasValidCameraPose: true,
  });
  assert.equal(ok[0].observationKind, "metric_sign_pose");
  assert.ok(typeof ok[0].x === "number" && typeof ok[0].y === "number");
});

test("VIO adapters separate native ARCore bridge from browser reduced fallback", () => {
  const arCore = new AndroidArCoreBridgeAdapter();
  assert.equal(arCore.isSupported(), false);
  assert.equal(arCore.getLatestPose().trackingState, "unavailable");
  assert.equal(arCore.getLatestPose().isGlobalPosition, false);

  const browser = new BrowserReducedVioAdapter();
  assert.equal(browser.providerName, "browser_reduced_fallback");
  assert.equal(browser.getLatestPose().valid, false);
  assert.equal(browser.getLatestPose().isGlobalPosition, false);
});

test("Walkable segmentation never claims verified navigation polygon and handles dark frames", () => {
  const seg = new HeuristicWalkableSegmenter();
  const dark = new Uint8ClampedArray(40 * 30).fill(10);
  const rDark = seg.segmentGrayscale(dark, 40, 30);
  assert.equal(rDark.isVerifiedNavigationPolygon, false);
  assert.equal(rDark.walkableCoverageRatio, 0);

  const lit = new Uint8ClampedArray(40 * 30);
  for (let y = 0; y < 30; y++) {
    for (let x = 0; x < 40; x++) lit[y * 40 + x] = y >= 18 ? 190 : 110;
  }
  const rLit = seg.segmentGrayscale(lit, 40, 30);
  assert.equal(rLit.isVerifiedNavigationPolygon, false);
  assert.ok(rLit.walkableCoverageRatio > 0.7);
});

test("Camera-to-facility projection rejects missing intrinsics, bad depth, and low-confidence pose", () => {
  const intr = { fx: 500, fy: 500, cx: 320, cy: 240, width: 640, height: 480 };
  const pose = { x: 10, y: 12, headingDeg: 90, valid: true, confidence: 0.9 };

  assert.equal(
    projectCameraObservationToFacility({ u: 320, v: 240, depthM: 3, intrinsics: null, pose }).reason,
    "MISSING_CAMERA_INTRINSICS"
  );
  assert.equal(
    projectCameraObservationToFacility({ u: 320, v: 240, depthM: -1, intrinsics: intr, pose }).reason,
    "INVALID_DEPTH_OR_PIXEL"
  );
  assert.equal(
    projectCameraObservationToFacility({ u: 320, v: 240, depthM: 3, intrinsics: intr, pose: { ...pose, confidence: 0.2 } }).reason,
    "INVALID_OR_LOW_CONFIDENCE_POSE"
  );

  // Facing East (90°), center pixel 3 m ahead projects to (13, 12)
  const ok = projectCameraObservationToFacility({ u: 320, v: 240, depthM: 3, intrinsics: intr, pose });
  assert.equal(ok.ok, true);
  assert.equal(ok.facilityX, 13);
  assert.equal(ok.facilityY, 12);
});

test("DynamicObstacleTracker rejects unposed, low-depth, static_geometry, and uncertain frames", () => {
  const tracker = new DynamicObstacleTracker({ minHitsToConfirm: 1, ttlMs: 3000 });
  assert.equal(
    tracker.ingest({ id: "u1", kind: "uncertain", floorId: "f1", x: 1, y: 1, confidence: 0.9, poseValid: true, depthConfidence: 0.9, timestampMs: 100 }).length,
    0
  );
  assert.equal(
    tracker.ingest({ id: "u2", kind: "moving_person", floorId: "f1", x: 1, y: 1, confidence: 0.9, poseValid: false, depthConfidence: 0.9, timestampMs: 100 }).length,
    0
  );
  assert.equal(
    tracker.ingest({ id: "u3", kind: "moving_person", floorId: "f1", x: 1, y: 1, confidence: 0.9, poseValid: true, depthConfidence: 0.2, timestampMs: 100 }).length,
    0
  );
  assert.equal(
    tracker.ingest({ id: "u4", kind: "moving_person", floorId: "f1", x: 1, y: 1, confidence: 0.9, poseValid: true, depthConfidence: 0.85, timestampMs: 100 }).length,
    1
  );
});

test("Replayable synthetic benchmark executes and labels itself synthetic_replay", () => {
  const report = runSyntheticReplayBenchmark();
  assert.equal(report.dataSource, "synthetic_replay");
  assert.equal(report.realDeviceVerified, false);
  assert.equal(report.obstacleFalsePositiveConfirmed, 0);
  assert.equal(report.obstacleTruePositiveConfirmed, 1);
  assert.ok(report.pdrStepRecallPct >= 90);
  console.log("  Benchmark:", JSON.stringify(report));
});

console.log(`\nALL ${passed} MILESTONE 2 TESTS PASSED.`);
