/**
 * Bundle loader with SHA-256 and byte-size verification before JSON acceptance.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  BundleFileEntry,
  BundleManifest,
  FacilityModel,
  NavigationGraph,
  QrAnchorCollection,
  SearchIndex,
} from "../../contracts/ts/index.ts";
import { CarePathError } from "./errors.ts";
import {
  assertClientVersionCompatible,
  assertSchemaVersionCompatible,
  getCarePathClientVersion,
} from "./version.ts";

export type BundleFileKey = keyof BundleManifest["files"];
const REQUIRED_BUNDLE_KEYS: readonly BundleFileKey[] = [
  "facility",
  "nav_graph",
  "qr_anchors",
  "search_index",
];

export interface LoadedBundle {
  manifest: BundleManifest;
  facility: FacilityModel;
  navGraph: NavigationGraph;
  qrAnchors: QrAnchorCollection;
  searchIndex: SearchIndex;
  clientVersion: string;
  verifiedAtMs: number;
}

export interface BundleTransport {
  readBytes(relativeOrFullPath: string): Promise<Uint8Array>;
}

export interface LoadBundleOptions {
  /** Override derived CarePath package version (primarily for version-gate tests). */
  clientVersion?: string;
  /** Custom transport; defaults to local filesystem relative to manifest directory. */
  transport?: BundleTransport;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/**
 * Guard against path traversal or absolute paths in manifest file entries.
 */
export function assertSafeBundleRelativePath(filePath: string): string {
  if (typeof filePath !== "string" || filePath.trim().length === 0) {
    throw new CarePathError("PATH_TRAVERSAL_BLOCKED", "Bundle file path is empty");
  }
  if (path.isAbsolute(filePath) || filePath.includes("\0")) {
    throw new CarePathError(
      "PATH_TRAVERSAL_BLOCKED",
      `Absolute or invalid bundle file path blocked: '${filePath}'`
    );
  }
  const normalized = filePath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === ".." || seg.length === 0 || seg.includes(":"))) {
    throw new CarePathError(
      "PATH_TRAVERSAL_BLOCKED",
      `Unsafe bundle file path blocked: '${filePath}'`
    );
  }
  return normalized;
}

export class FileBundleTransport implements BundleTransport {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  async readBytes(relativePath: string): Promise<Uint8Array> {
    const safeRel = assertSafeBundleRelativePath(relativePath);
    const resolved = path.resolve(this.baseDir, safeRel);
    const relFromBase = path.relative(this.baseDir, resolved);
    if (relFromBase.startsWith("..") || path.isAbsolute(relFromBase)) {
      throw new CarePathError(
        "PATH_TRAVERSAL_BLOCKED",
        `Resolved path escapes bundle directory: '${relativePath}'`
      );
    }
    try {
      return await fs.readFile(resolved);
    } catch (err) {
      throw new CarePathError(
        "BUNDLE_FETCH_FAILED",
        `Failed to read bundle file '${safeRel}'`,
        { path: safeRel, cause: String(err) }
      );
    }
  }
}

function parseJsonObject<T>(bytes: Uint8Array, label: string): T {
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (err) {
    throw new CarePathError("INVALID_JSON", `Invalid UTF-8 in '${label}'`, {
      label,
      cause: String(err),
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch (err) {
    throw new CarePathError("INVALID_JSON", `Malformed JSON in '${label}'`, {
      label,
      cause: String(err),
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CarePathError("INVALID_JSON", `Expected JSON object in '${label}'`, { label });
  }
  return parsed as T;
}

function assertValidManifestShape(manifest: BundleManifest): void {
  const m = manifest as unknown as Record<string, unknown>;
  for (const field of [
    "schema_version",
    "tenant_id",
    "facility_id",
    "version_id",
    "published_at",
    "min_client_version",
    "files",
  ]) {
    if (m[field] === undefined || m[field] === null || m[field] === "") {
      throw new CarePathError(
        "INVALID_MANIFEST",
        `Manifest missing required field '${field}'`,
        { field }
      );
    }
  }
  if (typeof m.files !== "object" || Array.isArray(m.files)) {
    throw new CarePathError("INVALID_MANIFEST", "Manifest 'files' must be an object");
  }
  const files = m.files as Record<string, unknown>;
  for (const key of REQUIRED_BUNDLE_KEYS) {
    const entry = files[key] as Partial<BundleFileEntry> | undefined;
    if (!entry || typeof entry !== "object") {
      throw new CarePathError("INVALID_MANIFEST", `Manifest missing required file entry '${key}'`);
    }
    assertSafeBundleRelativePath(entry.path ?? "");
    if (typeof entry.sha256 !== "string" || !SHA256_HEX_RE.test(entry.sha256)) {
      throw new CarePathError(
        "INVALID_MANIFEST",
        `Manifest entry '${key}' has invalid sha256 digest`,
        { key, sha256: entry.sha256 }
      );
    }
    if (
      typeof entry.size_bytes !== "number" ||
      !Number.isInteger(entry.size_bytes) ||
      entry.size_bytes < 1
    ) {
      throw new CarePathError(
        "INVALID_MANIFEST",
        `Manifest entry '${key}' has invalid size_bytes`,
        { key, size_bytes: entry.size_bytes }
      );
    }
  }
}

function verifyIntegrity(key: BundleFileKey, entry: BundleFileEntry, bytes: Uint8Array): void {
  if (bytes.byteLength !== entry.size_bytes) {
    throw new CarePathError(
      "SIZE_MISMATCH",
      `Byte size mismatch for '${key}': expected ${entry.size_bytes}, got ${bytes.byteLength}`,
      { key, expected: entry.size_bytes, actual: bytes.byteLength }
    );
  }
  const actualHash = sha256Hex(bytes);
  if (actualHash !== entry.sha256) {
    throw new CarePathError(
      "HASH_MISMATCH",
      `SHA-256 mismatch for '${key}': expected ${entry.sha256}, got ${actualHash}`,
      { key, expected: entry.sha256, actual: actualHash }
    );
  }
}

function assertCrossFileIdentity(
  manifest: BundleManifest,
  key: BundleFileKey,
  doc: { schema_version?: unknown; facility_id?: unknown; version_id?: unknown }
): void {
  if (doc.schema_version !== manifest.schema_version) {
    throw new CarePathError(
      "SCHEMA_VERSION_UNSUPPORTED",
      `File '${key}' schema_version '${String(doc.schema_version)}' does not match manifest '${manifest.schema_version}'`,
      { key, expected: manifest.schema_version, actual: doc.schema_version }
    );
  }
  if (doc.facility_id !== manifest.facility_id || doc.version_id !== manifest.version_id) {
    throw new CarePathError(
      "BUNDLE_IDENTITY_MISMATCH",
      `File '${key}' facility/version (${String(doc.facility_id)}/${String(doc.version_id)}) does not match manifest (${manifest.facility_id}/${manifest.version_id})`,
      { key, expectedFacility: manifest.facility_id, expectedVersion: manifest.version_id }
    );
  }
}

/**
 * Load, version-check, and SHA-256-verify a published facility bundle before acceptance.
 */
export async function loadVerifiedBundle(
  manifestPath: string,
  options: LoadBundleOptions = {}
): Promise<LoadedBundle> {
  const resolvedManifest = path.resolve(manifestPath);
  const baseDir = path.dirname(resolvedManifest);
  const manifestFilename = path.basename(resolvedManifest);
  const transport = options.transport ?? new FileBundleTransport(baseDir);
  const clientVersion = options.clientVersion ?? getCarePathClientVersion();

  const manifestBytes = await transport.readBytes(manifestFilename);
  const manifest = parseJsonObject<BundleManifest>(manifestBytes, "manifest");
  assertValidManifestShape(manifest);
  assertSchemaVersionCompatible(manifest.schema_version);
  assertClientVersionCompatible(clientVersion, manifest.min_client_version);

  const loaded = {} as Record<BundleFileKey, unknown>;
  for (const key of REQUIRED_BUNDLE_KEYS) {
    const entry = manifest.files[key];
    const safePath = assertSafeBundleRelativePath(entry.path);
    const bytes = await transport.readBytes(safePath);
    verifyIntegrity(key, entry, bytes);
    const parsed = parseJsonObject<{
      schema_version?: unknown;
      facility_id?: unknown;
      version_id?: unknown;
    }>(bytes, key);
    assertCrossFileIdentity(manifest, key, parsed);
    loaded[key] = parsed;
  }

  return {
    manifest,
    facility: loaded.facility as FacilityModel,
    navGraph: loaded.nav_graph as NavigationGraph,
    qrAnchors: loaded.qr_anchors as QrAnchorCollection,
    searchIndex: loaded.search_index as SearchIndex,
    clientVersion,
    verifiedAtMs: Date.now(),
  };
}
