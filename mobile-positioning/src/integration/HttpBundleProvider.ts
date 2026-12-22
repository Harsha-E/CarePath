import type {
  BundleFileEntry,
  FacilityModel,
  NavigationGraph,
  QrAnchorCollection,
  SearchIndex,
} from "../contracts/reexports.ts";
import type { BundleProvider, LoadedFacilityBundle } from "../types/bundle.ts";
import {
  BundleIntegrationError,
  parseSemver,
  resolveSafeBundleFileUrl,
  validateLoadedBundleIntegrity,
  validateManifestShape,
  validateManifestUrl,
  verifyBundleFileIntegrity,
} from "./bundleIntegrity.ts";

export interface HttpBundleProviderOptions {
  /**
   * Authoritative host/client bundle-compatibility semantic version (distinct
   * from package dev version "0.1.0"). Required — fails closed if missing or invalid.
   * May be supplied via host config or `VITE_CAREPATH_CLIENT_VERSION`.
   */
  clientVersion: string;
  /** Optional injected fetch implementation for deterministic testing. */
  fetchImpl?: typeof fetch;
  /** Optional callback providing dynamic auth headers (no hardcoded secrets). */
  requestHeaders?: () => Record<string, string>;
  /** Permit HTTP only on loopback hosts (localhost / 127.0.0.1 / [::1]). */
  allowInsecureLocalhost?: boolean;
  /** Explicit dev-only flag; production strictly rejects draft bundles. */
  allowDraftBundles?: boolean;
}

/**
 * Production HTTP `BundleProvider` with strict security and integrity checks:
 * - HTTPS required (loopback dev opt-in only).
 * - Safe relative path resolution (blocks traversal, encoded traversal, cross-origin).
 * - Verifies exact byte length and Web Crypto SHA-256 BEFORE JSON parsing.
 * - Validates schema, tenant, facility, version, published status, semver, and refs.
 * - Atomic activation: replaces `activeBundle` ONLY after every file passes.
 * - Never falls back to `MockBundleProvider` on failure.
 */
export class HttpBundleProvider implements BundleProvider {
  private readonly clientVersion: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestHeaders?: () => Record<string, string>;
  private readonly allowInsecureLocalhost: boolean;
  private readonly allowDraftBundles: boolean;

  private activeBundle: LoadedFacilityBundle | null = null;

  constructor(options: HttpBundleProviderOptions) {
    if (!parseSemver(options.clientVersion)) {
      throw new BundleIntegrationError(
        "INVALID_CLIENT_VERSION",
        `HttpBundleProvider requires a valid semantic clientVersion (received '${String(options.clientVersion)}').`
      );
    }
    this.clientVersion = options.clientVersion.trim();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.requestHeaders = options.requestHeaders;
    this.allowInsecureLocalhost = options.allowInsecureLocalhost ?? true;
    this.allowDraftBundles = options.allowDraftBundles ?? false;
  }

  getActiveBundle(): LoadedFacilityBundle | null {
    return this.activeBundle;
  }

  async loadBundle(
    manifestUrl: string,
    expectedVersionId?: string
  ): Promise<LoadedFacilityBundle> {
    const safeManifestUrl = validateManifestUrl(
      manifestUrl,
      this.allowInsecureLocalhost
    );

    // 1. Download and validate manifest shape.
    const manifestBytes = await this.fetchBytes(safeManifestUrl, "manifest");
    const manifestRaw = this.parseJsonBytes(manifestBytes, "manifest");
    const manifest = validateManifestShape(manifestRaw);

    if (
      expectedVersionId !== undefined &&
      manifest.version_id !== expectedVersionId
    ) {
      throw new BundleIntegrationError(
        "VERSION_MISMATCH",
        `Expected bundle version '${expectedVersionId}', manifest carries '${manifest.version_id}'.`
      );
    }

    // 2. Resolve and verify all 4 bundle file paths BEFORE fetching.
    const facilityUrl = resolveSafeBundleFileUrl(
      safeManifestUrl,
      manifest.files.facility.path
    );
    const navGraphUrl = resolveSafeBundleFileUrl(
      safeManifestUrl,
      manifest.files.nav_graph.path
    );
    const qrAnchorsUrl = resolveSafeBundleFileUrl(
      safeManifestUrl,
      manifest.files.qr_anchors.path
    );
    const searchIndexUrl = resolveSafeBundleFileUrl(
      safeManifestUrl,
      manifest.files.search_index.path
    );

    // 3. Download, verify byte length + SHA-256, and parse all files in memory.
    const [facility, navGraph, qrAnchors, searchIndex] = await Promise.all([
      this.fetchVerifiedJson<FacilityModel>(
        facilityUrl,
        "facility",
        manifest.files.facility
      ),
      this.fetchVerifiedJson<NavigationGraph>(
        navGraphUrl,
        "nav_graph",
        manifest.files.nav_graph
      ),
      this.fetchVerifiedJson<QrAnchorCollection>(
        qrAnchorsUrl,
        "qr_anchors",
        manifest.files.qr_anchors
      ),
      this.fetchVerifiedJson<SearchIndex>(
        searchIndexUrl,
        "search_index",
        manifest.files.search_index
      ),
    ]);

    // 4. Validate cross-file integrity, version compatibility, and published status.
    validateLoadedBundleIntegrity({
      manifest,
      facility,
      navGraph,
      qrAnchors,
      searchIndex,
      clientVersion: this.clientVersion,
      expectedVersionId,
      allowDraftBundles: this.allowDraftBundles,
    });

    // 5. Atomic activation — only swaps once ALL checks pass.
    const loaded: LoadedFacilityBundle = {
      manifest,
      facility,
      navGraph,
      qrAnchors,
      searchIndex,
      sourceMode: "live_bundle",
    };
    this.activeBundle = loaded;
    return loaded;
  }

  private async fetchVerifiedJson<T>(
    url: URL,
    key: string,
    entry: BundleFileEntry
  ): Promise<T> {
    const bytes = await this.fetchBytes(url, key);
    await verifyBundleFileIntegrity(key, bytes, entry);
    const parsed = this.parseJsonBytes(bytes, key);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new BundleIntegrationError(
        "INVALID_JSON",
        `File '${key}' must contain a JSON object.`
      );
    }
    return parsed as T;
  }

  private async fetchBytes(url: URL, label: string): Promise<Uint8Array> {
    let response: Response;
    try {
      const headers = this.requestHeaders ? this.requestHeaders() : undefined;
      response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new BundleIntegrationError(
        "NETWORK_ERROR",
        `Failed to fetch '${label}': ${msg}`
      );
    }

    if (!response.ok) {
      throw new BundleIntegrationError(
        "HTTP_ERROR",
        `HTTP ${response.status} while fetching '${label}'.`
      );
    }

    const buf = await response.arrayBuffer();
    return new Uint8Array(buf);
  }

  private parseJsonBytes(bytes: Uint8Array, label: string): unknown {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return JSON.parse(text);
    } catch {
      throw new BundleIntegrationError(
        "INVALID_JSON",
        `File '${label}' is not valid UTF-8 JSON.`
      );
    }
  }
}
