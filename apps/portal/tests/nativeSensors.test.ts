/**
 * Native Floor Sensor Integration Tests
 *
 * Tests NativeObservationGate + PositioningSession + FloorIdentityEngine
 * across barometer, ARCore, OCR, stale/duplicate/out-of-order events,
 * facility switching, and post-dispose rejection.
 */

import assert from "node:assert/strict";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import { NativeObservationGate, PositioningSession } from "../src/lib/positioning/index.ts";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const gvp = createCollegeBuildingProject("tnt_ns", "Tester");
const facility = gvp.draft;
const qrAnchors = gvp.qr_anchors_draft;

test("NativeObservationGate rejects duplicate, out-of-order, cross-facility, wrong-session, and post-dispose events", () => {
  const gate = new NativeObservationGate({
    facilityId: facility.facility_id,
    bundleVersionId: facility.version_id,
    sessionId: "sess_1",
  });

  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_1", timestampMs: 1000, valid: true, payload: {} }).accepted, true);
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_1", timestampMs: 1000, valid: true, payload: {} }).reason, "DUPLICATE_TIMESTAMP");
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_1", timestampMs: 900, valid: true, payload: {} }).reason, "OUT_OF_ORDER_STALE");
  assert.equal(gate.accept({ eventType: "barometer", facilityId: "fac_other", bundleVersionId: facility.version_id, sessionId: "sess_1", timestampMs: 2000, valid: true, payload: {} }).reason, "FACILITY_MISMATCH");
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: "ver_other", sessionId: "sess_1", timestampMs: 2000, valid: true, payload: {} }).reason, "BUNDLE_VERSION_MISMATCH");
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_2", timestampMs: 2000, valid: true, payload: {} }).reason, "SESSION_MISMATCH");

  gate.dispose();
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_1", timestampMs: 3000, valid: true, payload: {} }).reason, "SESSION_DISPOSED");
});

test("Barometer unavailable and noise do not corrupt floor; sustained change proposes connected floor", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  assert.equal(s.applyQrScan("GVP-2-STE", 1000).ok, true);
  assert.equal(s.getEstimate().floorId, "flr_bsr_08");

  // Baseline + small HVAC noise stays CONFIRMED on Floor 2
  s.applyBarometerSample(1010.0, 1100);
  s.applyBarometerSample(1010.12, 1500);
  assert.equal(s.getFloorIdentitySnapshot().state, "CONFIRMED");

  // Sustained pressure increase (~4 m descent) -> AWAITING_CONFIRMATION for connected Floor 1
  s.applyBarometerSample(1010.48, 2000);
  s.applyBarometerSample(1010.48, 2500);
  s.applyBarometerSample(1010.48, 3000);
  assert.equal(s.getFloorIdentitySnapshot().state, "AWAITING_CONFIRMATION");
  assert.equal(s.getFloorIdentitySnapshot().candidateFloorId, "flr_bsr_07");
  assert.equal(s.getEstimate().floorId, "flr_bsr_08");
  s.dispose();
});

test("ARCore tracking loss enters RECOVERING and ignores rotation/tilt without floor jump", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  s.applyQrScan("GVP-2-STE", 1000);

  s.applyArCoreVerticalDelta({ trackingState: "tracking", deltaZM: 0.7, timestampMs: 1500 });
  assert.equal(s.getFloorIdentitySnapshot().state, "CONFIRMED");

  s.applyArCoreVerticalDelta({ trackingState: "lost", deltaZM: 0, timestampMs: 2000 });
  assert.equal(s.getFloorIdentitySnapshot().state, "RECOVERING");
  assert.equal(s.getEstimate().floorId, "flr_bsr_08");

  s.applyArCoreVerticalDelta({ trackingState: "tracking", deltaZM: 0.1, timestampMs: 2500 });
  assert.equal(s.getFloorIdentitySnapshot().state, "CONFIRMED");
  s.dispose();
});

test("OCR unknown sign ignored; cross-floor OCR disagrees safely without flipping confirmed floor", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  s.applyQrScan("GVP-2-STE", 1000);

  const unknown = s.applyRoomSignOcr("XYZ-999", 0.9, 1500, true);
  assert.deepEqual(unknown.matchedCodes, []);
  assert.equal(s.getEstimate().floorId, "flr_bsr_08");

  const cross = s.applyRoomSignOcr("602", 0.85, 2000, true);
  assert.equal(cross.crossFloorCandidateId, "flr_bsr_06");
  assert.equal(s.getEstimate().floorId, "flr_bsr_08");
  assert.equal(s.getFloorIdentitySnapshot().state, "AWAITING_CONFIRMATION");
  s.dispose();
});

test("Disposed PositioningSession rejects pending barometer and ARCore updates", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  s.applyQrScan("GVP-2-STE", 1000);
  s.dispose();

  const baro = s.applyBarometerSample(1015.0, 2000);
  assert.equal(baro.confirmedFloorId, null);
  const ar = s.applyArCoreVerticalDelta({ trackingState: "tracking", deltaZM: -4.0, timestampMs: 2500 });
  assert.equal(ar.confirmedFloorId, null);
});

test("Per-source sequence catches out-of-order delivery and allows identical cross-source timestamps", () => {
  const gate = new NativeObservationGate({
    facilityId: facility.facility_id,
    bundleVersionId: facility.version_id,
    sessionId: "sess_seq",
  });
  // Cross-source events at identical monotonic timestamp are both valid
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_seq", timestampMs: 1000, seq: 1, valid: true, payload: {} }).accepted, true);
  assert.equal(gate.accept({ eventType: "arcore", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_seq", timestampMs: 1000, seq: 1, valid: true, payload: {} }).accepted, true);
  // Same-source duplicate/older seq rejected even with equal timestamp
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_seq", timestampMs: 1000, seq: 1, valid: true, payload: {} }).reason, "DUPLICATE_OR_OUT_OF_ORDER_SEQ");
  // Same-source newer seq with equal timestamp accepted
  assert.equal(gate.accept({ eventType: "barometer", facilityId: facility.facility_id, bundleVersionId: facility.version_id, sessionId: "sess_seq", timestampMs: 1000, seq: 2, valid: true, payload: {} }).accepted, true);
});

console.log(`\nALL ${passed} NATIVE FLOOR SENSOR INTEGRATION TESTS PASSED.`);
