import {
  SCHEMA_VERSION,
  type BundleFileEntry,
  type BundleManifest,
  type FacilityModel,
  type NavigationGraph,
  type QrAnchorCollection,
  type SearchIndex,
} from "../contracts/reexports.ts";

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export type BundleErrorCode =
  | "INSECURE_URL"
  | "INVALID_URL"
  | "UNSAFE_PATH"
  | "CROSS_ORIGIN_BLOCKED"
  | "INVALID_CLIENT_VERSION"
  | "CLIENT_VERSION_INCOMPATIBLE"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
  | "INVALID_JSON"
  | "INVALID_MANIFEST"
  | "SIZE_MISMATCH"
  | "INVALID_DIGEST"
  | "CHECKSUM_MISMATCH"
  | "SCHEMA_VERSION_MISMATCH"
  | "VERSION_MISMATCH"
  | "TENANT_MISMATCH"
  | "FACILITY_MISMATCH"
  | "DRAFT_BUNDLE_REJECTED"
  | "INTEGRITY_ERROR"
  | "UNKNOWN_ERROR";

export class BundleIntegrationError extends Error {
  readonly code: BundleErrorCode;
  readonly details?: string;

  constructor(code: BundleErrorCode, message: string, details?: string) {
    super(message);
    this.name = "BundleIntegrationError";
    this.code = code;
    this.details = details;
  }
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const COORD_EPS_M = 1e-3;
const REQUIRED_MANIFEST_FILES = [
  "facility",
  "nav_graph",
  "qr_anchors",
  "search_index",
] as const;

export function parseSemver(version: string): ParsedSemver | null {
  if (typeof version !== "string") return null;
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch };
}

/**
 * Returns -1 if a < b, 0 if a == b, +1 if a > b. Throws `BundleIntegrationError`
 * on malformed semantic version strings.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new BundleIntegrationError(
      "INVALID_CLIENT_VERSION",
      `Invalid semantic version comparison: '${a}' vs '${b}'.`
    );
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return 0;
}

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

/**
 * Validate a manifest URL: requires HTTPS except explicitly allowed loopback
 * dev/test hosts (`localhost`, `127.0.0.1`, `[::1]`).
 */
export function validateManifestUrl(
  manifestUrl: string,
  allowInsecureLocalhost = true
): URL {
  if (typeof manifestUrl !== "string" || manifestUrl.trim().length === 0) {
    throw new BundleIntegrationError(
      "INVALID_URL",
      "Manifest URL must be a non-empty string."
    );
  }
  let url: URL;
  try {
    url = new URL(manifestUrl);
  } catch {
    throw new BundleIntegrationError(
      "INVALID_URL",
      `Invalid manifest URL: '${manifestUrl}'.`
    );
  }

  if (url.protocol === "https:") {
    return url;
  }
  if (
    url.protocol === "http:" &&
    allowInsecureLocalhost &&
    isLoopbackHostname(url.hostname)
  ) {
    return url;
  }
  throw new BundleIntegrationError(
    "INSECURE_URL",
    `HTTPS is required for production bundle URLs (received '${url.protocol}').`
  );
}

/**
 * Safely resolve a relative bundle file entry path against the manifest URL.
 * Rejects absolute URLs, backslashes, control chars, traversal segments (`..`,
 * including percent-encoded `%2e%2e`), query/fragment overrides, and cross-origin URLs.
 */
export function resolveSafeBundleFileUrl(
  manifestUrl: URL,
  relativePath: string
): URL {
  if (typeof relativePath !== "string" || relativePath.trim().length === 0) {
    throw new BundleIntegrationError(
      "UNSAFE_PATH",
      "Manifest file path must be a non-empty string."
    );
  }
  if (CONTROL_CHAR_RE.test(relativePath)) {
    throw new BundleIntegrationError(
      "UNSAFE_PATH",
      "Manifest file path contains control characters."
    );
  }
  if (
    relativePath.includes("\\") ||
    relativePath.startsWith("/") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(relativePath) ||
    relativePath.includes("?") ||
    relativePath.includes("#")
  ) {
    throw new BundleIntegrationError(
      "UNSAFE_PATH",
      `Unsafe absolute or non-relative manifest file path: '${relativePath}'.`
    );
  }

  // Decode recursively (bounded) to catch %2e%2e / %252e%252e traversal attempts.
  let decoded = relativePath;
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      throw new BundleIntegrationError(
        "UNSAFE_PATH",
        `Manifest file path has invalid percent-encoding: '${relativePath}'.`
      );
    }
    if (next === decoded) break;
    decoded = next;
  }
  if (
    decoded.includes("\\") ||
    decoded.startsWith("/") ||
    CONTROL_CHAR_RE.test(decoded) ||
    decoded.split("/").some((seg) => seg === ".." || seg === "" || seg === ".")
  ) {
    throw new BundleIntegrationError(
      "UNSAFE_PATH",
      `Manifest file path traversal rejected: '${relativePath}'.`
    );
  }

  const baseDir = new URL(".", manifestUrl);
  const resolved = new URL(relativePath, baseDir);
  if (resolved.origin !== manifestUrl.origin) {
    throw new BundleIntegrationError(
      "CROSS_ORIGIN_BLOCKED",
      `Manifest file path resolved to unexpected origin '${resolved.origin}'.`
    );
  }
  if (!resolved.pathname.startsWith(baseDir.pathname)) {
    throw new BundleIntegrationError(
      "UNSAFE_PATH",
      `Manifest file path escaped manifest directory: '${relativePath}'.`
    );
  }
  return resolved;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new BundleIntegrationError(
      "INTEGRITY_ERROR",
      "Web Crypto subtle.digest is unavailable in this environment."
    );
  }
  // Pass a clean standalone ArrayBuffer view to satisfy strict BufferSource typing.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest("SHA-256", copy);
  const out = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < out.length; i++) {
    hex += out[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Verify exact byte size and lowercase 64-hex SHA-256 digest BEFORE JSON parsing.
 */
export async function verifyBundleFileIntegrity(
  key: string,
  bytes: Uint8Array,
  entry: BundleFileEntry
): Promise<void> {
  if (!Number.isInteger(entry.size_bytes) || entry.size_bytes < 1) {
    throw new BundleIntegrationError(
      "INVALID_MANIFEST",
      `Manifest file '${key}' has invalid size_bytes (${entry.size_bytes}).`
    );
  }
  if (typeof entry.sha256 !== "string" || !SHA256_HEX_RE.test(entry.sha256)) {
    throw new BundleIntegrationError(
      "INVALID_DIGEST",
      `Manifest file '${key}' has malformed SHA-256 digest.`
    );
  }
  if (bytes.byteLength !== entry.size_bytes) {
    throw new BundleIntegrationError(
      "SIZE_MISMATCH",
      `Manifest file '${key}' size mismatch: expected ${entry.size_bytes} bytes, received ${bytes.byteLength}.`
    );
  }
  const actualSha = await computeSha256Hex(bytes);
  if (actualSha !== entry.sha256) {
    throw new BundleIntegrationError(
      "CHECKSUM_MISMATCH",
      `Manifest file '${key}' SHA-256 mismatch.`
    );
  }
}

export function validateManifestShape(raw: unknown): BundleManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new BundleIntegrationError(
      "INVALID_MANIFEST",
      "Bundle manifest must be a JSON object."
    );
  }
  const m = raw as Partial<BundleManifest>;
  if (m.schema_version !== SCHEMA_VERSION) {
    throw new BundleIntegrationError(
      "SCHEMA_VERSION_MISMATCH",
      `Unsupported manifest schema_version '${String(m.schema_version)}'. Expected '${SCHEMA_VERSION}'.`
    );
  }
  if (
    typeof m.tenant_id !== "string" ||
    typeof m.facility_id !== "string" ||
    typeof m.version_id !== "string" ||
    typeof m.published_at !== "string" ||
    typeof m.min_client_version !== "string" ||
    !m.files ||
    typeof m.files !== "object"
  ) {
    throw new BundleIntegrationError(
      "INVALID_MANIFEST",
      "Bundle manifest is missing required metadata or files object."
    );
  }
  for (const key of REQUIRED_MANIFEST_FILES) {
    const entry = m.files[key];
    if (!entry || typeof entry !== "object") {
      throw new BundleIntegrationError(
        "INVALID_MANIFEST",
        `Bundle manifest is missing required file entry '${key}'.`
      );
    }
    if (
      typeof entry.path !== "string" ||
      typeof entry.sha256 !== "string" ||
      typeof entry.size_bytes !== "number"
    ) {
      throw new BundleIntegrationError(
        "INVALID_MANIFEST",
        `Bundle manifest entry '${key}' has invalid path/sha256/size_bytes.`
      );
    }
  }
  return m as BundleManifest;
}

function assertUniqueIds(ids: string[], label: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `Duplicate ${label} '${id}'.`
      );
    }
    seen.add(id);
  }
}

/**
 * Browser-safe cross-file integrity validator mirroring key checks in
 * `contracts/ts/validate.ts`.
 */
export function validateLoadedBundleIntegrity(params: {
  manifest: BundleManifest;
  facility: FacilityModel;
  navGraph: NavigationGraph;
  qrAnchors: QrAnchorCollection;
  searchIndex: SearchIndex;
  clientVersion: string;
  expectedVersionId?: string;
  allowDraftBundles?: boolean;
}): void {
  const {
    manifest,
    facility,
    navGraph,
    qrAnchors,
    searchIndex,
    clientVersion,
    expectedVersionId,
    allowDraftBundles = false,
  } = params;

  // 1. Client semantic version check against manifest.min_client_version.
  if (compareSemver(clientVersion, manifest.min_client_version) < 0) {
    throw new BundleIntegrationError(
      "CLIENT_VERSION_INCOMPATIBLE",
      `Client compatibility version '${clientVersion}' is older than required min_client_version '${manifest.min_client_version}'.`
    );
  }

  // 2. Requested bundle version check.
  if (
    expectedVersionId !== undefined &&
    manifest.version_id !== expectedVersionId
  ) {
    throw new BundleIntegrationError(
      "VERSION_MISMATCH",
      `Expected bundle version '${expectedVersionId}', received '${manifest.version_id}'.`
    );
  }

  // 3. Schema version consistency across all 5 files.
  if (
    manifest.schema_version !== SCHEMA_VERSION ||
    facility.schema_version !== SCHEMA_VERSION ||
    navGraph.schema_version !== SCHEMA_VERSION ||
    qrAnchors.schema_version !== SCHEMA_VERSION ||
    searchIndex.schema_version !== SCHEMA_VERSION
  ) {
    throw new BundleIntegrationError(
      "SCHEMA_VERSION_MISMATCH",
      `All bundle files must carry schema_version '${SCHEMA_VERSION}'.`
    );
  }

  // 4. Tenant, facility, and version consistency.
  if (manifest.tenant_id !== facility.tenant_id) {
    throw new BundleIntegrationError(
      "TENANT_MISMATCH",
      "tenant_id mismatch between manifest and facility."
    );
  }
  if (
    manifest.facility_id !== facility.facility_id ||
    facility.facility_id !== navGraph.facility_id ||
    facility.facility_id !== qrAnchors.facility_id ||
    facility.facility_id !== searchIndex.facility_id
  ) {
    throw new BundleIntegrationError(
      "FACILITY_MISMATCH",
      "facility_id mismatch across bundle files."
    );
  }
  if (
    manifest.version_id !== facility.version_id ||
    facility.version_id !== navGraph.version_id ||
    facility.version_id !== qrAnchors.version_id ||
    facility.version_id !== searchIndex.version_id
  ) {
    throw new BundleIntegrationError(
      "VERSION_MISMATCH",
      "version_id mismatch across bundle files."
    );
  }

  // 5. Reject draft bundles unless explicit dev flag is set.
  if (facility.status !== "published" && !allowDraftBundles) {
    throw new BundleIntegrationError(
      "DRAFT_BUNDLE_REJECTED",
      `Facility bundle status is '${facility.status}'. Only 'published' bundles are accepted in production.`
    );
  }

  // 6. Unique IDs across nav nodes, nav edges, QR anchors, and short codes.
  assertUniqueIds(navGraph.nodes.map((n) => n.id), "NavNode ID");
  assertUniqueIds(navGraph.edges.map((e) => e.id), "NavEdge ID");
  assertUniqueIds(qrAnchors.anchors.map((a) => a.id), "QrAnchor ID");
  assertUniqueIds(qrAnchors.anchors.map((a) => a.short_code), "QrAnchor short_code");

  const floorToBuilding = new Map<string, string>();
  for (const b of facility.buildings) {
    for (const f of b.floors) {
      floorToBuilding.set(f.id, b.id);
      if (f.bounds_m.max_x < f.bounds_m.min_x || f.bounds_m.max_y < f.bounds_m.min_y) {
        throw new BundleIntegrationError(
          "INTEGRITY_ERROR",
          `Floor '${f.id}' has inverted bounds_m.`
        );
      }
    }
  }

  const nodeById = new Map(navGraph.nodes.map((n) => [n.id, n]));
  for (const n of navGraph.nodes) {
    if (!floorToBuilding.has(n.floor_id)) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `NavNode '${n.id}' references unknown floor_id '${n.floor_id}'.`
      );
    }
    if (floorToBuilding.get(n.floor_id) !== n.building_id) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `NavNode '${n.id}' building_id mismatch for floor '${n.floor_id}'.`
      );
    }
  }

  for (const a of qrAnchors.anchors) {
    if (!floorToBuilding.has(a.floor_id)) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `QrAnchor '${a.id}' references unknown floor_id '${a.floor_id}'.`
      );
    }
    if (floorToBuilding.get(a.floor_id) !== a.building_id) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `QrAnchor '${a.id}' building_id mismatch for floor '${a.floor_id}'.`
      );
    }
    const node = nodeById.get(a.nav_node_id);
    if (!node) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `QrAnchor '${a.id}' references unknown nav_node_id '${a.nav_node_id}'.`
      );
    }
    if (node.building_id !== a.building_id || node.floor_id !== a.floor_id) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `QrAnchor '${a.id}' building/floor mismatch with NavNode '${node.id}'.`
      );
    }
    if (
      Math.abs(a.position.x - node.x) > COORD_EPS_M ||
      Math.abs(a.position.y - node.y) > COORD_EPS_M ||
      Math.abs(a.position.z_m - node.z_m) > COORD_EPS_M
    ) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `QrAnchor '${a.id}' coordinates do not match NavNode '${node.id}' within ${COORD_EPS_M} m.`
      );
    }
  }

  for (const entry of searchIndex.entries) {
    if (!floorToBuilding.has(entry.floor_id)) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `SearchIndex entry '${entry.id}' references unknown floor_id '${entry.floor_id}'.`
      );
    }
    if (!nodeById.has(entry.nav_node_id)) {
      throw new BundleIntegrationError(
        "INTEGRITY_ERROR",
        `SearchIndex entry '${entry.id}' references unknown nav_node_id '${entry.nav_node_id}'.`
      );
    }
  }
}
