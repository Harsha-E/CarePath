import mockFacility from "@fixtures/mock-hospital/valid/facility.json";
import mockManifest from "@fixtures/mock-hospital/valid/manifest.json";
import mockNavGraph from "@fixtures/mock-hospital/valid/nav_graph.json";
import mockQrAnchors from "@fixtures/mock-hospital/valid/qr_anchors.json";
import mockSearchIndex from "@fixtures/mock-hospital/valid/search_index.json";
import {
  SCHEMA_VERSION,
  type Building,
  type BundleManifest,
  type CoordinateTransform,
  type FacilityModel,
  type Floor,
  type NavigationGraph,
  type Opening,
  type POI,
  type Point2D,
  type Polygon2D,
  type QrAnchor,
  type QrAnchorCollection,
  type Ring2D,
  type SearchIndex,
  type Space,
  type VerticalConnector,
  type Wall,
} from "../contracts/reexports.ts";
import type { BundleProvider, LoadedFacilityBundle } from "../types/bundle.ts";

export const MOCK_MANIFEST_URL = "mock://fixtures/mock-hospital/valid/manifest.json";

function toPoint2D(raw: ReadonlyArray<number>, label: string): Point2D {
  if (
    raw.length !== 2 ||
    !Number.isFinite(raw[0]) ||
    !Number.isFinite(raw[1])
  ) {
    throw new TypeError(`Invalid Point2D in mock fixture at ${label}.`);
  }
  return [raw[0], raw[1]];
}

function toRing2D(raw: ReadonlyArray<ReadonlyArray<number>>, label: string): Ring2D {
  if (raw.length < 4) {
    throw new TypeError(`Invalid Ring2D (<4 points) in mock fixture at ${label}.`);
  }
  return raw.map((pt, i) => toPoint2D(pt, `${label}[${i}]`));
}

function toPolygon2D(
  raw: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>>>,
  label: string
): Polygon2D {
  if (raw.length < 1) {
    throw new TypeError(`Invalid Polygon2D in mock fixture at ${label}.`);
  }
  return raw.map((ring, i) => toRing2D(ring, `${label}[${i}]`));
}

function toStringPair(raw: ReadonlyArray<string>, label: string): [string, string] {
  if (raw.length !== 2) {
    throw new TypeError(`Invalid 2-element string tuple in mock fixture at ${label}.`);
  }
  return [raw[0], raw[1]];
}

/**
 * Runtime-validated conversion from widened JSON-imported mock facility data
 * (`number[]` / `number[][]`) into strict CarePath tuple types (`Point2D`,
 * `Ring2D`, `Polygon2D`, `[string, string]`).
 *
 * Avoids `as unknown as FacilityModel` casts while preserving fixture values
 * verbatim and leaving the imported fixture untouched.
 */
function parseMockFacility(raw: typeof mockFacility): FacilityModel {
  const cloned = structuredClone(raw);

  const buildings: Building[] = cloned.buildings.map((b) => ({
    ...b,
    floors: b.floors.map((f): Floor => ({
      ...f,
      transform: f.transform as CoordinateTransform,
      walls: f.walls.map((w): Wall => ({
        ...w,
        centerline: w.centerline.map((pt, i) =>
          toPoint2D(pt, `wall.${w.id}.centerline[${i}]`)
        ),
        provenance: {
          ...w.provenance,
          source: w.provenance.source as Wall["provenance"]["source"],
          status: w.provenance.status as Wall["provenance"]["status"],
        },
      })),
      spaces: f.spaces.map((s): Space => ({
        ...s,
        type: s.type as Space["type"],
        polygon: toPolygon2D(s.polygon, `space.${s.id}.polygon`),
        label_point: toPoint2D(s.label_point, `space.${s.id}.label_point`),
        provenance: {
          ...s.provenance,
          source: s.provenance.source as Space["provenance"]["source"],
          status: s.provenance.status as Space["provenance"]["status"],
        },
      })),
      openings: f.openings.map((o): Opening => ({
        ...o,
        kind: o.kind as Opening["kind"],
        center: toPoint2D(o.center, `opening.${o.id}.center`),
        connects_space_ids: toStringPair(
          o.connects_space_ids,
          `opening.${o.id}.connects_space_ids`
        ),
        provenance: {
          ...o.provenance,
          source: o.provenance.source as Opening["provenance"]["source"],
          status: o.provenance.status as Opening["provenance"]["status"],
        },
      })),
      pois: f.pois.map((p): POI => ({
        ...p,
        category: p.category as POI["category"],
        position: toPoint2D(p.position, `poi.${p.id}.position`),
      })),
    })),
  }));

  const verticalConnectors: VerticalConnector[] = cloned.vertical_connectors.map(
    (vc) => ({
      ...vc,
      kind: vc.kind as VerticalConnector["kind"],
    })
  );

  if (cloned.schema_version !== SCHEMA_VERSION) {
    throw new TypeError(
      `Mock facility schema_version '${cloned.schema_version}' != '${SCHEMA_VERSION}'.`
    );
  }

  return {
    ...cloned,
    schema_version: SCHEMA_VERSION,
    status: cloned.status as FacilityModel["status"],
    provenance_sources: cloned.provenance_sources.map((ps) => ({
      ...ps,
      format: ps.format as FacilityModel["provenance_sources"][number]["format"],
    })),
    buildings,
    vertical_connectors: verticalConnectors,
    verification_issues: [],
  };
}

/**
 * Development-only `BundleProvider` backed read-only by the existing shared
 * `fixtures/mock-hospital/valid/` dataset.
 *
 * Always tags returned bundles with `sourceMode: "mock_fixture"`.
 * Never modifies fixture files and must NOT be treated as production hospital data.
 */
export class MockBundleProvider implements BundleProvider {
  private activeBundle: LoadedFacilityBundle | null = null;
  private readonly customBundle: LoadedFacilityBundle | null;

  constructor(overrideBundle?: LoadedFacilityBundle) {
    this.customBundle = overrideBundle ?? null;
  }

  async loadBundle(
    _manifestUrl: string = MOCK_MANIFEST_URL,
    expectedVersionId?: string
  ): Promise<LoadedFacilityBundle> {
    const bundle = this.customBundle ?? this.createDefaultMockBundle();

    if (
      expectedVersionId !== undefined &&
      bundle.manifest.version_id !== expectedVersionId
    ) {
      throw new Error(
        `Mock bundle version mismatch: expected '${expectedVersionId}', got '${bundle.manifest.version_id}'.`
      );
    }

    this.activeBundle = bundle;
    return bundle;
  }

  getActiveBundle(): LoadedFacilityBundle | null {
    return this.activeBundle;
  }

  /** Convenience helper for mock-only QR simulation buttons (reads immutable fixture). */
  getMockAnchors(): ReadonlyArray<QrAnchor> {
    const bundle =
      this.activeBundle ?? this.customBundle ?? this.createDefaultMockBundle();
    return bundle.qrAnchors.anchors;
  }

  private createDefaultMockBundle(): LoadedFacilityBundle {
    return {
      manifest: structuredClone(mockManifest) as BundleManifest,
      facility: parseMockFacility(mockFacility),
      navGraph: structuredClone(mockNavGraph) as NavigationGraph,
      qrAnchors: structuredClone(mockQrAnchors) as QrAnchorCollection,
      searchIndex: structuredClone(mockSearchIndex) as SearchIndex,
      sourceMode: "mock_fixture",
    };
  }
}
