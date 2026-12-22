import type {
  BundleManifest,
  FacilityModel,
  NavigationGraph,
  QrAnchorCollection,
  SearchIndex,
} from "../contracts/reexports.ts";

export interface LoadedFacilityBundle {
  manifest: BundleManifest;
  facility: FacilityModel;
  navGraph: NavigationGraph;
  qrAnchors: QrAnchorCollection;
  searchIndex: SearchIndex;
  sourceMode: "mock_fixture" | "live_bundle";
}

/**
 * Port separating bundle/anchor resolution from the rest of the positioning
 * engine. Phase 5 will implement `MockBundleProvider` against
 * `fixtures/mock-hospital/valid/` and Phase 6 adds `HttpBundleProvider`.
 */
export interface BundleProvider {
  loadBundle(manifestUrl: string, expectedVersionId?: string): Promise<LoadedFacilityBundle>;
  getActiveBundle(): LoadedFacilityBundle | null;
}
