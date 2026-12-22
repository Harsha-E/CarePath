import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { BundleManifest, PositionEstimate } from "../../contracts/ts/index.ts";
import {
  AnchorResolver,
  CarePathError,
  CarePathPositioningAdapter,
  type BundleTransport,
  assertSafeBundleRelativePath,
  assertValidPositionEstimate,
  getCarePathClientVersion,
  loadVerifiedBundle,
  parseQrScan,
  sha256Hex,
} from "./index.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..", "..");
const VALID_BUNDLE_DIR = path.join(ROOT, "fixtures", "mock-hospital", "valid");
const VALID_MANIFEST_PATH = path.join(VALID_BUNDLE_DIR, "manifest.json");
const CONTRACTS_V1_DIR = path.join(ROOT, "contracts", "v1");

function createPositionEstimateValidator() {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  const commonSchema = JSON.parse(
    fs.readFileSync(path.join(CONTRACTS_V1_DIR, "common.schema.json"), "utf-8")
  );
  const posSchema = JSON.parse(
    fs.readFileSync(path.join(CONTRACTS_V1_DIR, "position_estimate.schema.json"), "utf-8")
  );
  ajv.addSchema(commonSchema);
  return ajv.compile<PositionEstimate>(posSchema);
}

const validateEstimateSchema = createPositionEstimateValidator();

function assertSchemaValid(estimate: PositionEstimate): void {
  const ok = validateEstimateSchema(estimate);
  assert.equal(
    ok,
    true,
    `PositionEstimate failed schema validation: ${JSON.stringify(validateEstimateSchema.errors)}`
  );
}

function makeInMemoryTransport(overrides: Record<string, Uint8Array> = {}): BundleTransport {
  const defaults = new Map<string, Uint8Array>();
  for (const name of [
    "manifest.json",
    "facility.json",
    "nav_graph.json",
    "qr_anchors.json",
    "search_index.json",
  ]) {
    defaults.set(name, fs.readFileSync(path.join(VALID_BUNDLE_DIR, name)));
  }
  return {
    async readBytes(relPath: string): Promise<Uint8Array> {
      if (relPath in overrides) return overrides[relPath];
      const hit = defaults.get(relPath);
      if (!hit) {
        throw new CarePathError("BUNDLE_FETCH_FAILED", `Missing file ${relPath}`);
      }
      return hit;
    },
  };
}

function makeSignedManifest(
  files: Record<"facility" | "nav_graph" | "qr_anchors" | "search_index", Uint8Array>,
  patch: Partial<BundleManifest> = {}
): Uint8Array {
  const base = JSON.parse(
    fs.readFileSync(VALID_MANIFEST_PATH, "utf-8")
  ) as BundleManifest;
  const manifest: BundleManifest = {
    ...base,
    ...patch,
    files: {
      facility: {
        path: "facility.json",
        sha256: sha256Hex(files.facility),
        size_bytes: files.facility.byteLength,
      },
      nav_graph: {
        path: "nav_graph.json",
        sha256: sha256Hex(files.nav_graph),
        size_bytes: files.nav_graph.byteLength,
      },
      qr_anchors: {
        path: "qr_anchors.json",
        sha256: sha256Hex(files.qr_anchors),
        size_bytes: files.qr_anchors.byteLength,
      },
      search_index: {
        path: "search_index.json",
        sha256: sha256Hex(files.search_index),
        size_bytes: files.search_index.byteLength,
      },
    },
  };
  return Buffer.from(JSON.stringify(manifest), "utf-8");
}

function assertCarePathError(fn: () => unknown, expectedCode: string): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof CarePathError, `Expected CarePathError, got ${String(err)}`);
    assert.equal(err.code, expectedCode);
    return true;
  });
}

async function assertCarePathErrorAsync(
  fn: () => Promise<unknown>,
  expectedCode: string
): Promise<void> {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(err instanceof CarePathError, `Expected CarePathError, got ${String(err)}`);
    assert.equal(err.code, expectedCode);
    return true;
  });
}

describe("CP-1 Bundle Consumer & Version Compatibility", () => {
  it("derives clientVersion from root package.json (not hardcoded)", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8")) as {
      version: string;
    };
    assert.equal(getCarePathClientVersion(), pkg.version);
  });

  it("rejects valid mock-hospital bundle when derived clientVersion < min_client_version", async () => {
    const derived = getCarePathClientVersion();
    assert.equal(derived, "0.1.0");
    await assertCarePathErrorAsync(
      () => loadVerifiedBundle(VALID_MANIFEST_PATH),
      "CLIENT_VERSION_TOO_OLD"
    );
  });

  it("loads and verifies mock-hospital bundle with compatible clientVersion", async () => {
    const bundle = await loadVerifiedBundle(VALID_MANIFEST_PATH, { clientVersion: "1.0.0" });
    assert.equal(bundle.manifest.facility_id, "fac_citygen_01");
    assert.equal(bundle.manifest.version_id, "ver_0001");
    assert.equal(bundle.qrAnchors.anchors.length, 3);
  });

  it("rejects tampered bytes with HASH_MISMATCH", async () => {
    const orig = fs.readFileSync(path.join(VALID_BUNDLE_DIR, "qr_anchors.json"));
    const tampered = Buffer.from(orig);
    tampered[tampered.length - 2] = tampered[tampered.length - 2] === 0x20 ? 0x0a : 0x20;
    await assertCarePathErrorAsync(
      () =>
        loadVerifiedBundle(VALID_MANIFEST_PATH, {
          clientVersion: "1.0.0",
          transport: makeInMemoryTransport({ "qr_anchors.json": tampered }),
        }),
      "HASH_MISMATCH"
    );
  });

  it("rejects truncated/expanded bytes with SIZE_MISMATCH", async () => {
    const orig = fs.readFileSync(path.join(VALID_BUNDLE_DIR, "facility.json"));
    const expanded = Buffer.concat([orig, Buffer.from(" ")]);
    await assertCarePathErrorAsync(
      () =>
        loadVerifiedBundle(VALID_MANIFEST_PATH, {
          clientVersion: "1.0.0",
          transport: makeInMemoryTransport({ "facility.json": expanded }),
        }),
      "SIZE_MISMATCH"
    );
  });

  it("rejects malformed manifest JSON with INVALID_JSON", async () => {
    await assertCarePathErrorAsync(
      () =>
        loadVerifiedBundle(VALID_MANIFEST_PATH, {
          clientVersion: "1.0.0",
          transport: makeInMemoryTransport({ "manifest.json": Buffer.from("{bad json") }),
        }),
      "INVALID_JSON"
    );
  });

  it("rejects unsupported schema_version major with SCHEMA_VERSION_UNSUPPORTED", async () => {
    const files = {
      facility: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "facility.json")),
      nav_graph: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "nav_graph.json")),
      qr_anchors: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "qr_anchors.json")),
      search_index: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "search_index.json")),
    };
    const manifest = makeSignedManifest(files, { schema_version: "2.0.0" as "1.0.0" });
    await assertCarePathErrorAsync(
      () =>
        loadVerifiedBundle(VALID_MANIFEST_PATH, {
          clientVersion: "1.0.0",
          transport: makeInMemoryTransport({ "manifest.json": manifest }),
        }),
      "SCHEMA_VERSION_UNSUPPORTED"
    );
  });

  it("rejects cross-file version_id mismatch with BUNDLE_IDENTITY_MISMATCH", async () => {
    const facilityObj = JSON.parse(
      fs.readFileSync(path.join(VALID_BUNDLE_DIR, "facility.json"), "utf-8")
    );
    facilityObj.version_id = "ver_9999";
    const files = {
      facility: Buffer.from(JSON.stringify(facilityObj)),
      nav_graph: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "nav_graph.json")),
      qr_anchors: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "qr_anchors.json")),
      search_index: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "search_index.json")),
    };
    const manifest = makeSignedManifest(files);
    await assertCarePathErrorAsync(
      () =>
        loadVerifiedBundle(VALID_MANIFEST_PATH, {
          clientVersion: "1.0.0",
          transport: makeInMemoryTransport({
            "manifest.json": manifest,
            "facility.json": files.facility,
          }),
        }),
      "BUNDLE_IDENTITY_MISMATCH"
    );
  });

  it("blocks path traversal and absolute paths", () => {
    assertCarePathError(() => assertSafeBundleRelativePath("../secret.json"), "PATH_TRAVERSAL_BLOCKED");
    assertCarePathError(() => assertSafeBundleRelativePath("/etc/passwd"), "PATH_TRAVERSAL_BLOCKED");
    assertCarePathError(() => assertSafeBundleRelativePath("a\\..\\b.json"), "PATH_TRAVERSAL_BLOCKED");
  });

  it("fails with BUNDLE_FETCH_FAILED when a required file is missing", async () => {
    await assertCarePathErrorAsync(
      () =>
        loadVerifiedBundle(VALID_MANIFEST_PATH, {
          clientVersion: "1.0.0",
          transport: {
            async readBytes(rel) {
              if (rel === "manifest.json") {
                return fs.readFileSync(VALID_MANIFEST_PATH);
              }
              throw new CarePathError("BUNDLE_FETCH_FAILED", `Missing ${rel}`);
            },
          },
        }),
      "BUNDLE_FETCH_FAILED"
    );
  });
});

describe("CP-1 QR Parsing & Anchor Relocalization", () => {
  it("parses valid JSON payload and deep-link URL", () => {
    const p = parseQrScan(
      JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_001" })
    );
    assert.deepEqual(p, {
      kind: "payload",
      v: 1,
      fac: "fac_citygen_01",
      ver: "ver_0001",
      qra: "qra_001",
    });

    const u = parseQrScan("https://map.example.com/v/citygen/a/MB-G-ENT");
    assert.equal(u.kind, "url");
    if (u.kind === "url") assert.equal(u.shortCode, "MB-G-ENT");
  });

  it("rejects malformed, extra-field, unsupported-version, and bad-URL QR strings", () => {
    assertCarePathError(() => parseQrScan(""), "QR_PAYLOAD_INVALID");
    assertCarePathError(() => parseQrScan("{not-json"), "QR_PAYLOAD_INVALID");
    assertCarePathError(
      () => parseQrScan(JSON.stringify({ v: 1, fac: "a", ver: "b", qra: "c", extra: 1 })),
      "QR_PAYLOAD_INVALID"
    );
    assertCarePathError(
      () => parseQrScan(JSON.stringify({ v: 2, fac: "a", ver: "b", qra: "c" })),
      "QR_VERSION_UNSUPPORTED"
    );
    assertCarePathError(() => parseQrScan("ftp://map.example.com/a/MB-G-ENT"), "QR_PAYLOAD_INVALID");
    assertCarePathError(() => parseQrScan("https://map.example.com/no-anchor"), "QR_PAYLOAD_INVALID");
  });

  it("emits schema-valid tracking estimate for verified JSON payload and URL scans", async () => {
    const adapter = new CarePathPositioningAdapter({ clientVersion: "1.0.0" });
    const received: PositionEstimate[] = [];
    adapter.subscribe((est) => received.push(est));

    await adapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");

    const est1 = adapter.handleQrScan(
      JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_001" })
    );
    assertSchemaValid(est1);
    assert.equal(est1.status, "tracking");
    assert.equal(est1.source, "qr_anchor");
    assert.equal(est1.x, 5.0);
    assert.equal(est1.y, 0.5);
    assert.equal(est1.heading_deg, 0.0); // facing_heading_deg 180 + 180 = 0
    assert.equal(est1.sequence, 0);

    const est2 = adapter.handleQrScan("https://map.example.com/v/citygen/a/MB-L1-ELEVA");
    assertSchemaValid(est2);
    assert.equal(est2.floor_id, "flr_main_01");
    assert.equal(est2.heading_deg, 180.0); // facing_heading_deg 0 + 180 = 180
    assert.equal(est2.sequence, 1);

    assert.equal(received.length, 2);
  });

  it("emits version_mismatch with nulled coordinates for stale QR version", async () => {
    const adapter = new CarePathPositioningAdapter({ clientVersion: "1.0.0" });
    await adapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");

    const est = adapter.handleQrScan(
      JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0000", qra: "qra_001" })
    );
    assertSchemaValid(est);
    assert.equal(est.status, "version_mismatch");
    assert.equal(est.x, null);
    assert.equal(est.y, null);
    assert.equal(est.heading_deg, null);
    assert.equal(est.confidence, 0);
  });

  it("rejects mismatched facility, unknown anchor, unverified anchor, and inactive adapter", async () => {
    const adapter = new CarePathPositioningAdapter({ clientVersion: "1.0.0" });
    assertCarePathError(() => adapter.notifyAnchorScanned("qra_001"), "NO_ACTIVE_BUNDLE");

    await adapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");
    assertCarePathError(
      () =>
        adapter.handleQrScan(
          JSON.stringify({ v: 1, fac: "fac_other", ver: "ver_0001", qra: "qra_001" })
        ),
      "FACILITY_MISMATCH"
    );
    assertCarePathError(
      () =>
        adapter.handleQrScan(
          JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_unknown" })
        ),
      "ANCHOR_NOT_FOUND"
    );

    const qrObj = JSON.parse(
      fs.readFileSync(path.join(VALID_BUNDLE_DIR, "qr_anchors.json"), "utf-8")
    );
    qrObj.anchors[0].verified = false;
    const files = {
      facility: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "facility.json")),
      nav_graph: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "nav_graph.json")),
      qr_anchors: Buffer.from(JSON.stringify(qrObj)),
      search_index: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "search_index.json")),
    };
    const manifest = makeSignedManifest(files);
    const unverifiedAdapter = new CarePathPositioningAdapter({
      clientVersion: "1.0.0",
      transport: makeInMemoryTransport({
        "manifest.json": manifest,
        "qr_anchors.json": files.qr_anchors,
      }),
    });
    await unverifiedAdapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");
    assertCarePathError(() => unverifiedAdapter.notifyAnchorScanned("qra_001"), "ANCHOR_UNVERIFIED");
  });

  it("keeps trueNorthOffsetVerified false and trueNorthOffsetDeg null when north_offset_verified is false, while preserving QR facility heading", async () => {
    const facilityObj = JSON.parse(
      fs.readFileSync(path.join(VALID_BUNDLE_DIR, "facility.json"), "utf-8")
    );
    facilityObj.buildings[0].north_offset_verified = false;
    const files = {
      facility: Buffer.from(JSON.stringify(facilityObj)),
      nav_graph: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "nav_graph.json")),
      qr_anchors: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "qr_anchors.json")),
      search_index: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "search_index.json")),
    };
    const manifest = makeSignedManifest(files);
    const transport = makeInMemoryTransport({
      "manifest.json": manifest,
      "facility.json": files.facility,
    });
    const bundle = await loadVerifiedBundle(VALID_MANIFEST_PATH, {
      clientVersion: "1.0.0",
      transport,
    });
    const resolver = new AnchorResolver(bundle);
    const resolved = resolver.resolveAnchorId("qra_001");
    assert.equal(resolved.trueNorthOffsetVerified, false);
    assert.equal(resolved.trueNorthOffsetDeg, null);

    const adapter = new CarePathPositioningAdapter({
      clientVersion: "1.0.0",
      transport,
    });
    await adapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");

    const est = adapter.handleQrScan(
      JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_001" })
    );
    assertSchemaValid(est);
    assert.equal(est.status, "tracking");
    assert.equal(est.heading_reference, "facility");
    assert.equal(est.heading_deg, 0.0);
    assert.equal(est.heading_accuracy_deg, 10);
    assert.equal(est.confidence, 1.0);
  });

  it("exposes trueNorthOffsetVerified true and trueNorthOffsetDeg when verified in bundle", async () => {
    const bundle = await loadVerifiedBundle(VALID_MANIFEST_PATH, { clientVersion: "1.0.0" });
    const resolver = new AnchorResolver(bundle);
    const resolved = resolver.resolveAnchorId("qra_001");
    assert.equal(resolved.trueNorthOffsetVerified, true);
    assert.equal(resolved.trueNorthOffsetDeg, 18.5);
  });

  it("rejects anchor whose nav_node_id is missing from nav_graph", async () => {
    const qrObj = JSON.parse(
      fs.readFileSync(path.join(VALID_BUNDLE_DIR, "qr_anchors.json"), "utf-8")
    );
    qrObj.anchors[0].nav_node_id = "nd_does_not_exist";
    const files = {
      facility: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "facility.json")),
      nav_graph: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "nav_graph.json")),
      qr_anchors: Buffer.from(JSON.stringify(qrObj)),
      search_index: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "search_index.json")),
    };
    const manifest = makeSignedManifest(files);
    const adapter = new CarePathPositioningAdapter({
      clientVersion: "1.0.0",
      transport: makeInMemoryTransport({
        "manifest.json": manifest,
        "qr_anchors.json": files.qr_anchors,
      }),
    });
    await adapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");
    assertCarePathError(() => adapter.notifyAnchorScanned("qra_001"), "ANCHOR_NODE_MISSING");
  });

  it("emits schema-valid lost estimate", async () => {
    const adapter = new CarePathPositioningAdapter({ clientVersion: "1.0.0" });
    await adapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");
    const lost = adapter.emitLost();
    assertSchemaValid(lost);
    assert.equal(lost.status, "lost");
    assert.equal(lost.source, "unknown");
    assert.equal(lost.x, null);
    assert.equal(lost.y, null);
  });

  it("handles missing north_offset_verified (undefined) safely without defaulting to true, while preserving QR facility heading", async () => {
    const facilityObj = JSON.parse(
      fs.readFileSync(path.join(VALID_BUNDLE_DIR, "facility.json"), "utf-8")
    );
    delete facilityObj.buildings[0].north_offset_verified;
    delete facilityObj.buildings[0].true_north_offset_deg;
    const files = {
      facility: Buffer.from(JSON.stringify(facilityObj)),
      nav_graph: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "nav_graph.json")),
      qr_anchors: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "qr_anchors.json")),
      search_index: fs.readFileSync(path.join(VALID_BUNDLE_DIR, "search_index.json")),
    };
    const manifest = makeSignedManifest(files);
    const transport = makeInMemoryTransport({
      "manifest.json": manifest,
      "facility.json": files.facility,
    });
    const bundle = await loadVerifiedBundle(VALID_MANIFEST_PATH, {
      clientVersion: "1.0.0",
      transport,
    });
    const resolved = new AnchorResolver(bundle).resolveAnchorId("qra_001");
    assert.equal(resolved.trueNorthOffsetVerified, false);
    assert.equal(resolved.trueNorthOffsetDeg, null);

    const adapter = new CarePathPositioningAdapter({
      clientVersion: "1.0.0",
      transport,
    });
    await adapter.setActiveBundle(VALID_MANIFEST_PATH, "ver_0001");
    const est = adapter.handleQrScan(
      JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_001" })
    );
    assertSchemaValid(est);
    assert.equal(est.status, "tracking");
    assert.equal(est.heading_reference, "facility");
    assert.equal(est.heading_deg, 0.0);
    assert.equal(est.heading_accuracy_deg, 10);
    assert.equal(est.confidence, 1.0);
  });

  it("rejects invalid PositionEstimate values via assertValidPositionEstimate", () => {
    const base: PositionEstimate = {
      schema_version: "1.0.0",
      facility_id: "fac_citygen_01",
      version_id: "ver_0001",
      building_id: "bld_main",
      floor_id: "flr_main_00",
      x: 5.0,
      y: 0.5,
      z_m: 0.0,
      heading_deg: 0.0,
      heading_reference: "facility",
      accuracy_radius_m: 0.5,
      heading_accuracy_deg: 10,
      confidence: 1.0,
      source: "qr_anchor",
      last_anchor_id: "qra_001",
      timestamp_ms: Date.now(),
      status: "tracking",
    };

    assert.equal(assertValidPositionEstimate(base), base);
    assertCarePathError(
      () => assertValidPositionEstimate({ ...base, confidence: 1.5 }),
      "INVALID_POSITION_ESTIMATE"
    );
    assertCarePathError(
      () => assertValidPositionEstimate({ ...base, heading_deg: 360 }),
      "INVALID_POSITION_ESTIMATE"
    );
    assertCarePathError(
      () => assertValidPositionEstimate({ ...base, x: null }),
      "INVALID_POSITION_ESTIMATE"
    );
    assertCarePathError(
      () =>
        assertValidPositionEstimate({
          ...base,
          source: "invalid_source" as PositionEstimate["source"],
        }),
      "INVALID_POSITION_ESTIMATE"
    );
  });
});
