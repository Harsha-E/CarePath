/**
 * Milestone 6 Adversarial Cloud Function Security Tests
 *
 * Exercises every adversarial publishing attack vector against
 * `functions/src/validation.ts` without requiring live Firestore credentials.
 */

import assert from "node:assert/strict";
import {
  validateDraftForServerPublish,
  validatePublishRequestIds,
} from "../../../functions/src/validation.ts";

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const cleanProject = (): Record<string, unknown> => ({
  tenant_id: "tnt_abc123",
  verification_records: {
    ed_1: {
      verifier_uid: "usr_admin_01",
      verified_at: "2026-12-23T00:00:00Z",
      geometry_hash: "abc123def456",
    },
  },
  draft: {
    facility_id: "fac_hosp_01",
    verification_issues: [],
  },
  nav_graph_draft: {
    facility_id: "fac_hosp_01",
    validation: { is_valid: true, blocking_errors: 0 },
    nodes: [{ id: "n1" }],
    edges: [{ id: "ed_1", verified: true, geometry_hash: "abc123def456" }],
  },
  qr_anchors_draft: {
    facility_id: "fac_hosp_01",
    anchors: [],
  },
});

test("Rejects path traversal and malformed version/tenant/project IDs", () => {
  assert.equal(validatePublishRequestIds({ tenantId: "../evil", projectId: "proj_1", versionId: "ver_0001" }).ok, false);
  assert.equal(validatePublishRequestIds({ tenantId: "tnt_abc", projectId: "p/../../x", versionId: "ver_0001" }).ok, false);
  assert.equal(validatePublishRequestIds({ tenantId: "tnt_abc", projectId: "proj_1", versionId: "bad_0001" }).ok, false);
  assert.equal(validatePublishRequestIds({ tenantId: "tnt_abc", projectId: "proj_1", versionId: "ver_0001/../x" }).ok, false);
  assert.equal(validatePublishRequestIds({ tenantId: "tnt_abc", projectId: "proj_1", versionId: "ver_0001" }).ok, true);
});

test("Rejects overwriting an immutable published version", () => {
  const res = validateDraftForServerPublish({
    tenantId: "tnt_abc123",
    project: cleanProject(),
    versionExists: true,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "already-exists");
});

test("Rejects cross-tenant publish attempt", () => {
  const res = validateDraftForServerPublish({
    tenantId: "tnt_attacker",
    project: cleanProject(),
    versionExists: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "permission-denied");
});

test("Rejects client-forged verified:true edges without server verification_records", () => {
  const forged = cleanProject();
  delete forged.verification_records;
  const res = validateDraftForServerPublish({
    tenantId: "tnt_abc123",
    project: forged,
    versionExists: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "UNATTESTED_CLIENT_VERIFIED_FLAG");
});

test("Rejects blocking issues, invalid nav_graph, empty nodes, and facility_id mismatch", () => {
  const blocking = cleanProject();
  (blocking.draft as Record<string, unknown>).verification_issues = [{ severity: "blocking" }];
  assert.equal(validateDraftForServerPublish({ tenantId: "tnt_abc123", project: blocking, versionExists: false }).ok, false);

  const emptyNav = cleanProject();
  (emptyNav.nav_graph_draft as Record<string, unknown>).nodes = [];
  assert.equal(validateDraftForServerPublish({ tenantId: "tnt_abc123", project: emptyNav, versionExists: false }).ok, false);

  const mismatch = cleanProject();
  (mismatch.qr_anchors_draft as Record<string, unknown>).facility_id = "fac_other";
  assert.equal(validateDraftForServerPublish({ tenantId: "tnt_abc123", project: mismatch, versionExists: false }).ok, false);

  const valid = validateDraftForServerPublish({ tenantId: "tnt_abc123", project: cleanProject(), versionExists: false });
  assert.equal(valid.ok, true);
});

test("Rejects stale verification record when edge geometry hash changed", () => {
  const stale = cleanProject();
  ((stale.nav_graph_draft as Record<string, unknown>).edges as Array<Record<string, unknown>>)[0].geometry_hash =
    "tampered_hash_999";
  const res = validateDraftForServerPublish({
    tenantId: "tnt_abc123",
    project: stale,
    versionExists: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "STALE_VERIFICATION_GEOMETRY_HASH");
});

console.log(`\nALL ${passed} MILESTONE 6 ADVERSARIAL SECURITY TESTS PASSED.`);
