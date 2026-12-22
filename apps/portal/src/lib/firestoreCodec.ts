/**
 * Flat Firestore document codec for HospitalProject.
 *
 * Cloud Firestore prohibits nested arrays (e.g. Wall.centerline Point2D[][],
 * Space.polygon Polygon2D, Space.holes Ring2D[]). We keep top-level metadata
 * fields (`id`, `tenant_id`, `name`, `address`, timestamps, `history`) flat so
 * Firestore Security Rules continue to validate `tenant_id` and `id` directly,
 * while encoding canonical geometry/graph/bundle payloads as JSON strings.
 */

import type { HospitalProject } from "./types.ts";

export const FIRESTORE_SCHEMA_ENCODING = "carepath-fs-v1";
export const FIRESTORE_MAX_DOC_BYTES = 950_000;

export interface FirestoreProjectEnvelope {
  schema_encoding: typeof FIRESTORE_SCHEMA_ENCODING;
  id: string;
  tenant_id: string;
  name: string;
  address: string;
  created_at: string;
  updated_at: string;
  draft_json: string;
  nav_graph_draft_json: string;
  qr_anchors_draft_json: string;
  published_json: string;
  jobs_json: string;
  history: Array<{ id: string; timestamp: string; actor: string; summary: string }>;
}

export function serializeProjectForFirestore(
  project: HospitalProject
): { ok: true; data: FirestoreProjectEnvelope } | { ok: false; error: string } {
  const envelope: FirestoreProjectEnvelope = {
    schema_encoding: FIRESTORE_SCHEMA_ENCODING,
    id: project.id,
    tenant_id: project.tenant_id,
    name: project.name,
    address: project.address,
    created_at: project.created_at,
    updated_at: project.updated_at,
    draft_json: JSON.stringify(project.draft),
    nav_graph_draft_json: JSON.stringify(project.nav_graph_draft),
    qr_anchors_draft_json: JSON.stringify(project.qr_anchors_draft),
    published_json: JSON.stringify(project.published),
    jobs_json: JSON.stringify(project.jobs),
    history: project.history.map((h) => ({
      id: h.id,
      timestamp: h.timestamp,
      actor: h.actor,
      summary: h.summary,
    })),
  };

  const byteLength = new TextEncoder().encode(JSON.stringify(envelope)).length;
  if (byteLength > FIRESTORE_MAX_DOC_BYTES) {
    return {
      ok: false,
      error: `Project exceeds Firestore 1 MiB document limit (${Math.round(byteLength / 1024)} KB encoded).`,
    };
  }

  return { ok: true, data: envelope };
}

export function deserializeProjectFromFirestore(
  raw: Record<string, unknown>
): HospitalProject {
  if (
    raw.schema_encoding === FIRESTORE_SCHEMA_ENCODING ||
    typeof raw.draft_json === "string"
  ) {
    return {
      id: String(raw.id ?? ""),
      tenant_id: String(raw.tenant_id ?? ""),
      name: String(raw.name ?? ""),
      address: String(raw.address ?? ""),
      created_at: String(raw.created_at ?? ""),
      updated_at: String(raw.updated_at ?? ""),
      draft: JSON.parse(String(raw.draft_json)) as HospitalProject["draft"],
      nav_graph_draft: JSON.parse(
        String(raw.nav_graph_draft_json)
      ) as HospitalProject["nav_graph_draft"],
      qr_anchors_draft: JSON.parse(
        String(raw.qr_anchors_draft_json)
      ) as HospitalProject["qr_anchors_draft"],
      published: JSON.parse(
        typeof raw.published_json === "string" ? raw.published_json : "[]"
      ) as HospitalProject["published"],
      jobs:
        typeof raw.jobs_json === "string"
          ? (JSON.parse(raw.jobs_json) as HospitalProject["jobs"])
          : Array.isArray(raw.jobs)
            ? (raw.jobs as HospitalProject["jobs"])
            : [],
      history: Array.isArray(raw.history)
        ? (raw.history as HospitalProject["history"])
        : [],
    };
  }

  return raw as unknown as HospitalProject;
}
