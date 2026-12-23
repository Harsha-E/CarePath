/**
 * Adversarial Floor Identity & Floor Transition Regression Suite
 */

import assert from "node:assert/strict";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import {
  FloorIdentityEngine,
  buildCanonicalFloorRegistry,
} from "../src/lib/positioning/floorIdentityEngine.ts";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const gvp = createCollegeBuildingProject("tnt_flr", "Tester");
const facility = gvp.draft;
const qrAnchors = gvp.qr_anchors_draft;

test("FloorIdentityEngine starts UNCERTAIN (never defaults to floors[0])", () => {
  const eng = new FloorIdentityEngine(facility, qrAnchors);
  const snap = eng.getSnapshot();
  assert.equal(snap.state, "UNCERTAIN");
  assert.equal(snap.confirmedFloorId, null);
  assert.equal(snap.confidence, 0);
});

test("Canonical registry exposes real GVP floors (G, 1, 2) and connected staircases only", () => {
  const reg = buildCanonicalFloorRegistry(facility, qrAnchors);
  assert.equal(reg.size, 3);
  assert.equal(reg.has("flr_bsr_06"), true);
  assert.equal(reg.has("flr_bsr_07"), true);
  assert.equal(reg.has("flr_bsr_08"), true);
  assert.ok(reg.get("flr_bsr_06")!.connectedFloorIds.includes("flr_bsr_07"));
  assert.ok(reg.get("flr_bsr_07")!.connectedFloorIds.includes("flr_bsr_08"));
});

test("Rejects cross-facility, wrong-version, unknown-floor, and duplicate QR scans", () => {
  const eng = new FloorIdentityEngine(facility, qrAnchors);
  assert.equal(eng.applyQrEvidence({ facilityId: "fac_wrong", versionId: facility.version_id, floorId: "flr_bsr_06", anchorId: "a1", verified: true, timestampMs: 1000 }).accepted, false);
  assert.equal(eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: "ver_wrong", floorId: "flr_bsr_06", anchorId: "a1", verified: true, timestampMs: 1000 }).accepted, false);
  assert.equal(eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: facility.version_id, floorId: "flr_999", anchorId: "a1", verified: true, timestampMs: 1000 }).accepted, false);
  assert.equal(eng.getSnapshot().confirmedFloorId, null);

  assert.equal(eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: facility.version_id, floorId: "flr_bsr_08", anchorId: "qra_bsr_2_ste", verified: true, timestampMs: 1000 }).accepted, true);
  assert.equal(eng.getSnapshot().confirmedFloorId, "flr_bsr_08");
  assert.equal(eng.getSnapshot().state, "CONFIRMED");

  // Duplicate within 3s suppressed
  assert.equal(eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: facility.version_id, floorId: "flr_bsr_08", anchorId: "qra_bsr_2_ste", verified: true, timestampMs: 2000 }).reason, "DUPLICATE_QR_SUPPRESSED");
});

test("Barometer noise is ignored; sustained descent proposes connected floor without silently flipping", () => {
  const eng = new FloorIdentityEngine(facility, qrAnchors);
  // Raw pressure without confirmed floor cannot guess floor
  eng.applyBarometerSample(1010.0, 500);
  assert.equal(eng.getSnapshot().confirmedFloorId, null);

  // Confirm Floor 2 (elevation 8.0m)
  eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: facility.version_id, floorId: "flr_bsr_08", anchorId: "qra_bsr_2_ste", verified: true, timestampMs: 1000 });
  // Set baseline 1010.0 hPa
  eng.applyBarometerSample(1010.0, 1100);
  // Small HVAC fluctuation (~0.8m) stays CONFIRMED
  eng.applyBarometerSample(1010.1, 1200);
  assert.equal(eng.getSnapshot().state, "CONFIRMED");

  // Sustained pressure increase (+0.48 hPa ≈ -4.0m descent toward Floor 1)
  eng.applyBarometerSample(1010.48, 2000);
  assert.equal(eng.getSnapshot().state, "TRANSITION_SUSPECTED");
  eng.applyBarometerSample(1010.48, 2500);
  assert.equal(eng.getSnapshot().state, "CANDIDATE_FLOOR");
  eng.applyBarometerSample(1010.48, 3000);
  assert.equal(eng.getSnapshot().state, "AWAITING_CONFIRMATION");
  assert.equal(eng.getSnapshot().candidateFloorId, "flr_bsr_07");
  // Confirmed floor remains Floor 2 until confirmed!
  assert.equal(eng.getSnapshot().confirmedFloorId, "flr_bsr_08");

  // Return to baseline (movement reversal / U-turn) clears candidate
  eng.applyBarometerSample(1010.05, 4000);
  assert.equal(eng.getSnapshot().confirmedFloorId, "flr_bsr_08");
});

test("ARCore tracking loss enters RECOVERING; phone tilt (<2.5m) does not change floor", () => {
  const eng = new FloorIdentityEngine(facility, qrAnchors);
  eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: facility.version_id, floorId: "flr_bsr_08", anchorId: "qra_bsr_2_ste", verified: true, timestampMs: 1000 });
  eng.applyArCoreVerticalDelta({ trackingState: "tracking", deltaZM: 0.9, timestampMs: 1500 });
  assert.equal(eng.getSnapshot().state, "CONFIRMED");

  eng.applyArCoreVerticalDelta({ trackingState: "lost", deltaZM: 0, timestampMs: 2000 });
  assert.equal(eng.getSnapshot().state, "RECOVERING");
  assert.equal(eng.getSnapshot().confirmedFloorId, "flr_bsr_08");

  eng.applyArCoreVerticalDelta({ trackingState: "tracking", deltaZM: 0.2, timestampMs: 2500 });
  assert.equal(eng.getSnapshot().state, "CONFIRMED");
});

test("Conflicting OCR raises AWAITING_CONFIRMATION; ambiguous OCR ignored; dispose blocks stale events", () => {
  const eng = new FloorIdentityEngine(facility, qrAnchors);
  eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: facility.version_id, floorId: "flr_bsr_08", anchorId: "qra_bsr_2_ste", verified: true, timestampMs: 1000 });

  eng.applyOcrFloorEvidence("flr_bsr_06", true, 1500);
  assert.equal(eng.getSnapshot().state, "CONFIRMED");

  eng.applyOcrFloorEvidence("flr_bsr_06", false, 2000);
  assert.equal(eng.getSnapshot().state, "AWAITING_CONFIRMATION");
  assert.equal(eng.getSnapshot().candidateFloorId, "flr_bsr_06");
  assert.equal(eng.getSnapshot().confirmedFloorId, "flr_bsr_08");

  eng.dispose();
  assert.equal(eng.applyQrEvidence({ facilityId: facility.facility_id, versionId: facility.version_id, floorId: "flr_bsr_06", anchorId: "qra_g", verified: true, timestampMs: 3000 }).reason, "SESSION_DISPOSED");
});

console.log(`\nALL ${passed} FLOOR IDENTITY ENGINE ADVERSARIAL TESTS PASSED.`);
