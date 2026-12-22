/**
 * Flat Firestore document codec for HospitalProject.
 *
 * - v1 (`carepath-fs-v1`): uncompressed JSON strings (legacy read-compatible).
 * - v2 (`carepath-fs-v2-gz`): native gzip + base64 JSON strings via CompressionStream
 *   (reduces multi-floor building + published bundles by ~10-15x under Firestore's 1 MiB limit).
 * - Keeps top-level metadata (`id`, `tenant_id`, `name`, `address`, timestamps, `history`)
 *   flat so Firestore Security Rules validate `tenant_id` and `id` directly.
 */

import type { HospitalProject } from "./types.ts";

export const FIRESTORE_SCHEMA_ENCODING = "carepath-fs-v1";
export const FIRESTORE_SCHEMA_ENCODING_GZ = "carepath-fs-v2-gz";
export const FIRESTORE_MAX_DOC_BYTES = 950_000;
const MAX_HISTORY_ENTRIES = 100;

export interface FirestoreProjectEnvelope {
  schema_encoding: typeof FIRESTORE_SCHEMA_ENCODING | typeof FIRESTORE_SCHEMA_ENCODING_GZ;
  id: string;
  tenant_id: string;
  name: string;
  address: string;
  created_at: string;
  updated_at: string;
  draft_json?: string;
  nav_graph_draft_json?: string;
  qr_anchors_draft_json?: string;
  published_json?: string;
  jobs_json?: string;
  payload_gz_b64?: string;
  history: Array<{ id: string; timestamp: string; actor: string; summary: string }>;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function gzipStringToBase64(input: string): Promise<string> {
  const cs = new CompressionStream("gzip");
  const writer = cs.writable.getWriter();
  const readPromise = new Response(cs.readable).arrayBuffer();
  await writer.write(new TextEncoder().encode(input));
  await writer.close();
  const buf = await readPromise;
  return bytesToBase64(new Uint8Array(buf));
}

async function ungzipBase64ToString(b64: string): Promise<string> {
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  const readPromise = new Response(ds.readable).arrayBuffer();
  await writer.write(base64ToBytes(b64) as BufferSource);
  await writer.close();
  const buf = await readPromise;
  return new TextDecoder().decode(buf);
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
    history: project.history.slice(0, MAX_HISTORY_ENTRIES).map((h) => ({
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

export async function serializeProjectForFirestoreAsync(
  project: HospitalProject
): Promise<{ ok: true; data: FirestoreProjectEnvelope } | { ok: false; error: string }> {
  const hasCompression =
    typeof CompressionStream === "function" && typeof DecompressionStream === "function";

  if (!hasCompression) {
    return serializeProjectForFirestore(project);
  }

  const payloadJson = JSON.stringify({
    draft: project.draft,
    nav_graph_draft: project.nav_graph_draft,
    qr_anchors_draft: project.qr_anchors_draft,
    published: project.published,
    jobs: project.jobs,
  });

  const payload_gz_b64 = await gzipStringToBase64(payloadJson);
  const envelope: FirestoreProjectEnvelope = {
    schema_encoding: FIRESTORE_SCHEMA_ENCODING_GZ,
    id: project.id,
    tenant_id: project.tenant_id,
    name: project.name,
    address: project.address,
    created_at: project.created_at,
    updated_at: project.updated_at,
    payload_gz_b64,
    history: project.history.slice(0, MAX_HISTORY_ENTRIES).map((h) => ({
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
      error: `Project exceeds Firestore 1 MiB document limit even after gzip compression (${Math.round(byteLength / 1024)} KB).`,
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

export async function deserializeProjectFromFirestoreAsync(
  raw: Record<string, unknown>
): Promise<HospitalProject> {
  if (
    raw.schema_encoding === FIRESTORE_SCHEMA_ENCODING_GZ &&
    typeof raw.payload_gz_b64 === "string"
  ) {
    const json = await ungzipBase64ToString(raw.payload_gz_b64);
    const decoded = JSON.parse(json) as {
      draft: HospitalProject["draft"];
      nav_graph_draft: HospitalProject["nav_graph_draft"];
      qr_anchors_draft: HospitalProject["qr_anchors_draft"];
      published: HospitalProject["published"];
      jobs: HospitalProject["jobs"];
    };
    return {
      id: String(raw.id ?? ""),
      tenant_id: String(raw.tenant_id ?? ""),
      name: String(raw.name ?? ""),
      address: String(raw.address ?? ""),
      created_at: String(raw.created_at ?? ""),
      updated_at: String(raw.updated_at ?? ""),
      draft: decoded.draft,
      nav_graph_draft: decoded.nav_graph_draft,
      qr_anchors_draft: decoded.qr_anchors_draft,
      published: Array.isArray(decoded.published) ? decoded.published : [],
      jobs: Array.isArray(decoded.jobs) ? decoded.jobs : [],
      history: Array.isArray(raw.history)
        ? (raw.history as HospitalProject["history"])
        : [],
    };
  }

  return deserializeProjectFromFirestore(raw);
}
