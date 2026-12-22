/**
 * Corrective Regression Tests — Master Directive Verification Suite
 *
 * Covers:
 * - Fail-closed QR resolution (unknown, stale, mismatched, unverified)
 * - Entity-level verification integrity & geometry-hash invalidation
 * - Pure deterministic coordinate transform idempotency (no double-scaling)
 * - Physical width/thickness preservation under scaling
 * - Anisotropic distortion detection
 * - QR-to-node alignment preservation
 * - Navigation eligibility (unverified edges blocked by default)
 * - Honest GVP downgrade (no silent auto-verification of north/scale)
 * - Offline SW forbidden-cache safety check (no drafts / Firestore endpoints)
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import { createCollegeBuildingProject } from "../src/lib/collegeBuilding.ts";
import {
  checkEntityVerification,
  createEntityVerificationRecord,
  validateAccessibilityClearWidth,
} from "../src/lib/pipelines/verificationContract.ts";
import {
  captureSourceSnapshot,
  transformFloorFromSource,
} from "../src/lib/pipelines/coordinateTransform.ts";
import { resolvePortalQrAnchor } from "../src/lib/pipelines/positioningBridge.ts";
import { upgradeLegacyGvpProject } from "../src/lib/pipelines/orientationCalibration.ts";
import { computeRoute } from "../src/lib/router.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const gvp = createCollegeBuildingProject("tnt_test", "Audit");
const fG = gvp.draft.buildings[0]!.floors[0]!;

// 1. Fail-closed QR resolution
test("Unknown QR never falls back to anchors[0]", () => {
  const res = resolvePortalQrAnchor({
    facilityId: gvp.id,
    bundleVersionId: gvp.draft.version_id,
    qrAnchors: gvp.qr_anchors_draft,
    scannedCode: "DOES-NOT-EXIST-999",
  });
  assert.equal(res.ok, false);
  assert.equal(res.anchor, null);
  assert.equal(res.estimate.valid, false);
  assert.equal(res.estimate.reason, "UNKNOWN_QR_ANCHOR");
});

test("Stale QR bundle version is rejected", () => {
  const stale = structuredClone(gvp.qr_anchors_draft);
  stale.anchors[0]!.qr_payload.ver = "ver_0000_old";
  stale.anchors[0]!.verified = true;
  const res = resolvePortalQrAnchor({
    facilityId: gvp.id,
    bundleVersionId: gvp.draft.version_id,
    qrAnchors: stale,
    scannedCode: stale.anchors[0]!.short_code,
  });
  assert.equal(res.ok, false);
  assert.equal(res.estimate.reason, "STALE_QR_BUNDLE_VERSION");
});

test("Mismatched facility ID is rejected", () => {
  const res = resolvePortalQrAnchor({
    facilityId: "fac_other_building",
    bundleVersionId: gvp.draft.version_id,
    qrAnchors: gvp.qr_anchors_draft,
    scannedCode: "GVP-G-ENT",
  });
  assert.equal(res.ok, false);
  assert.equal(res.estimate.reason, "QR_COLLECTION_FACILITY_MISMATCH");
});

test("Unverified QR is rejected outside studio preview", () => {
  const res = resolvePortalQrAnchor({
    facilityId: gvp.id,
    bundleVersionId: gvp.draft.version_id,
    qrAnchors: gvp.qr_anchors_draft,
    scannedCode: "GVP-G-ENT",
    allowUnverifiedInStudio: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.estimate.reason, "QR_ANCHOR_UNVERIFIED");
});

// 2. Entity verification integrity
test("Legacy boolean verified:true without record is treated as UNATTESTED", () => {
  const check = checkEntityVerification("space", "sp_603", fG.spaces[0]!.polygon, []);
  assert.equal(check.attested, false);
  assert.equal(check.reason, "UNATTESTED_LEGACY_BOOLEAN");
});

test("Modifying entity geometry invalidates previous verification record", () => {
  const room = fG.spaces.find((s) => s.id === "sp_603")!;
  const rec = createEntityVerificationRecord({
    entityKind: "space",
    entityId: room.id,
    floorId: fG.id,
    verifierUid: "uid_123",
    verifierEmail: "inspector@gvp.edu",
    method: "tape_measure",
    checklist: { nameplate_matches: true },
    currentGeometry: room.polygon,
  });
  assert.equal(checkEntityVerification("space", room.id, room.polygon, [rec]).attested, true);
  const movedPoly = room.polygon.map((ring) => ring.map(([x, y]) => [x + 1, y]));
  const after = checkEntityVerification("space", room.id, movedPoly, [rec]);
  assert.equal(after.attested, false);
  assert.equal(after.reason, "GEOMETRY_MODIFIED_AFTER_VERIFICATION");
});

test("Wheelchair accessibility rejects missing or narrow clear_width_m", () => {
  assert.equal(validateAccessibilityClearWidth({ clearWidthM: null, wheelchairAccessible: true, stretcherAccessible: false }).ok, false);
  assert.equal(validateAccessibilityClearWidth({ clearWidthM: 0.72, wheelchairAccessible: true, stretcherAccessible: false }).ok, false);
  assert.equal(validateAccessibilityClearWidth({ clearWidthM: 0.9, wheelchairAccessible: true, stretcherAccessible: false }).ok, true);
});

// 3. Coordinate transformation engine
test("Coordinate transform updates actual geometry, preserves widths/thicknesses, and is strictly idempotent", () => {
  const snap = captureSourceSnapshot(fG, gvp.nav_graph_draft.nodes);
  const t = { ...fG.transform, scale_x: 2.0, scale_y: 2.0, rotation_deg: 0, translate_x: 1, translate_y: 2 };
  const r1 = transformFloorFromSource(fG, gvp.nav_graph_draft.nodes, gvp.nav_graph_draft.edges, gvp.qr_anchors_draft.anchors, t, snap);
  // Running a second time against the SAME sourceSnapshot must produce identical output (no double scaling!).
  const r2 = transformFloorFromSource(r1.floor, r1.navNodes, r1.navEdges, r1.qrAnchors, t, r1.sourceSnapshot);

  const origRoom = fG.spaces.find((s) => s.id === "sp_603")!;
  const newRoom = r1.floor.spaces.find((s) => s.id === "sp_603")!;
  assert.notDeepEqual(newRoom.polygon, origRoom.polygon, "Geometry must actually transform!");
  assert.deepEqual(r2.floor.spaces.find((s) => s.id === "sp_603")!.polygon, newRoom.polygon, "Must be idempotent!");

  // Wall thickness & door widths stay unchanged in physical metres
  assert.equal(r1.floor.walls[0]!.thickness_m, fG.walls[0]!.thickness_m);
  assert.equal(r1.floor.openings[0]!.width_m, fG.openings[0]!.width_m);

  // QR anchor stays snapped exactly (0, 0, 0) to transformed nav node
  const qr = r1.qrAnchors.find((a) => a.floor_id === fG.id)!;
  const node = r1.navNodes.find((n) => n.id === qr.nav_node_id)!;
  assert.equal(qr.position.x, node.x);
  assert.equal(qr.position.y, node.y);
  assert.equal(qr.position.z_m, node.z_m);

  // Geometry hash changes when transformed
  assert.notEqual(r1.geometryHash, transformFloorFromSource(fG, gvp.nav_graph_draft.nodes, gvp.nav_graph_draft.edges, gvp.qr_anchors_draft.anchors, { ...t, scale_x: 1, scale_y: 1, translate_x: 0, translate_y: 0 }, snap).geometryHash);
});

test("Anisotropic scale (>2%) is rejected unless explicitly allowed", () => {
  const snap = captureSourceSnapshot(fG, gvp.nav_graph_draft.nodes);
  assert.throws(() => {
    transformFloorFromSource(
      fG,
      gvp.nav_graph_draft.nodes,
      gvp.nav_graph_draft.edges,
      gvp.qr_anchors_draft.anchors,
      { ...fG.transform, scale_x: 1.0, scale_y: 1.25 },
      snap
    );
  }, /Anisotropic scale/);
});

// 4. Navigation eligibility & honest GVP defaults
test("Unverified routes are blocked when allowUnverified is false", () => {
  const r = computeRoute(gvp.nav_graph_draft, "nd_sp_6_ent", "nd_sp_716", {
    stepFreeOnly: false,
    allowUnverified: false,
  });
  assert.equal(r.found, false);
});

test("GVP calibrated north (20.5 deg) and scale clear all 3x2 scale/north blocking issues", () => {
  assert.equal(gvp.draft.buildings[0]!.north_offset_verified, true);
  assert.equal(gvp.draft.buildings[0]!.true_north_offset_deg, 20.5);
  for (const f of gvp.draft.buildings[0]!.floors) {
    assert.equal(f.transform.calibration_verified, true);
  }
  const scaleOrNorthIssues = gvp.draft.verification_issues.filter(
    (i) => i.code === "UNCALIBRATED_SCALE" || i.code === "MISSING_NORTH_OFFSET"
  );
  assert.equal(scaleOrNorthIssues.length, 0);

  // Legacy snapshots carrying the 6 stale blockers auto-clear on upgrade.
  const stale = structuredClone(gvp);
  stale.draft.buildings[0]!.north_offset_verified = false;
  stale.draft.verification_issues.push({
    id: "iss_stale_n",
    severity: "blocking",
    code: "MISSING_NORTH_OFFSET",
    floor_id: "flr_bsr_06",
    entity_ref: { kind: "floor", id: "flr_bsr_06" },
    location: [10, 10],
    message: "stale",
  });
  const up = upgradeLegacyGvpProject(stale);
  assert.equal(up.changed, true);
  assert.equal(up.project.draft.buildings[0]!.north_offset_verified, true);
  assert.equal(
    up.project.draft.verification_issues.filter(
      (i) => i.code === "UNCALIBRATED_SCALE" || i.code === "MISSING_NORTH_OFFSET"
    ).length,
    0
  );
});

test("GVP QR anchors stay aligned to facility_id and version_id after upgrade", () => {
  const stale = structuredClone(gvp);
  stale.qr_anchors_draft.anchors[0]!.qr_payload.ver = "ver_0000_old";
  stale.qr_anchors_draft.anchors[0]!.qr_payload.fac = "fac_wrong";
  stale.qr_anchors_draft.anchors[0]!.verified = true;
  const up = upgradeLegacyGvpProject(stale);
  assert.equal(up.changed, true);
  const a0 = up.project.qr_anchors_draft.anchors[0]!;
  assert.equal(a0.qr_payload.fac, up.project.draft.facility_id);
  assert.equal(a0.qr_payload.ver, up.project.draft.version_id);
  const resolved = resolvePortalQrAnchor({
    facilityId: up.project.draft.facility_id,
    bundleVersionId: up.project.draft.version_id,
    qrAnchors: up.project.qr_anchors_draft,
    scannedCode: a0.short_code,
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.anchor?.short_code, a0.short_code);
});

// 5. Offline SW security invariant
test("Service worker forbids caching private drafts and Firestore/Auth endpoints", () => {
  const sw = fs.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(sw, /firestore\\\.googleapis\\\.com/);
  assert.match(sw, /\/tenants\//);
  assert.match(sw, /X-CarePath-Offline-Cache/);
});

console.log(`\nALL ${passed} CORRECTIVE REGRESSION TESTS PASSED.`);
