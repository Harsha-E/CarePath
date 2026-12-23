/**
 * Milestone 3 Regression Tests — Unified Positioning Session, Covariance & Obstacle Semantics
 */

import assert from "node:assert/strict";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import {
  AndroidArCoreBridgeAdapter,
  DynamicObstacleTracker,
  PositioningSession,
  getNativeAndroidCapabilities,
  pollNativeMlKitOcr,
} from "../src/lib/positioning/index.ts";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const gvp = createCollegeBuildingProject("tnt_m3", "Tester");
const facility = gvp.draft;
const qrAnchors = gvp.qr_anchors_draft;

test("QR -> PDR -> OCR -> QR reset works in one unified PositioningSession with 3x3 covariance", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  assert.equal(s.getEstimate().lifecycleState, "running");

  // 1. Initial QR scan
  assert.equal(s.applyQrScan("GVP-G-ENT", 1000).ok, true);
  const afterQr = s.getEstimate();
  assert.equal(afterQr.floorId, "flr_bsr_06");
  const qrVarX = afterQr.covariance3x3[0];

  // 2. Walk 3 steps via PDR (heading 90° = East)
  s.updateHeading(90, 15, "facility", 1200);
  const prePdrVarH = s.getEstimate().covariance3x3[8];
  let steps = 0;
  for (let i = 0; i < 3; i++) {
    const base = 2000 + i * 600;
    s.processAccelSample(0, 0, 8.1, base);
    if (s.processAccelSample(0, 0, 12.6, base + 120)) steps += 1;
    s.processAccelSample(0, 0, 9.8, base + 300);
  }
  assert.ok(steps >= 2, `Expected >=2 steps, got ${steps}`);
  const afterPdr = s.getEstimate();
  assert.ok(afterPdr.covariance3x3[0] >= qrVarX, "Position variance must grow with PDR steps");
  assert.ok(afterPdr.covariance3x3[8] > prePdrVarH, "Heading variance must grow monotonically with PDR steps");

  // 3. Unverified OCR match does NOT overwrite position or shrink uncertainty
  const beforeOcrUnc = afterPdr.positionUncertaintyM;
  const ocrRes = s.applyRoomSignOcr("602", 0.85, 5000, false);
  assert.equal(ocrRes.appliedMetricUpdate, false);
  assert.equal(s.getEstimate().positionUncertaintyM, beforeOcrUnc);

  // 4. Subsequent QR scan resets accumulated drift & variance
  assert.equal(s.applyQrScan("GVP-G-ENT", 6000).ok, true);
  assert.ok(s.getEstimate().covariance3x3[0] <= afterPdr.covariance3x3[0]);
  s.dispose();
});

test("Low-confidence / uncertain camera observations are retained as non-spatial warnings ONLY", () => {
  const tracker = new DynamicObstacleTracker({ minHitsToConfirm: 1, ttlMs: 3000 });
  const confirmed = tracker.ingest({
    id: "cam_1",
    kind: "uncertain",
    floorId: "flr_bsr_06",
    x: 10,
    y: 10,
    confidence: 0.7,
    poseValid: false,
    depthConfidence: 0.3,
    timestampMs: 1000,
  });
  assert.equal(confirmed.length, 0, "Uncertain observation must NEVER become a spatially confirmed obstacle");
  const warnings = tracker.getNonSpatialWarnings("flr_bsr_06", 1100);
  assert.equal(warnings.length, 1, "Uncertain observation must be retained as a non-spatial UI warning");
  assert.equal(warnings[0].reason, "uncertain_detection");

  // Expires cleanly after TTL
  assert.equal(tracker.getNonSpatialWarnings("flr_bsr_06", 5000).length, 0);
});

test("Session lifecycle: pause, resume, reset, dispose and camera denial safety", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  s.applyQrScan("GVP-G-ENT", 1000);
  s.setVisualStatus("unavailable", 1100);
  // Camera unavailable does NOT break PDR
  s.processAccelSample(0, 0, 8.0, 2000);
  const stepped = s.processAccelSample(0, 0, 12.8, 2120);
  assert.equal(stepped, true);

  s.pause();
  assert.equal(s.getEstimate().lifecycleState, "paused");
  s.resume();
  assert.equal(s.getEstimate().lifecycleState, "running");

  s.reset();
  assert.equal(s.getEstimate().positioningMode, "lost");
  assert.equal(s.getEstimate().floorId, null);

  let calledAfterDispose = false;
  const unsub = s.subscribe(() => {
    calledAfterDispose = true;
  });
  unsub();
  calledAfterDispose = false;
  s.dispose();
  assert.equal(s.getEstimate().lifecycleState, "disposed");
  assert.equal(calledAfterDispose, false);
});

test("Native Android ARCore & ML Kit OCR bridges fail honestly in browser/Node runtime", () => {
  const caps = getNativeAndroidCapabilities();
  assert.equal(caps.arCoreAvailable, false);
  assert.equal(caps.mlKitOcrAvailable, false);
  assert.equal(pollNativeMlKitOcr(), null);
  assert.equal(new AndroidArCoreBridgeAdapter().getLatestPose().trackingState, "unavailable");
});

console.log(`\nALL ${passed} MILESTONE 3 TESTS PASSED.`);
