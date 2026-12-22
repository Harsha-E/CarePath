/**
 * Anchor resolution against an exact, verified published bundle version.
 * Never defaults facility orientation verification to true.
 */

import type { NavNode, QrAnchor } from "../../contracts/ts/index.ts";
import type { LoadedBundle } from "./bundleLoader.ts";
import { CarePathError } from "./errors.ts";
import { parseQrScan, type ParsedQrScan } from "./qrParser.ts";

export interface ResolvedAnchor {
  status: "resolved";
  anchor: QrAnchor;
  navNode: NavNode;
  /** Strictly derived from bundle building.north_offset_verified (never defaulted to true). Governs compass-to-facility alignment only, not QR facility-frame heading. */
  trueNorthOffsetVerified: boolean;
  /** Populated only when building exists in bundle and explicitly carries north_offset_verified: true. */
  trueNorthOffsetDeg: number | null;
}

export interface AnchorVersionMismatch {
  status: "version_mismatch";
  scannedFacilityId: string;
  scannedVersionId: string;
  activeVersionId: string;
  scannedAnchorId: string;
}

export type AnchorResolution = ResolvedAnchor | AnchorVersionMismatch;

export interface ResolveAnchorOptions {
  /** Require anchor.verified === true (default: true). */
  requireVerifiedAnchor?: boolean;
}

export class AnchorResolver {
  private readonly bundle: LoadedBundle;
  private readonly byId = new Map<string, QrAnchor>();
  private readonly byShortCode = new Map<string, QrAnchor>();
  private readonly navNodes = new Map<string, NavNode>();
  private readonly buildingOrientation = new Map<
    string,
    { verified: boolean; trueNorthOffsetDeg: number | null }
  >();

  constructor(bundle: LoadedBundle) {
    this.bundle = bundle;

    for (const anchor of bundle.qrAnchors.anchors) {
      this.byId.set(anchor.id, anchor);
      this.byShortCode.set(anchor.short_code, anchor);
    }

    for (const node of bundle.navGraph.nodes) {
      this.navNodes.set(node.id, node);
    }

    for (const building of bundle.facility.buildings) {
      // Strictly derive verification flag from bundle metadata; missing/non-boolean => false.
      const verified = building.north_offset_verified === true;
      const offset =
        typeof building.true_north_offset_deg === "number"
          ? building.true_north_offset_deg
          : null;
      this.buildingOrientation.set(building.id, { verified, trueNorthOffsetDeg: offset });
    }
  }

  resolveRaw(rawQr: string, options: ResolveAnchorOptions = {}): AnchorResolution {
    const parsed = parseQrScan(rawQr);
    return this.resolveParsed(parsed, options);
  }

  resolveAnchorId(anchorId: string, options: ResolveAnchorOptions = {}): ResolvedAnchor {
    const anchor = this.byId.get(anchorId);
    if (!anchor) {
      throw new CarePathError(
        "ANCHOR_NOT_FOUND",
        `QR anchor '${anchorId}' not found in bundle '${this.bundle.manifest.facility_id}/${this.bundle.manifest.version_id}'`,
        { anchorId }
      );
    }
    return this.validateAndBuildResolved(anchor, options);
  }

  resolveParsed(parsed: ParsedQrScan, options: ResolveAnchorOptions = {}): AnchorResolution {
    if (parsed.kind === "payload") {
      if (parsed.fac !== this.bundle.manifest.facility_id) {
        throw new CarePathError(
          "FACILITY_MISMATCH",
          `QR facility '${parsed.fac}' does not match active bundle '${this.bundle.manifest.facility_id}'`,
          { scannedFacilityId: parsed.fac, activeFacilityId: this.bundle.manifest.facility_id }
        );
      }

      if (parsed.ver !== this.bundle.manifest.version_id) {
        // Never silently reuse stale coordinates across bundle versions.
        return {
          status: "version_mismatch",
          scannedFacilityId: parsed.fac,
          scannedVersionId: parsed.ver,
          activeVersionId: this.bundle.manifest.version_id,
          scannedAnchorId: parsed.qra,
        };
      }

      const anchor = this.byId.get(parsed.qra);
      if (!anchor) {
        throw new CarePathError(
          "ANCHOR_NOT_FOUND",
          `QR anchor '${parsed.qra}' not found in bundle version '${this.bundle.manifest.version_id}'`,
          { anchorId: parsed.qra, versionId: this.bundle.manifest.version_id }
        );
      }
      return this.validateAndBuildResolved(anchor, options);
    }

    // URL deep-link form: lookup by short_code in exact active bundle version.
    const anchor = this.byShortCode.get(parsed.shortCode);
    if (!anchor) {
      throw new CarePathError(
        "ANCHOR_NOT_FOUND",
        `QR short_code '${parsed.shortCode}' not found in bundle version '${this.bundle.manifest.version_id}'`,
        { shortCode: parsed.shortCode, versionId: this.bundle.manifest.version_id }
      );
    }
    return this.validateAndBuildResolved(anchor, options);
  }

  private validateAndBuildResolved(
    anchor: QrAnchor,
    options: ResolveAnchorOptions
  ): ResolvedAnchor {
    const requireVerified = options.requireVerifiedAnchor ?? true;
    if (requireVerified && anchor.verified !== true) {
      throw new CarePathError(
        "ANCHOR_UNVERIFIED",
        `QR anchor '${anchor.id}' is not verified in bundle '${this.bundle.manifest.version_id}'`,
        { anchorId: anchor.id }
      );
    }

    const navNode = this.navNodes.get(anchor.nav_node_id);
    if (!navNode) {
      throw new CarePathError(
        "ANCHOR_NODE_MISSING",
        `QR anchor '${anchor.id}' references missing nav_node_id '${anchor.nav_node_id}'`,
        { anchorId: anchor.id, navNodeId: anchor.nav_node_id }
      );
    }

    if (navNode.building_id !== anchor.building_id || navNode.floor_id !== anchor.floor_id) {
      throw new CarePathError(
        "ANCHOR_NODE_MISSING",
        `QR anchor '${anchor.id}' building/floor (${anchor.building_id}/${anchor.floor_id}) mismatches nav_node (${navNode.building_id}/${navNode.floor_id})`,
        { anchorId: anchor.id, navNodeId: navNode.id }
      );
    }

    if (
      !Number.isFinite(anchor.position.x) ||
      !Number.isFinite(anchor.position.y) ||
      !Number.isFinite(anchor.position.z_m)
    ) {
      throw new CarePathError(
        "ANCHOR_NODE_MISSING",
        `QR anchor '${anchor.id}' has non-finite coordinates`,
        { anchorId: anchor.id, position: anchor.position }
      );
    }

    if (
      !Number.isFinite(anchor.facing_heading_deg) ||
      anchor.facing_heading_deg < 0 ||
      anchor.facing_heading_deg >= 360
    ) {
      throw new CarePathError(
        "QR_PAYLOAD_INVALID",
        `QR anchor '${anchor.id}' has invalid facing_heading_deg '${String(anchor.facing_heading_deg)}' (expected [0, 360))`,
        { anchorId: anchor.id, facing_heading_deg: anchor.facing_heading_deg }
      );
    }

    const orientation = this.buildingOrientation.get(anchor.building_id);
    const trueNorthOffsetVerified = orientation?.verified === true;
    const trueNorthOffsetDeg = trueNorthOffsetVerified ? orientation.trueNorthOffsetDeg : null;

    return {
      status: "resolved",
      anchor,
      navNode,
      trueNorthOffsetVerified,
      trueNorthOffsetDeg,
    };
  }
}
