import brokenQrNode from "@fixtures/mock-hospital/invalid/broken_qr_node.json";
import { describe, expect, it } from "vitest";
import type { QrAnchorCollection } from "../../src/contracts/reexports.ts";
import {
  MOCK_MANIFEST_URL,
  MockBundleProvider,
} from "../../src/qr/MockBundleProvider.ts";
import {
  QRAnchorResolver,
  parseRawQrString,
} from "../../src/qr/QRAnchorResolver.ts";
import type { LoadedFacilityBundle } from "../../src/types/bundle.ts";

async function createLoadedMock(): Promise<{
  provider: MockBundleProvider;
  resolver: QRAnchorResolver;
  bundle: LoadedFacilityBundle;
}> {
  const provider = new MockBundleProvider();
  const bundle = await provider.loadBundle(MOCK_MANIFEST_URL);
  const resolver = new QRAnchorResolver(provider);
  return { provider, resolver, bundle };
}

describe("QRAnchorResolver & parseRawQrString (mock_fixture)", () => {
  it("resolves valid fixture anchors qra_001, qra_002, and qra_003", async () => {
    const { resolver, bundle } = await createLoadedMock();
    for (const anchor of bundle.qrAnchors.anchors) {
      const res = resolver.resolveRaw(
        JSON.stringify(anchor.qr_payload),
        "mock_fixture"
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.resolved.anchor.id).toBe(anchor.id);
        expect(res.resolved.sourceMode).toBe("mock_fixture");
        expect(res.resolved.warnings).toHaveLength(0);
      }
    }
    const q1 = resolver.resolveRaw(
      JSON.stringify(bundle.qrAnchors.anchors[0].qr_payload),
      "mock_fixture"
    );
    expect(q1.ok && q1.resolved.nominalVisitorHeadingDeg).toBe(0);
  });

  it("accepts older qr_payload.ver minting version with warning when immutable qra exists", async () => {
    const { resolver } = await createLoadedMock();
    const res = resolver.resolveRaw(
      JSON.stringify({
        v: 1,
        fac: "fac_citygen_01",
        ver: "ver_0000_old",
        qra: "qra_001",
      }),
      "physical_camera"
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.resolved.mintedVersionMismatch).toBe(true);
      expect(res.resolved.warnings.length).toBeGreaterThan(0);
    }
  });

  it("accepts exact registered qr_url and rejects unknown URLs", async () => {
    const { resolver, bundle } = await createLoadedMock();
    const validUrl = bundle.qrAnchors.anchors[0].qr_url;
    const okRes = resolver.resolveRaw(validUrl, "physical_camera");
    expect(okRes.ok).toBe(true);

    const unknownUrl = resolver.resolveRaw(
      "https://evil.example.com/v/citygen/a/MB-G-ENT",
      "physical_camera"
    );
    expect(unknownUrl.ok).toBe(false);
    if (!unknownUrl.ok) {
      expect(unknownUrl.code).toBe("UNKNOWN_ANCHOR");
    }
  });

  it("rejects malformed JSON, unexpected keys, unsupported v, wrong fac, and unknown qra", async () => {
    const { resolver } = await createLoadedMock();
    expect(parseRawQrString("{not json").ok).toBe(false);
    expect(
      parseRawQrString(
        JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_001", extra: true })
      ).ok
    ).toBe(false);
    expect(
      parseRawQrString(
        JSON.stringify({ v: 2, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_001" })
      ).ok
    ).toBe(false);

    const wrongFac = resolver.resolveRaw(
      JSON.stringify({ v: 1, fac: "fac_other_99", ver: "ver_0001", qra: "qra_001" })
    );
    expect(!wrongFac.ok && wrongFac.code).toBe("FACILITY_MISMATCH");

    const unknown = resolver.resolveRaw(
      JSON.stringify({ v: 1, fac: "fac_citygen_01", ver: "ver_0001", qra: "qra_missing" })
    );
    expect(!unknown.ok && unknown.code).toBe("UNKNOWN_ANCHOR");
  });

  it("rejects broken NavNode fixture, unverified anchors, duplicate IDs/short_codes, and coordinate/floor mismatches", async () => {
    const { bundle } = await createLoadedMock();

    // 1. Broken NavNode fixture (nd_does_not_exist)
    const brokenBundle: LoadedFacilityBundle = {
      ...bundle,
      qrAnchors: structuredClone(brokenQrNode) as QrAnchorCollection,
    };
    const brokenRes = new QRAnchorResolver(
      await (async () => {
        const p = new MockBundleProvider(brokenBundle);
        await p.loadBundle(MOCK_MANIFEST_URL);
        return p;
      })()
    ).resolveRaw(JSON.stringify(brokenQrNode.anchors[0].qr_payload));
    expect(!brokenRes.ok && brokenRes.code).toBe("INVALID_ANCHOR_REF");

    // 2. Unverified anchor
    const unverified = structuredClone(bundle);
    unverified.qrAnchors.anchors[0].verified = false;
    const unvProv = new MockBundleProvider(unverified);
    await unvProv.loadBundle(MOCK_MANIFEST_URL);
    const unvRes = new QRAnchorResolver(unvProv).resolveRaw(
      JSON.stringify(unverified.qrAnchors.anchors[0].qr_payload)
    );
    expect(!unvRes.ok && unvRes.code).toBe("UNVERIFIED_ANCHOR");

    // 3. Duplicate anchor id
    const dupId = structuredClone(bundle);
    dupId.qrAnchors.anchors.push({ ...dupId.qrAnchors.anchors[0], short_code: "DUP-CODE" });
    const dupIdProv = new MockBundleProvider(dupId);
    await dupIdProv.loadBundle(MOCK_MANIFEST_URL);
    const dupIdRes = new QRAnchorResolver(dupIdProv).resolveRaw(
      JSON.stringify(dupId.qrAnchors.anchors[0].qr_payload)
    );
    expect(!dupIdRes.ok && dupIdRes.code).toBe("DUPLICATE_ANCHOR_ID");

    // 4. Duplicate short_code
    const dupSc = structuredClone(bundle);
    dupSc.qrAnchors.anchors.push({ ...dupSc.qrAnchors.anchors[0], id: "qra_dup" });
    const dupScProv = new MockBundleProvider(dupSc);
    await dupScProv.loadBundle(MOCK_MANIFEST_URL);
    const dupScRes = new QRAnchorResolver(dupScProv).resolveRaw(
      JSON.stringify(dupSc.qrAnchors.anchors[0].qr_payload)
    );
    expect(!dupScRes.ok && dupScRes.code).toBe("DUPLICATE_SHORT_CODE");

    // 5. Coordinate mismatch vs NavNode (> 1e-3 m)
    const badCoord = structuredClone(bundle);
    badCoord.qrAnchors.anchors[0].position.x += 0.25;
    const coordProv = new MockBundleProvider(badCoord);
    await coordProv.loadBundle(MOCK_MANIFEST_URL);
    const coordRes = new QRAnchorResolver(coordProv).resolveRaw(
      JSON.stringify(badCoord.qrAnchors.anchors[0].qr_payload)
    );
    expect(!coordRes.ok && coordRes.code).toBe("COORDINATE_MISMATCH");

    // 6. Building/floor mismatch vs NavNode
    const badFloor = structuredClone(bundle);
    badFloor.qrAnchors.anchors[0].floor_id = "flr_main_01";
    const floorProv = new MockBundleProvider(badFloor);
    await floorProv.loadBundle(MOCK_MANIFEST_URL);
    const floorRes = new QRAnchorResolver(floorProv).resolveRaw(
      JSON.stringify(badFloor.qrAnchors.anchors[0].qr_payload)
    );
    expect(!floorRes.ok && floorRes.code).toBe("INVALID_ANCHOR_REF");
  });
});
