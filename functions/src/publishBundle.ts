/**
 * Server-Authoritative Facility Publishing Endpoint (Firebase Cloud Functions v2 + Admin SDK)
 *
 * Security guarantees (mirrors `firestore.rules`):
 * - Authenticated Firebase ID token required.
 * - Strict ID validation (blocks path traversal / malicious version IDs).
 * - Server-side tenant & role authorization (`admin` / `editor` or personal owner).
 * - Atomic `db.runTransaction()` covering read, immutability check, publish & audit log.
 * - Never trusts client-supplied `verified: true` flags without server-only `verification_records`.
 * - Never exposes Admin SDK credentials to browsers.
 */

import crypto from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { validateDraftForServerPublish, validatePublishRequestIds } from "./validation.ts";

initializeApp();
const db = getFirestore();

function sha256Hex(json: string): { sha256: string; size_bytes: number } {
  const buf = Buffer.from(json, "utf8");
  return {
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    size_bytes: buf.byteLength,
  };
}

export const publishFacilityBundle = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Authentication required to publish a facility bundle.");
  }

  const uid = request.auth.uid;
  const ids = validatePublishRequestIds((request.data ?? {}) as Record<string, unknown>);
  if (!ids.ok) {
    throw new HttpsError("invalid-argument", `Invalid publish request: ${ids.reason}`);
  }
  const { tenantId, projectId, versionId } = ids;

  // Server-side tenant & role authorization
  const isPersonalOwner = tenantId === `tnt_${uid.slice(0, 12)}`;
  const claimTenant = request.auth.token.tenant_id;
  const claimRole = request.auth.token.role;
  let authorized =
    isPersonalOwner || (claimTenant === tenantId && (claimRole === "admin" || claimRole === "editor"));

  if (!authorized) {
    const memberSnap = await db.doc(`tenants/${tenantId}/members/${uid}`).get();
    const role = memberSnap.exists ? (memberSnap.data()?.role as string | undefined) : undefined;
    authorized = role === "admin" || role === "editor";
  }
  if (!authorized) {
    throw new HttpsError("permission-denied", "Caller lacks publish permission for this tenant.");
  }

  const projRef = db.doc(`tenants/${tenantId}/projects/${projectId}`);
  const pubRef = db.doc(`tenants/${tenantId}/projects/${projectId}/published/${versionId}`);
  const auditRef = db.collection("migration_audit_logs").doc();

  // Atomic transaction closes TOCTOU race against concurrent overwrites of immutable versions
  return db.runTransaction(async (tx) => {
    const [projSnap, existingPub] = await Promise.all([tx.get(projRef), tx.get(pubRef)]);
    if (!projSnap.exists) {
      throw new HttpsError("not-found", "Project not found in tenant workspace.");
    }

    const project = projSnap.data() as Record<string, unknown>;
    const check = validateDraftForServerPublish({
      tenantId,
      project,
      versionExists: existingPub.exists,
    });
    if (!check.ok) {
      const code =
        check.code === "already-exists"
          ? "already-exists"
          : check.code === "permission-denied"
            ? "permission-denied"
            : "failed-precondition";
      throw new HttpsError(code, `Publish rejected: ${check.reason}`);
    }

    const facilityId = check.facilityId;
    const draft = project.draft as Record<string, unknown>;
    const navGraph = project.nav_graph_draft as Record<string, unknown>;
    const qrAnchors = project.qr_anchors_draft as Record<string, unknown>;
    const now = new Date().toISOString();

    const publishedFacility = { ...draft, version_id: versionId, status: "published", updated_at: now };
    const publishedNav = { ...navGraph, version_id: versionId };
    const publishedQr = { ...qrAnchors, version_id: versionId };
    const searchIndex = {
      schema_version: "1.0.0",
      facility_id: facilityId,
      version_id: versionId,
      entries: [],
    };

    const manifest = {
      schema_version: "1.0.0",
      tenant_id: tenantId,
      facility_id: facilityId,
      version_id: versionId,
      published_at: now,
      min_client_version: "1.0.0",
      files: {
        facility: { path: "facility.json", ...sha256Hex(JSON.stringify(publishedFacility)) },
        nav_graph: { path: "nav_graph.json", ...sha256Hex(JSON.stringify(publishedNav)) },
        qr_anchors: { path: "qr_anchors.json", ...sha256Hex(JSON.stringify(publishedQr)) },
        search_index: { path: "search_index.json", ...sha256Hex(JSON.stringify(searchIndex)) },
      },
    };

    const snapshot = {
      version_id: versionId,
      published_at: now,
      published_by: uid,
      manifest,
      facility: publishedFacility,
      nav_graph: publishedNav,
      qr_anchors: publishedQr,
      search_index: searchIndex,
    };

    const publicRef = db.doc(`public_bundles/${facilityId}/versions/${versionId}`);
    tx.create(pubRef, snapshot);
    tx.set(publicRef, snapshot);
    tx.create(auditRef, {
      action: "publish_facility_bundle",
      tenant_id: tenantId,
      facility_id: facilityId,
      project_id: projectId,
      version_id: versionId,
      actor_uid: uid,
      timestamp: now,
      facility_sha256: manifest.files.facility.sha256,
    });

    return {
      ok: true,
      facilityId,
      versionId,
      publishedAt: now,
      facilitySha256: manifest.files.facility.sha256,
    };
  });
});
