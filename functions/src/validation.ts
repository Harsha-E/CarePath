/**
 * Pure server-side adversarial validation helpers for CarePath publishing.
 * Separated so automated security tests can exercise every attack vector
 * without requiring live Firestore credentials.
 */

export const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,64}$/;
export const SAFE_VERSION_ID_RE = /^ver_[a-zA-Z0-9_-]{1,32}$/;

export function validatePublishRequestIds(input: {
  tenantId?: unknown;
  projectId?: unknown;
  versionId?: unknown;
}): { ok: true; tenantId: string; projectId: string; versionId: string } | { ok: false; reason: string } {
  const { tenantId, projectId, versionId } = input;
  if (typeof tenantId !== "string" || !SAFE_ID_RE.test(tenantId)) {
    return { ok: false, reason: "INVALID_TENANT_ID" };
  }
  if (typeof projectId !== "string" || !SAFE_ID_RE.test(projectId)) {
    return { ok: false, reason: "INVALID_PROJECT_ID" };
  }
  if (typeof versionId !== "string" || !SAFE_VERSION_ID_RE.test(versionId)) {
    return { ok: false, reason: "INVALID_VERSION_ID" };
  }
  return { ok: true, tenantId, projectId, versionId };
}

export function validateDraftForServerPublish(params: {
  tenantId: string;
  project: Record<string, unknown>;
  versionExists: boolean;
}): { ok: true; facilityId: string } | { ok: false; code: string; reason: string } {
  const { tenantId, project, versionExists } = params;

  if (versionExists) {
    return { ok: false, code: "already-exists", reason: "VERSION_IMMUTABLE_ALREADY_EXISTS" };
  }
  if (project.tenant_id !== tenantId) {
    return { ok: false, code: "permission-denied", reason: "CROSS_TENANT_MISMATCH" };
  }

  const draft = project.draft as Record<string, unknown> | undefined;
  const navGraph = project.nav_graph_draft as Record<string, unknown> | undefined;
  const qrAnchors = project.qr_anchors_draft as Record<string, unknown> | undefined;
  if (!draft || !navGraph || !qrAnchors) {
    return { ok: false, code: "failed-precondition", reason: "MISSING_REQUIRED_BUNDLE_SECTION" };
  }

  const issues = Array.isArray(draft.verification_issues)
    ? (draft.verification_issues as Array<{ severity?: string }>)
    : [];
  if (issues.some((i) => i.severity === "blocking")) {
    return { ok: false, code: "failed-precondition", reason: "BLOCKING_VERIFICATION_ISSUES_REMAIN" };
  }

  const validation = navGraph.validation as { is_valid?: boolean; blocking_errors?: number } | undefined;
  if (!validation?.is_valid || (validation.blocking_errors ?? 1) > 0) {
    return { ok: false, code: "failed-precondition", reason: "INVALID_NAVIGATION_GRAPH" };
  }

  const nodes = Array.isArray(navGraph.nodes) ? navGraph.nodes : [];
  if (nodes.length === 0) {
    return { ok: false, code: "failed-precondition", reason: "EMPTY_NAVIGATION_GRAPH" };
  }

  const facilityId = String(draft.facility_id ?? "");
  if (!SAFE_ID_RE.test(facilityId)) {
    return { ok: false, code: "failed-precondition", reason: "INVALID_FACILITY_ID" };
  }
  if (navGraph.facility_id !== facilityId || qrAnchors.facility_id !== facilityId) {
    return { ok: false, code: "failed-precondition", reason: "CROSS_FILE_FACILITY_ID_MISMATCH" };
  }

  // Require an exact per-entity server-only verification record bound to geometry_hash
  // for every edge claiming `verified: true`.
  const edges = Array.isArray(navGraph.edges)
    ? (navGraph.edges as Array<{ id?: string; verified?: boolean; geometry_hash?: string }>)
    : [];
  const serverRecords = (project.verification_records ?? {}) as Record<
    string,
    { verifier_uid?: string; verified_at?: string; geometry_hash?: string } | undefined
  >;
  for (const edge of edges) {
    if (edge.verified !== true) continue;
    const rec = edge.id ? serverRecords[edge.id] : undefined;
    if (!rec || !rec.verifier_uid || !rec.verified_at || !rec.geometry_hash) {
      return { ok: false, code: "failed-precondition", reason: "UNATTESTED_CLIENT_VERIFIED_FLAG" };
    }
    if (edge.geometry_hash && rec.geometry_hash !== edge.geometry_hash) {
      return { ok: false, code: "failed-precondition", reason: "STALE_VERIFICATION_GEOMETRY_HASH" };
    }
  }

  return { ok: true, facilityId };
}
