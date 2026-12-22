import {
  SCHEMA_VERSION,
  visitorHeadingFromQrAnchor,
  type Building,
  type Floor,
  type QrAnchor,
} from "../contracts/reexports.ts";
import type { BundleProvider, LoadedFacilityBundle } from "../types/bundle.ts";
import type {
  ParsedQrPayload,
  QrParseResult,
  QrResolutionErrorCode,
  QrResolutionResult,
  QrScanOrigin,
} from "../types/qr.ts";

const OPAQUE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const EXPECTED_PAYLOAD_KEYS = ["fac", "qra", "v", "ver"];
const COORD_MATCH_EPS_M = 1e-3;

function isValidOpaqueId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 2 &&
    value.length <= 128 &&
    OPAQUE_ID_RE.test(value)
  );
}

/**
 * Strictly parse an untrusted scanned QR string without navigating to,
 * opening, or fetching any URL.
 *
 * Supported formats:
 * 1. Canonical CarePath v1 JSON payload with exact keys { v: 1, fac, ver, qra }.
 * 2. Exact URI strings matched later against `anchor.qr_url` in the active bundle
 *    (no URL path template or regex invented).
 */
export function parseRawQrString(rawText: string): QrParseResult {
  if (typeof rawText !== "string") {
    return {
      ok: false,
      code: "EMPTY_PAYLOAD",
      message: "QR payload must be a string.",
      rawText: "",
    };
  }

  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      code: "EMPTY_PAYLOAD",
      message: "QR payload is empty.",
      rawText,
    };
  }

  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        code: "MALFORMED_JSON",
        message: "QR payload JSON could not be parsed.",
        rawText: trimmed,
      };
    }

    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        code: "MALFORMED_JSON",
        message: "QR payload must be a JSON object.",
        rawText: trimmed,
      };
    }

    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    if (
      keys.length !== EXPECTED_PAYLOAD_KEYS.length ||
      keys.some((k, idx) => k !== EXPECTED_PAYLOAD_KEYS[idx])
    ) {
      return {
        ok: false,
        code: "UNEXPECTED_KEYS",
        message: "QR payload must contain exactly keys: v, fac, ver, qra.",
        rawText: trimmed,
      };
    }

    if (record.v !== 1) {
      return {
        ok: false,
        code: "UNSUPPORTED_PAYLOAD_VERSION",
        message: `Unsupported QR payload version '${String(record.v)}'. Expected 1.`,
        rawText: trimmed,
      };
    }

    if (
      !isValidOpaqueId(record.fac) ||
      !isValidOpaqueId(record.ver) ||
      !isValidOpaqueId(record.qra)
    ) {
      return {
        ok: false,
        code: "INVALID_IDENTIFIER",
        message: "QR payload fac/ver/qra must be valid CarePath OpaqueIds.",
        rawText: trimmed,
      };
    }

    const payload: QrAnchor["qr_payload"] = {
      v: 1,
      fac: record.fac,
      ver: record.ver,
      qra: record.qra,
    };
    return {
      ok: true,
      parsed: { kind: "payload_v1", payload, rawText: trimmed },
    };
  }

  // Treat URI strings purely as untrusted text for exact bundle lookup.
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    try {
      const parsedUrl = new URL(trimmed);
      if (parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:") {
        return {
          ok: true,
          parsed: { kind: "url", url: trimmed, rawText: trimmed },
        };
      }
    } catch {
      return {
        ok: false,
        code: "UNKNOWN_FORMAT",
        message: "Scanned text is not a valid URI or CarePath QR JSON payload.",
        rawText: trimmed,
      };
    }
  }

  return {
    ok: false,
    code: "UNKNOWN_FORMAT",
    message: "Unsupported QR code format (expected CarePath v1 JSON or registered anchor URL).",
    rawText: trimmed,
  };
}

/**
 * Resolves parsed QR payloads against the active `BundleProvider` with strict
 * fail-closed integrity validation.
 *
 * Known v1.0.0 contract limitation:
 *   `QrAnchor` has only `verified: boolean` and NO `enabled`/`disabled`/`revoked`
 *   field. Rejecting `verified !== true` cannot detect stickers revoked or
 *   physically removed after bundle publication.
 */
export class QRAnchorResolver {
  private readonly bundleProvider: BundleProvider;

  constructor(bundleProvider: BundleProvider) {
    this.bundleProvider = bundleProvider;
  }

  resolveRaw(
    rawText: string,
    origin: QrScanOrigin = "physical_camera"
  ): QrResolutionResult {
    const parsed = parseRawQrString(rawText);
    if (!parsed.ok) {
      return {
        ok: false,
        code:
          parsed.code === "UNSUPPORTED_PAYLOAD_VERSION"
            ? "UNSUPPORTED_PAYLOAD_VERSION"
            : "MALFORMED_PAYLOAD",
        message: parsed.message,
      };
    }
    return this.resolveParsed(parsed.parsed, origin);
  }

  resolveParsed(
    parsed: ParsedQrPayload,
    origin: QrScanOrigin = "physical_camera"
  ): QrResolutionResult {
    const bundle = this.bundleProvider.getActiveBundle();
    if (!bundle) {
      return {
        ok: false,
        code: "NO_ACTIVE_BUNDLE",
        message: "No active facility bundle is loaded.",
      };
    }

    const bundleCheck = this.validateBundleIntegrity(bundle);
    if (!bundleCheck.ok) {
      return bundleCheck;
    }

    const warnings: string[] = [];
    let anchor: QrAnchor | undefined;
    let mintedVersionMismatch = false;
    let mintedVersionId: string | null = null;

    if (parsed.kind === "payload_v1") {
      if (parsed.payload.v !== 1) {
        return {
          ok: false,
          code: "UNSUPPORTED_PAYLOAD_VERSION",
          message: `Unsupported QR payload version '${String(parsed.payload.v)}'.`,
        };
      }
      if (parsed.payload.fac !== bundle.facility.facility_id) {
        return {
          ok: false,
          code: "FACILITY_MISMATCH",
          message: `QR facility '${parsed.payload.fac}' does not match active facility '${bundle.facility.facility_id}'.`,
        };
      }
      anchor = bundle.qrAnchors.anchors.find((a) => a.id === parsed.payload.qra);
      mintedVersionId = parsed.payload.ver;
      if (!anchor) {
        return {
          ok: false,
          code: "UNKNOWN_ANCHOR",
          message: `Anchor '${parsed.payload.qra}' was not found in active bundle '${bundle.manifest.version_id}'.`,
        };
      }
      // contracts/README.md rule: qr_payload.ver is the sticker minting version,
      // NOT a hard equality check. Immutable qra resolved in active bundle wins.
      if (parsed.payload.ver !== bundle.manifest.version_id) {
        mintedVersionMismatch = true;
        warnings.push(
          `QR sticker minted for version '${parsed.payload.ver}' (active bundle '${bundle.manifest.version_id}'). Resolved via immutable anchor ID '${anchor.id}'.`
        );
      }
    } else {
      // Exact equality match against validated anchor.qr_url (never fetch/navigate).
      anchor = bundle.qrAnchors.anchors.find((a) => a.qr_url === parsed.url);
      if (!anchor) {
        return {
          ok: false,
          code: "UNKNOWN_ANCHOR",
          message: "Scanned URL does not match any registered anchor qr_url in the active bundle.",
        };
      }
    }

    return this.validateAndBuildResolved(
      bundle,
      anchor,
      mintedVersionMismatch,
      mintedVersionId,
      warnings,
      origin
    );
  }

  private validateBundleIntegrity(
    bundle: LoadedFacilityBundle
  ): { ok: true } | { ok: false; code: QrResolutionErrorCode; message: string } {
    if (
      bundle.manifest.schema_version !== SCHEMA_VERSION ||
      bundle.facility.schema_version !== SCHEMA_VERSION ||
      bundle.navGraph.schema_version !== SCHEMA_VERSION ||
      bundle.qrAnchors.schema_version !== SCHEMA_VERSION
    ) {
      return {
        ok: false,
        code: "SCHEMA_VERSION_MISMATCH",
        message: `Unsupported bundle schema_version. Expected '${SCHEMA_VERSION}'.`,
      };
    }

    if (
      bundle.manifest.facility_id !== bundle.facility.facility_id ||
      bundle.facility.facility_id !== bundle.navGraph.facility_id ||
      bundle.facility.facility_id !== bundle.qrAnchors.facility_id
    ) {
      return {
        ok: false,
        code: "FACILITY_MISMATCH",
        message: "Facility ID mismatch across active bundle files.",
      };
    }

    if (
      bundle.manifest.version_id !== bundle.facility.version_id ||
      bundle.facility.version_id !== bundle.navGraph.version_id ||
      bundle.facility.version_id !== bundle.qrAnchors.version_id
    ) {
      return {
        ok: false,
        code: "BUNDLE_VERSION_MISMATCH",
        message: "Bundle version_id mismatch across active bundle files.",
      };
    }

    // Fail closed on duplicate anchor IDs or duplicate short codes.
    const seenIds = new Set<string>();
    const seenShortCodes = new Set<string>();
    for (const a of bundle.qrAnchors.anchors) {
      if (seenIds.has(a.id)) {
        return {
          ok: false,
          code: "DUPLICATE_ANCHOR_ID",
          message: `Duplicate QrAnchor id '${a.id}' detected in active bundle.`,
        };
      }
      seenIds.add(a.id);

      if (seenShortCodes.has(a.short_code)) {
        return {
          ok: false,
          code: "DUPLICATE_SHORT_CODE",
          message: `Duplicate QrAnchor short_code '${a.short_code}' detected in active bundle.`,
        };
      }
      seenShortCodes.add(a.short_code);
    }

    return { ok: true };
  }

  private validateAndBuildResolved(
    bundle: LoadedFacilityBundle,
    anchor: QrAnchor,
    mintedVersionMismatch: boolean,
    mintedVersionId: string | null,
    warnings: string[],
    origin: QrScanOrigin
  ): QrResolutionResult {
    // v1.0.0 limitation: verified === true does NOT detect post-publish revocation.
    if (anchor.verified !== true) {
      return {
        ok: false,
        code: "UNVERIFIED_ANCHOR",
        message: `Anchor '${anchor.id}' is not verified in the active bundle.`,
      };
    }

    const building: Building | undefined = bundle.facility.buildings.find(
      (b) => b.id === anchor.building_id
    );
    if (!building) {
      return {
        ok: false,
        code: "INVALID_ANCHOR_REF",
        message: `Anchor '${anchor.id}' references unknown building_id '${anchor.building_id}'.`,
      };
    }

    const floor: Floor | undefined = building.floors.find(
      (f) => f.id === anchor.floor_id
    );
    if (!floor) {
      return {
        ok: false,
        code: "INVALID_ANCHOR_REF",
        message: `Anchor '${anchor.id}' references unknown floor_id '${anchor.floor_id}' in building '${building.id}'.`,
      };
    }

    const navNode = bundle.navGraph.nodes.find((n) => n.id === anchor.nav_node_id);
    if (!navNode) {
      return {
        ok: false,
        code: "INVALID_ANCHOR_REF",
        message: `Anchor '${anchor.id}' references unknown nav_node_id '${anchor.nav_node_id}'.`,
      };
    }

    if (
      navNode.building_id !== anchor.building_id ||
      navNode.floor_id !== anchor.floor_id
    ) {
      return {
        ok: false,
        code: "INVALID_ANCHOR_REF",
        message: `Anchor '${anchor.id}' building/floor does not match NavNode '${navNode.id}'.`,
      };
    }

    if (
      !Number.isFinite(anchor.position.x) ||
      !Number.isFinite(anchor.position.y) ||
      !Number.isFinite(anchor.position.z_m) ||
      Math.abs(anchor.position.x - navNode.x) > COORD_MATCH_EPS_M ||
      Math.abs(anchor.position.y - navNode.y) > COORD_MATCH_EPS_M ||
      Math.abs(anchor.position.z_m - navNode.z_m) > COORD_MATCH_EPS_M
    ) {
      return {
        ok: false,
        code: "COORDINATE_MISMATCH",
        message: `Anchor '${anchor.id}' coordinates do not match NavNode '${navNode.id}' within ${COORD_MATCH_EPS_M} m.`,
      };
    }

    if (
      !Number.isFinite(anchor.facing_heading_deg) ||
      anchor.facing_heading_deg < 0 ||
      anchor.facing_heading_deg >= 360
    ) {
      return {
        ok: false,
        code: "INVALID_ANCHOR_REF",
        message: `Anchor '${anchor.id}' has invalid facing_heading_deg.`,
      };
    }

    return {
      ok: true,
      resolved: {
        anchor,
        building,
        floor,
        navNode,
        nominalVisitorHeadingDeg: visitorHeadingFromQrAnchor(
          anchor.facing_heading_deg
        ),
        mintedVersionMismatch,
        mintedVersionId,
        warnings,
        bundleFacilityId: bundle.facility.facility_id,
        bundleVersionId: bundle.manifest.version_id,
        sourceMode: bundle.sourceMode,
        origin,
      },
    };
  }
}
