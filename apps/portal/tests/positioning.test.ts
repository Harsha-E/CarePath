/**
 * Multimodal Positioning Suite — Unit & Integration Tests
 *
 * Tests AdaptivePdrEngine, FloorTransitionMachine, MapMatcher, RoomSignCalibrator,
 * DynamicObstacleTracker, and single-owner PositioningSession against GVP fixtures.
 */

import assert from "node:assert/strict";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import {
  AdaptivePdrEngine,
  DynamicObstacleTracker,
  FloorTransitionMachine,
  PositioningSession,
  extractRoomCodesFromText,
  matchPositionToFloor,
  matchRoomSignsFromOcr,
} from "../src/lib/positioning/index.ts";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const gvp = createCollegeBuildingProject("tnt_test", "Tester");
const facility = gvp.draft;
const floorG = facility.buildings[0].floors[0];
const qrAnchors = gvp.qr_anchors_draft;

test("AdaptivePdrEngine detects valid walking steps and rejects tiny jitter", () => {
  const pdr = new AdaptivePdrEngine();
  // Tiny stationary noise should produce 0 steps
  for (let i = 0; i < 20; i++) {
    assert.equal(pdr.processSample(0.05, 0.02, 9.82 + (i % 2) * 0.08, i * 50), null);
  }
  // Simulated 4 brisk walking peaks (~600ms cadence)
  let detected = 0;
  for (let s = 0; s < 4; s++) {
    const base = 2000 + s * 600;
    pdr.processSample(0, 0, 8.1, base); // valley
    const ev = pdr.processSample(0, 0, 12.6, base + 120); // peak
    if (ev) {
      detected += 1;
      assert.ok(ev.strideM >= 0.42 && ev.strideM <= 1.05, `Stride out of range: ${ev.strideM}`);
      assert.ok(ev.confidence >= 0.35 && ev.confidence <= 0.95);
    }
    pdr.processSample(0, 0, 9.8, base + 300);
  }
  assert.ok(detected >= 3, `Expected >=3 steps detected, got ${detected}`);
});

test("RoomSignCalibrator extracts room codes and flags cross-floor mismatch", () => {
  const codes = extractRoomCodesFromText("Room 601 Auditorium · Lab 619(A) · 805");
  assert.deepEqual(codes, ["601", "619(A)", "805"]);

  const sameFloor = matchRoomSignsFromOcr({
    facility,
    rawOcrText: "602 CE-HOD",
    currentFloorId: floorG.id,
  });
  assert.equal(sameFloor.length, 1);
  assert.equal(sameFloor[0].crossFloorMismatch, false);

  const crossFloor = matchRoomSignsFromOcr({
    facility,
    rawOcrText: "805 Class II ECE",
    currentFloorId: floorG.id,
  });
  assert.equal(crossFloor.length, 1);
  assert.equal(crossFloor[0].crossFloorMismatch, true);
  assert.equal(crossFloor[0].floorLabel, "2");
});

test("FloorTransitionMachine never flips floor from soft candidate alone", () => {
  const fm = new FloorTransitionMachine("flr_bsr_06");
  const cand = fm.proposeCandidate("flr_bsr_08", "room_sign_other_floor", 1000);
  assert.equal(cand.currentFloorId, "flr_bsr_06");
  assert.equal(cand.candidateFloorId, "flr_bsr_08");
  assert.equal(cand.status, "awaiting_confirmation");

  const conf = fm.confirmByUser("flr_bsr_08", 2000);
  assert.equal(conf.currentFloorId, "flr_bsr_08");
  assert.equal(conf.candidateFloorId, null);
  assert.equal(conf.status, "confirmed");
});

test("MapMatcher rejects impossible jump without QR reset and accepts corridor moves", () => {
  const corr = floorG.spaces.find((s) => s.type === "corridor")!;
  const [cx, cy] = corr.label_point;

  const ok = matchPositionToFloor({
    floor: floorG,
    prevX: cx,
    prevY: cy,
    candidateX: cx + 0.7,
    candidateY: cy,
  });
  assert.equal(ok.status, "inside_walkable");

  const jump = matchPositionToFloor({
    floor: floorG,
    prevX: cx,
    prevY: cy,
    candidateX: cx + 15,
    candidateY: cy,
  });
  assert.equal(jump.status, "rejected_wall_jump");
  assert.equal(jump.x, cx);
  assert.equal(jump.y, cy);
});

test("DynamicObstacleTracker requires multi-frame confirmation and expires stale items", () => {
  const tracker = new DynamicObstacleTracker({ minHitsToConfirm: 3, ttlMs: 2000 });
  assert.equal(
    tracker.ingest({ id: "o1", kind: "temporary_object", floorId: floorG.id, x: 10, y: 12, confidence: 0.7, timestampMs: 1000 }).length,
    0
  );
  tracker.ingest({ id: "o2", kind: "temporary_object", floorId: floorG.id, x: 10.2, y: 12.1, confidence: 0.72, timestampMs: 1300 });
  assert.equal(
    tracker.ingest({ id: "o3", kind: "temporary_object", floorId: floorG.id, x: 10.1, y: 12.0, confidence: 0.75, timestampMs: 1600 }).length,
    1
  );
  assert.equal(tracker.getConfirmed(floorG.id, 5000).length, 0);
});

test("PositioningSession integrates QR, legacy BSR alias, PDR, and room-sign calibration", () => {
  const session = new PositioningSession({
    facility,
    qrAnchors,
    allowUnverifiedQrInStudio: true,
  });

  // Unknown QR fails closed
  const bad = session.applyQrScan("FAKE-999");
  assert.equal(bad.ok, false);
  assert.equal(session.getEstimate().positioningMode, "lost");

  // Legacy printed BSR-1-QR alias resolves cleanly to Floor 1
  const okAlias = session.applyQrScan("BSR-1-QR");
  assert.equal(okAlias.ok, true);
  assert.equal(session.getEstimate().floorId, "flr_bsr_07");

  // Spotting a Ground Floor room sign while on Floor 1 raises a floor candidate (never silently jumps)
  const ocrCross = session.applyRoomSignOcr("Room 602", 0.8, 3000);
  assert.equal(ocrCross.crossFloorCandidateId, "flr_bsr_06");
  assert.equal(session.getEstimate().floorId, "flr_bsr_07");
  assert.equal(session.getEstimate().floorTransitionStatus, "awaiting_confirmation");

  // Explicit user confirmation switches cleanly
  assert.equal(session.confirmUserFloor("flr_bsr_06", 4000), true);
  assert.equal(session.getEstimate().floorId, "flr_bsr_06");

  // Same-floor room sign on UNVERIFIED draft without camera pose returns landmark-only (never fabricates exact coords)
  const beforeUnc = session.getEstimate().positionUncertaintyM;
  const ocrSame = session.applyRoomSignOcr("602", 0.85, 5000, false);
  assert.deepEqual(ocrSame.matchedCodes, ["602"]);
  assert.equal(ocrSame.appliedMetricUpdate, false);
  assert.equal(session.getEstimate().positionUncertaintyM, beforeUnc);
});

console.log(`\nALL ${passed} MULTIMODAL POSITIONING TESTS PASSED.`);
