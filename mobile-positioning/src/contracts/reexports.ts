/**
 * Single re-export boundary for CarePath canonical contracts (v1.0.0).
 * Downstream modules inside mobile-positioning/ must import contract types
 * and helpers from here — never fork or redefine schemas locally.
 */
export {
  SCHEMA_VERSION,
  applyCoordinateTransform,
  facilityToThree,
  trueHeadingToFacility,
  visitorHeadingFromQrAnchor,
  type AccessibilityAttrs,
  type Bounds2D,
  type Building,
  type BundleFileEntry,
  type BundleManifest,
  type CoordinateTransform,
  type FacilityModel,
  type Floor,
  type GeoReference,
  type NavEdge,
  type NavEdgeMode,
  type NavNode,
  type NavNodeKind,
  type NavigationGraph,
  type Opening,
  type POI,
  type Point2D,
  type Polygon2D,
  type PositionEstimate,
  type PositionSource,
  type PositioningAdapter,
  type QrAnchor,
  type QrAnchorCollection,
  type Ring2D,
  type SearchIndex,
  type SearchIndexEntry,
  type Space,
  type VerticalConnector,
  type VerticalConnectorStop,
  type Wall,
} from "@contracts";

/**
 * Normalize an angle in degrees strictly into the contract's half-open [0, 360)
 * range. Guards against JavaScript floating-point wraparound where tiny negative
 * inputs like -1e-17 produce 360 after `((deg % 360) + 360) % 360`.
 */
export function normalizeHeadingDeg(deg: number): number {
  if (!Number.isFinite(deg)) {
    throw new RangeError(`Heading must be a finite number, received ${deg}`);
  }
  const normalized = ((deg % 360) + 360) % 360;
  return normalized >= 360 ? 0 : normalized;
}

/**
 * Convert a magnetic compass heading (deg CW from Magnetic North) to CarePath
 * Facility heading (deg CW from Facility +Y) using building calibration fields
 * from `contracts/README.md`:
 *   true_heading_deg = (magnetic_heading_deg + magnetic_declination_deg + 360) % 360
 *   facility_heading_deg = (true_heading_deg - true_north_offset_deg + 360) % 360
 */
export function magneticHeadingToFacility(
  magneticHeadingDeg: number,
  magneticDeclinationDeg: number,
  trueNorthOffsetDeg: number
): number {
  const trueHeading = normalizeHeadingDeg(magneticHeadingDeg + magneticDeclinationDeg);
  return normalizeHeadingDeg(trueHeading - trueNorthOffsetDeg);
}
