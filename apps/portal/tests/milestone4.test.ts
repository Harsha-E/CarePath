/**
 * Milestone 4 Tests — Covariance Numerical Validity, Autonomous Session Gating & Live Flow
 */

import assert from "node:assert/strict";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import { PositioningSession } from "../src/lib/positioning/index.ts";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function assertSymmetricAndPsd(c: readonly number[], label: string): void {
  const [p00, p01, p02, p10, p11, p12, p20, p21, p22] = c;
  // Symmetry
  assert.ok(Math.abs(p01 - p10) < 1e-9, `${label}: p01 != p10`);
  assert.ok(Math.abs(p02 - p20) < 1e-9, `${label}: p02 != p20`);
  assert.ok(Math.abs(p12 - p21) < 1e-9, `${label}: p12 != p21`);
  // Sylvester's criterion for PSD (leading principal minors >= 0)
  const m1 = p00;
  const m2 = p00 * p11 - p01 * p10;
  const det =
    p00 * (p11 * p22 - p12 * p21) -
    p01 * (p10 * p22 - p12 * p20) +
    p02 * (p10 * p21 - p11 * p20);
  assert.ok(m1 >= -1e-9, `${label}: minor 1 negative (${m1})`);
  assert.ok(m2 >= -1e-9, `${label}: minor 2 negative (${m2})`);
  assert.ok(det >= -1e-9, `${label}: det negative (${det})`);
}

const gvp = createCollegeBuildingProject("tnt_m4", "Tester");
const facility = gvp.draft;
const qrAnchors = gvp.qr_anchors_draft;

test("3x3 covariance stays symmetric and PSD across heading changes and multi-step PDR", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  assert.equal(s.applyQrScan("GVP-G-ENT", 1000).ok, true);
  assertSymmetricAndPsd(s.getEstimate().covariance3x3, "after QR");

  // Feed live heading with realistic indoor magnetic uncertainty
  s.updateHeading(90, 22, "relative", 1100);
  assert.equal(s.getEstimate().headingDeg, 90);
  assert.equal(s.getEstimate().headingReference, "relative");
  assertSymmetricAndPsd(s.getEstimate().covariance3x3, "after heading update");

  // Heading uncertainty must leak into cross-covariance when walking East (90° -> f12 = -s*sin(90) != 0)
  for (let i = 0; i < 6; i++) {
    const base = 2000 + i * 600;
    s.processAccelSample(0, 0, 8.0, base);
    s.processAccelSample(0, 0, 12.7, base + 120);
    s.processAccelSample(0, 0, 9.8, base + 300);
    assertSymmetricAndPsd(s.getEstimate().covariance3x3, `step ${i + 1}`);
  }
  const c = s.getEstimate().covariance3x3;
  assert.ok(c[0] > 1.0 && c[4] > 1.0, "Position variance must exceed QR initial variance");
  assert.ok(Math.abs(c[5]) > 0, "Heading uncertainty must couple into y-heading cross-covariance when walking East");
  s.dispose();
});

test("Paused and disposed PositioningSession ignore incoming sensor & heading updates", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  s.applyQrScan("GVP-G-ENT", 1000);
  s.updateHeading(90, 15, "facility", 1100);
  s.pause();

  s.updateHeading(270, 5, "facility", 1200);
  assert.equal(s.getEstimate().headingDeg, 90, "Paused session must ignore heading updates");

  s.processAccelSample(0, 0, 8.0, 2000);
  assert.equal(s.processAccelSample(0, 0, 13.0, 2120), false, "Paused session must ignore accel steps");

  s.dispose();
  s.updateHeading(180, 5, "facility", 3000);
  assert.equal(s.getEstimate().lifecycleState, "disposed");
});

test("Rejected QR scan never modifies an active trusted position or artificially lowers uncertainty", () => {
  const s = new PositioningSession({ facility, qrAnchors, allowUnverifiedQrInStudio: true });
  s.start();
  assert.equal(s.applyQrScan("GVP-G-ENT", 1000).ok, true);
  const trusted = s.getEstimate();

  const bad = s.applyQrScan("UNKNOWN-QR-999", 2000);
  assert.equal(bad.ok, false);
  const after = s.getEstimate();
  assert.equal(after.floorId, trusted.floorId);
  assert.equal(after.positionUncertaintyM, trusted.positionUncertaintyM);
  assert.equal(after.lastTrustedAnchorId, trusted.lastTrustedAnchorId);
  s.dispose();
});

console.log(`\nALL ${passed} MILESTONE 4 TESTS PASSED.`);
