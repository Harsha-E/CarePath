import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import mockFacility from "@fixtures/mock-hospital/valid/facility.json";
import mockManifest from "@fixtures/mock-hospital/valid/manifest.json";
import mockNavGraph from "@fixtures/mock-hospital/valid/nav_graph.json";
import mockQrAnchors from "@fixtures/mock-hospital/valid/qr_anchors.json";
import mockSearchIndex from "@fixtures/mock-hospital/valid/search_index.json";
import bundleManifestSchema from "@schemas/bundle_manifest.schema.json";
import commonSchema from "@schemas/common.schema.json";
import positionEstimateSchema from "@schemas/position_estimate.schema.json";
import { describe, expect, it } from "vitest";
import {
  facilityToThree,
  type BundleManifest,
  type PositionEstimate,
} from "../../src/contracts/reexports.ts";
import {
  BundleIntegrationError,
  compareSemver,
  computeSha256Hex,
  resolveSafeBundleFileUrl,
  validateManifestUrl,
  verifyBundleFileIntegrity,
} from "../../src/integration/bundleIntegrity.ts";
import { CarePathIntegrationAdapter } from "../../src/integration/CarePathIntegrationAdapter.ts";
import { HttpBundleProvider } from "../../src/integration/HttpBundleProvider.ts";
import { HeadingPipeline } from "../../src/pdr/HeadingPipeline.ts";
import { PositioningPipeline } from "../../src/pdr/PositioningPipeline.ts";

const MANIFEST_URL = "https://hospital-cdn.example.test/bundles/ver_0001/manifest.json";

function createSchemaValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  ajv.addSchema(commonSchema);
  ajv.addSchema(positionEstimateSchema);
  ajv.addSchema(bundleManifestSchema);
  const validateEstimate = ajv.getSchema(positionEstimateSchema.$id);
  const validateManifest = ajv.getSchema(bundleManifestSchema.$id);
  if (!validateEstimate || !validateManifest) {
    throw new Error("Could not compile shared JSON schemas.");
  }
  return { validateEstimate, validateManifest };
}

function utf8Bytes(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj));
}

async function buildSignedBundleFiles(overrides: {
  manifest?: Partial<BundleManifest>;
  facility?: Record<string, unknown>;
  navGraph?: Record<string, unknown>;
  qrAnchors?: Record<string, unknown>;
  searchIndex?: Record<string, unknown>;
} = {}) {
  const facBytes = utf8Bytes(overrides.facility ?? mockFacility);
  const navBytes = utf8Bytes(overrides.navGraph ?? mockNavGraph);
  const qrBytes = utf8Bytes(overrides.qrAnchors ?? mockQrAnchors);
  const idxBytes = utf8Bytes(overrides.searchIndex ?? mockSearchIndex);

  const manifest: BundleManifest = {
    ...(structuredClone(mockManifest) as BundleManifest),
    files: {
      facility: {
        path: "facility.json",
        sha256: await computeSha256Hex(facBytes),
        size_bytes: facBytes.byteLength,
      },
      nav_graph: {
        path: "nav_graph.json",
        sha256: await computeSha256Hex(navBytes),
        size_bytes: navBytes.byteLength,
      },
      qr_anchors: {
        path: "qr_anchors.json",
        sha256: await computeSha256Hex(qrBytes),
        size_bytes: qrBytes.byteLength,
      },
      search_index: {
        path: "search_index.json",
        sha256: await computeSha256Hex(idxBytes),
        size_bytes: idxBytes.byteLength,
      },
    },
    ...(overrides.manifest ?? {}),
  };

  const manifestBytes = utf8Bytes(manifest);
  const files = new Map<string, Uint8Array>([
    [MANIFEST_URL, manifestBytes],
    ["https://hospital-cdn.example.test/bundles/ver_0001/facility.json", facBytes],
    ["https://hospital-cdn.example.test/bundles/ver_0001/nav_graph.json", navBytes],
    ["https://hospital-cdn.example.test/bundles/ver_0001/qr_anchors.json", qrBytes],
    ["https://hospital-cdn.example.test/bundles/ver_0001/search_index.json", idxBytes],
  ]);

  return { manifest, files };
}

function makeMockFetch(files: Map<string, Uint8Array>, failUrl?: string): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (failUrl && url === failUrl) {
      return new Response("Server Error", { status: 500 });
    }
    const body = files.get(url);
    if (!body) {
      return new Response("Not Found", { status: 404 });
    }
    const copy = new Uint8Array(body.byteLength);
    copy.set(body);
    return new Response(copy, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

describe("bundleIntegrity & semver checks", () => {
  it("verifies valid SHA-256 and rejects tampered checksum, wrong size, and malformed digest", async () => {
    const bytes = utf8Bytes({ hello: "carepath" });
    const sha = await computeSha256Hex(bytes);

    await expect(
      verifyBundleFileIntegrity("facility", bytes, {
        path: "facility.json",
        sha256: sha,
        size_bytes: bytes.byteLength,
      })
    ).resolves.toBeUndefined();

    await expect(
      verifyBundleFileIntegrity("facility", bytes, {
        path: "facility.json",
        sha256: "0".repeat(64),
        size_bytes: bytes.byteLength,
      })
    ).rejects.toMatchObject({ code: "CHECKSUM_MISMATCH" });

    await expect(
      verifyBundleFileIntegrity("facility", bytes, {
        path: "facility.json",
        sha256: sha,
        size_bytes: bytes.byteLength + 1,
      })
    ).rejects.toMatchObject({ code: "SIZE_MISMATCH" });

    await expect(
      verifyBundleFileIntegrity("facility", bytes, {
        path: "facility.json",
        sha256: "NOT-HEX",
        size_bytes: bytes.byteLength,
      })
    ).rejects.toMatchObject({ code: "INVALID_DIGEST" });
  });

  it("blocks insecure URLs, traversal, encoded traversal, absolute URLs, backslashes, and cross-origin paths", () => {
    expect(() => validateManifestUrl("http://hospital.example.com/m.json")).toThrow(
      BundleIntegrationError
    );
    expect(validateManifestUrl("http://localhost:8080/m.json").hostname).toBe("localhost");

    const base = new URL(MANIFEST_URL);
    expect(resolveSafeBundleFileUrl(base, "facility.json").pathname).toBe(
      "/bundles/ver_0001/facility.json"
    );
    for (const bad of [
      "../secret.json",
      "%2e%2e/secret.json",
      "%252e%252e/secret.json",
      "https://evil.example.com/facility.json",
      "/etc/passwd",
      "sub\\facility.json",
      "facility.json?token=1",
      "facility.json\u0000.txt",
    ]) {
      expect(() => resolveSafeBundleFileUrl(base, bad)).toThrow(
        BundleIntegrationError
      );
    }
  });

  it("compares semantic versions accurately and rejects malformed strings", () => {
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
    expect(compareSemver("1.2.0", "1.0.0")).toBe(1);
    expect(compareSemver("0.9.5", "1.0.0")).toBe(-1);
    expect(() => compareSemver("bad", "1.0.0")).toThrow(BundleIntegrationError);
  });
});

describe("HttpBundleProvider & CarePathIntegrationAdapter", () => {
  it("validates and activates a signed live bundle, checks manifest schema, and fails closed on draft/version/tamper", async () => {
    const { validateManifest } = createSchemaValidators();
    const { manifest, files } = await buildSignedBundleFiles();
    expect(validateManifest(manifest)).toBe(true);

    // Requires valid semver clientVersion (fails closed on package dev "invalid").
    expect(
      () => new HttpBundleProvider({ clientVersion: "not-semver" })
    ).toThrow(BundleIntegrationError);

    // Older client (< min_client_version 1.0.0) rejected.
    const oldClient = new HttpBundleProvider({
      clientVersion: "0.1.0",
      fetchImpl: makeMockFetch(files),
    });
    await expect(oldClient.loadBundle(MANIFEST_URL, "ver_0001")).rejects.toMatchObject({
      code: "CLIENT_VERSION_INCOMPATIBLE",
    });

    // Draft bundle rejected in production.
    const draftFac = structuredClone(mockFacility) as Record<string, unknown>;
    draftFac.status = "draft";
    const draftBundle = await buildSignedBundleFiles({ facility: draftFac });
    const draftProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(draftBundle.files),
    });
    await expect(
      draftProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "DRAFT_BUNDLE_REJECTED" });

    // Facility mismatch rejected.
    const badFac = structuredClone(mockFacility) as Record<string, unknown>;
    badFac.facility_id = "fac_wrong";
    const badFacBundle = await buildSignedBundleFiles({ facility: badFac });
    const badFacProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(badFacBundle.files),
    });
    await expect(
      badFacProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "FACILITY_MISMATCH" });

    // Tenant mismatch rejected.
    const badTenant = structuredClone(mockFacility) as Record<string, unknown>;
    badTenant.tenant_id = "tnt_wrong";
    const badTenantBundle = await buildSignedBundleFiles({ facility: badTenant });
    const badTenantProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(badTenantBundle.files),
    });
    await expect(
      badTenantProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "TENANT_MISMATCH" });

    // Coordinate mismatch rejected.
    const badQr = structuredClone(mockQrAnchors);
    badQr.anchors[0].position.x += 0.5;
    const badQrBundle = await buildSignedBundleFiles({
      qrAnchors: badQr as unknown as Record<string, unknown>,
    });
    const badQrProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(badQrBundle.files),
    });
    await expect(
      badQrProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "INTEGRITY_ERROR" });

    // Genuinely malformed raw UTF-8 JSON bytes (must NOT pass through JSON.stringify).
    const badJsonFiles = new Map(files);
    const badJsonBytes = new TextEncoder().encode("{bad");
    const badJsonManifest = structuredClone(manifest);
    badJsonManifest.files.facility = {
      path: "facility.json",
      sha256: await computeSha256Hex(badJsonBytes),
      size_bytes: badJsonBytes.byteLength,
    };
    badJsonFiles.set(MANIFEST_URL, utf8Bytes(badJsonManifest));
    badJsonFiles.set(
      "https://hospital-cdn.example.test/bundles/ver_0001/facility.json",
      badJsonBytes
    );
    const badJsonProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(badJsonFiles),
    });
    await expect(
      badJsonProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "INVALID_JSON" });

    // Valid JSON primitive/string root is also rejected as INVALID_JSON (not SCHEMA_VERSION_MISMATCH).
    const nonObjFiles = new Map(files);
    const nonObjBytes = utf8Bytes("not-an-object");
    const nonObjManifest = structuredClone(manifest);
    nonObjManifest.files.facility = {
      path: "facility.json",
      sha256: await computeSha256Hex(nonObjBytes),
      size_bytes: nonObjBytes.byteLength,
    };
    nonObjFiles.set(MANIFEST_URL, utf8Bytes(nonObjManifest));
    nonObjFiles.set(
      "https://hospital-cdn.example.test/bundles/ver_0001/facility.json",
      nonObjBytes
    );
    const nonObjProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(nonObjFiles),
    });
    await expect(
      nonObjProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "INVALID_JSON" });

    // Valid JSON object with unsupported schema_version produces SCHEMA_VERSION_MISMATCH.
    const badSchemaFac = structuredClone(mockFacility) as Record<string, unknown>;
    badSchemaFac.schema_version = "2.0.0";
    const badSchemaBundle = await buildSignedBundleFiles({ facility: badSchemaFac });
    const badSchemaProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(badSchemaBundle.files),
    });
    await expect(
      badSchemaProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "SCHEMA_VERSION_MISMATCH" });

    // Duplicate anchor IDs rejected.
    const dupQr = structuredClone(mockQrAnchors);
    dupQr.anchors.push({ ...dupQr.anchors[0], short_code: "DUP-1" });
    const dupBundle = await buildSignedBundleFiles({
      qrAnchors: dupQr as unknown as Record<string, unknown>,
    });
    const dupProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(dupBundle.files),
    });
    await expect(
      dupProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "INTEGRITY_ERROR" });

    // Duplicate short codes rejected.
    const dupScQr = structuredClone(mockQrAnchors);
    dupScQr.anchors.push({ ...dupScQr.anchors[0], id: "qra_dup_sc" });
    const dupScBundle = await buildSignedBundleFiles({
      qrAnchors: dupScQr as unknown as Record<string, unknown>,
    });
    const dupScProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(dupScBundle.files),
    });
    await expect(
      dupScProvider.loadBundle(MANIFEST_URL, "ver_0001")
    ).rejects.toMatchObject({ code: "INTEGRITY_ERROR" });

    // Valid published bundle activates atomically as live_bundle.
    const okProvider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: makeMockFetch(files),
    });
    const loaded = await okProvider.loadBundle(MANIFEST_URL, "ver_0001");
    expect(loaded.sourceMode).toBe("live_bundle");
  });

  it("exposes version_mismatch on failed initial load, preserves valid bundle on failed replacement, and validates all 5 PositionEstimate statuses", async () => {
    const { validateEstimate } = createSchemaValidators();
    const { files } = await buildSignedBundleFiles();
    let monoMs = 1000;
    let utcMs = 1734847200000;

    // 1. Initial failed load -> version_mismatch, zero mock fallback.
    const badAdapter = new CarePathIntegrationAdapter({
      bundleProvider: new HttpBundleProvider({
        clientVersion: "1.0.0",
        fetchImpl: makeMockFetch(files, MANIFEST_URL),
      }),
      positioningPipeline: new PositioningPipeline({
        nowMonotonicMs: () => monoMs,
        nowUtcMs: () => utcMs,
      }),
      headingPipeline: new HeadingPipeline(),
    });
    await expect(badAdapter.setActiveBundle(MANIFEST_URL, "ver_0001")).rejects.toThrow(
      BundleIntegrationError
    );
    expect(badAdapter.getActiveSourceMode()).toBe("none");
    const mismatchEst = badAdapter.getCurrentEstimate()!;
    expect(mismatchEst.status).toBe("version_mismatch");
    expect(validateEstimate(mismatchEst)).toBe(true);
    badAdapter.dispose();

    // 2. Healthy adapter with live_bundle.
    let shouldFailReplace = false;
    const baseFetch = makeMockFetch(files);
    const provider = new HttpBundleProvider({
      clientVersion: "1.0.0",
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (shouldFailReplace) return new Response("boom", { status: 503 });
        return baseFetch(input, init);
      }) as typeof fetch,
    });
    const heading = new HeadingPipeline();
    const positioning = new PositioningPipeline({
      nowMonotonicMs: () => monoMs,
      nowUtcMs: () => utcMs,
    });
    const adapter = new CarePathIntegrationAdapter({
      bundleProvider: provider,
      positioningPipeline: positioning,
      headingPipeline: heading,
    });

    const received: PositionEstimate[] = [];
    const unsub = adapter.subscribe((est) => {
      received.push(est);
      expect(validateEstimate(est)).toBe(true);
    });

    // Initial state is "lost".
    expect(adapter.getCurrentEstimate()?.status).toBe("lost");

    await adapter.setActiveBundle(MANIFEST_URL, "ver_0001");
    expect(adapter.getActiveSourceMode()).toBe("live_bundle");

    // Failed replacement preserves compatible previous active bundle!
    shouldFailReplace = true;
    await expect(adapter.setActiveBundle(MANIFEST_URL, "ver_0002")).rejects.toThrow(
      BundleIntegrationError
    );
    expect(adapter.getActiveSourceMode()).toBe("live_bundle");
    expect(adapter.getDiagnostics().activeBundleVersionId).toBe("ver_0001");

    // Host anchor notification (origin must be "host_notification").
    positioning.updateContext({
      sensorHealth: "active",
      heading: heading.getSnapshot(),
    });
    adapter.notifyAnchorScanned("qra_001");
    expect(adapter.getDiagnostics().lastAnchorNotificationResult?.applied).toBe(true);
    expect(adapter.getDiagnostics().qrDiagnostics.lastScanOrigin).toBe(
      "host_notification"
    );
    const trackingEst = adapter.getCurrentEstimate()!;
    expect(trackingEst.status).toBe("tracking");
    expect(trackingEst.source).toBe("qr_anchor");
    expect(facilityToThree(trackingEst.x!, trackingEst.y!, trackingEst.z_m!)).toEqual([
      5.0, 0.0, -0.5,
    ]);

    // Unknown and invalid host notifications fail safely without mutating pose.
    adapter.notifyAnchorScanned("qra_unknown");
    expect(adapter.getCurrentEstimate()?.last_anchor_id).toBe("qra_001");
    adapter.notifyAnchorScanned("!");
    expect(adapter.getCurrentEstimate()?.last_anchor_id).toBe("qra_001");

    // Cross-floor transition emits valid "floor_transition".
    monoMs += 5000;
    utcMs += 5000;
    adapter.notifyAnchorScanned("qra_003");
    expect(received.some((e) => e.status === "floor_transition")).toBe(true);
    expect(adapter.getCurrentEstimate()?.floor_id).toBe("flr_main_01");

    // Elapsed time > 90 s triggers "low_confidence".
    monoMs += 95000;
    utcMs += 95000;
    positioning.updateContext({
      sensorHealth: "active",
      heading: heading.getSnapshot(),
    });
    expect(adapter.getCurrentEstimate()?.status).toBe("low_confidence");

    // Monotonic sequence check across all emitted estimates.
    for (let i = 1; i < received.length; i++) {
      expect(received[i].sequence!).toBeGreaterThan(received[i - 1].sequence!);
    }

    // Unsubscribe and dispose stop future callbacks.
    const countBeforeUnsub = received.length;
    unsub();
    adapter.dispose();
    monoMs += 5000;
    utcMs += 5000;
    adapter.notifyAnchorScanned("qra_002");
    expect(received.length).toBe(countBeforeUnsub);
    expect(adapter.getDiagnostics().disposed).toBe(true);
  });
});
