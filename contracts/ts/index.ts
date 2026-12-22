/**
 * Canonical TypeScript Contracts (v1.0.0)
 * Mirrors /contracts/v1/*.schema.json — do not fork or redefine downstream.
 */

export const SCHEMA_VERSION = "1.0.0" as const;

export type Point2D = [number, number];
export type Ring2D = Point2D[];
export type Polygon2D = Ring2D[];

export type VerificationStatus = "unverified" | "verified" | "flagged" | "rejected";
export type ProvenanceSource = "dxf" | "svg" | "pdf_vector" | "raster_cv" | "manual";

export interface Provenance {
  source: ProvenanceSource;
  source_id?: string | null;
  source_layer?: string | null;
  source_ref?: string | null;
  confidence: number;
  status: VerificationStatus;
}

export interface AccessibilityAttrs {
  wheelchair_accessible: boolean;
  stretcher_accessible: boolean;
  verified: boolean;
}

export interface CoordinateTransform {
  source_units: "mm" | "cm" | "m" | "in" | "ft" | "pt" | "px" | "unknown";
  scale_x: number;
  scale_y: number;
  rotation_deg: number;
  translate_x: number;
  translate_y: number;
  calibration_method: "cad_header" | "two_point_manual" | "known_door_ref" | "uncalibrated";
  calibration_verified: boolean;
}

export interface Bounds2D {
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
}

export interface ProvenanceSourceRecord {
  source_id: string;
  filename: string;
  format: "dxf" | "svg" | "pdf_vector" | "pdf_raster" | "png" | "jpg";
  sha256: string;
  uploaded_at: string;
}

export interface Department {
  id: string;
  name: string;
  color_hex: string;
}

export interface Wall {
  id: string;
  centerline: Point2D[];
  thickness_m: number;
  height_m: number;
  is_exterior: boolean;
  provenance: Provenance;
}

export type SpaceType =
  | "room"
  | "corridor"
  | "lobby"
  | "waiting"
  | "elevator_shaft"
  | "stairwell"
  | "ramp"
  | "restroom"
  | "restricted"
  | "outdoor"
  | "service";

export interface Space {
  id: string;
  name: string;
  room_code?: string | null;
  type: SpaceType;
  department_id?: string | null;
  polygon: Polygon2D;
  holes?: Ring2D[];
  label_point: Point2D;
  is_navigable: boolean;
  accessibility: AccessibilityAttrs;
  provenance: Provenance;
}

export type OpeningKind = "door" | "double_door" | "sliding_door" | "archway" | "emergency_exit";

export interface Opening {
  id: string;
  wall_id?: string | null;
  kind: OpeningKind;
  center: Point2D;
  width_m: number;
  angle_deg: number;
  connects_space_ids: [string, string];
  is_automatic: boolean;
  is_locked: boolean;
  staff_only: boolean;
  accessibility: AccessibilityAttrs;
  provenance: Provenance;
}

export interface POI {
  id: string;
  name: string;
  category:
    | "reception"
    | "pharmacy"
    | "imaging"
    | "lab"
    | "restroom"
    | "water"
    | "helpdesk"
    | "opd"
    | "clinic"
    | "entrance"
    | "exit";
  space_id: string;
  position: Point2D;
  nav_node_id: string;
  searchable: boolean;
}

export interface Floor {
  id: string;
  floor_index: number;
  floor_label: string;
  elevation_m: number;
  floor_to_floor_height_m: number;
  bounds_m: Bounds2D;
  transform: CoordinateTransform;
  walls: Wall[];
  spaces: Space[];
  openings: Opening[];
  pois: POI[];
}

export interface GeoReference {
  origin_lat: number;
  origin_lng: number;
  magnetic_declination_deg?: number | null;
}

export interface Building {
  id: string;
  name: string;
  true_north_offset_deg: number;
  north_offset_verified: boolean;
  geo_reference: GeoReference | null;
  floors: Floor[];
}

export interface VerticalConnectorStop {
  floor_id: string;
  space_id: string;
  nav_node_id: string;
}

export interface VerticalConnector {
  id: string;
  name: string;
  kind: "elevator" | "stairs" | "ramp" | "escalator";
  wheelchair_accessible: boolean;
  stretcher_accessible: boolean;
  operational: boolean;
  stops: VerticalConnectorStop[];
  verified: boolean;
}

export interface VerificationIssue {
  id: string;
  severity: "blocking" | "warning" | "info";
  code:
    | "DISCONNECTED_ROOM"
    | "UNVERIFIED_DOOR"
    | "UNLINKED_VERTICAL_CONNECTOR"
    | "UNCALIBRATED_SCALE"
    | "MISSING_ACCESSIBILITY"
    | "UNVERIFIED_QR_ANCHOR"
    | "WALL_GAP"
    | "OVERLAPPING_SPACE"
    | "MISSING_NORTH_OFFSET";
  floor_id: string | null;
  entity_ref: {
    kind:
      | "space"
      | "wall"
      | "opening"
      | "nav_node"
      | "nav_edge"
      | "qr_anchor"
      | "floor"
      | "vertical_connector";
    id: string;
  };
  location: Point2D;
  message: string;
}

export interface FacilityModel {
  schema_version: typeof SCHEMA_VERSION;
  tenant_id: string;
  facility_id: string;
  version_id: string;
  status: "draft" | "published";
  name: string;
  updated_at: string;
  provenance_sources: ProvenanceSourceRecord[];
  departments: Department[];
  buildings: Building[];
  vertical_connectors: VerticalConnector[];
  verification_issues: VerificationIssue[];
}

export type NavNodeKind =
  | "entrance"
  | "room_centroid"
  | "doorway"
  | "corridor_waypoint"
  | "junction"
  | "elevator_landing"
  | "stair_landing"
  | "ramp_landing"
  | "qr_anchor"
  | "poi";

export interface NavNode {
  id: string;
  building_id: string;
  floor_id: string;
  x: number;
  y: number;
  z_m: number;
  kind: NavNodeKind;
  space_id?: string | null;
  label?: string | null;
  verified: boolean;
}

export interface NavEdgeAccessibility {
  wheelchair_accessible: boolean;
  stretcher_accessible: boolean;
  step_free: boolean;
  staff_only: boolean;
  verified: boolean;
}

export type NavEdgeMode = "walk" | "elevator" | "stairs" | "ramp" | "escalator";

export interface NavEdge {
  id: string;
  from_node_id: string;
  to_node_id: string;
  bidirectional: boolean;
  distance_m: number;
  estimated_time_s: number;
  mode: NavEdgeMode;
  clear_width_m: number;
  heading_deg: number | null;
  accessibility: NavEdgeAccessibility;
  vertical_connector_id: string | null;
  instruction_template: string | null;
  verified: boolean;
}

export interface NavigationGraph {
  schema_version: typeof SCHEMA_VERSION;
  facility_id: string;
  version_id: string;
  validation: {
    is_valid: boolean;
    blocking_errors: number;
    warnings: number;
    connected_components: number;
    validated_at: string;
  };
  nodes: NavNode[];
  edges: NavEdge[];
}

export interface QrAnchor {
  id: string;
  short_code: string;
  building_id: string;
  floor_id: string;
  nav_node_id: string;
  position: { x: number; y: number; z_m: number };
  mount_height_m: number;
  facing_heading_deg: number;
  qr_url: string;
  qr_payload: { v: 1; fac: string; ver: string; qra: string };
  verified: boolean;
  last_verified_at: string | null;
}

export interface QrAnchorCollection {
  schema_version: typeof SCHEMA_VERSION;
  facility_id: string;
  version_id: string;
  anchors: QrAnchor[];
}

export interface BundleFileEntry {
  path: string;
  sha256: string;
  size_bytes: number;
}

export interface BundleManifest {
  schema_version: typeof SCHEMA_VERSION;
  tenant_id: string;
  facility_id: string;
  version_id: string;
  published_at: string;
  min_client_version: string;
  files: {
    facility: BundleFileEntry;
    nav_graph: BundleFileEntry;
    qr_anchors: BundleFileEntry;
    search_index: BundleFileEntry;
  };
}

export type PositionSource = "qr_anchor" | "pdr" | "pdr_fused" | "manual_pin" | "unknown";

export interface SearchIndexEntry {
  id: string;
  label: string;
  keywords: string[];
  floor_id: string;
  floor_label: string;
  nav_node_id: string;
}

export interface SearchIndex {
  schema_version: typeof SCHEMA_VERSION;
  facility_id: string;
  version_id: string;
  entries: SearchIndexEntry[];
}

export interface PositionEstimate {
  schema_version: typeof SCHEMA_VERSION;
  facility_id: string;
  version_id: string;
  building_id: string | null;
  floor_id: string | null;
  target_floor_id?: string | null;
  x: number | null;
  y: number | null;
  z_m?: number | null;
  heading_deg: number | null;
  heading_reference?: "facility" | "true_north" | "relative";
  accuracy_radius_m: number;
  heading_accuracy_deg: number | null;
  confidence: number;
  source: PositionSource;
  last_anchor_id: string | null;
  sequence?: number;
  /** Unix epoch UTC milliseconds. */
  timestamp_ms: number;
  status: "tracking" | "low_confidence" | "lost" | "floor_transition" | "version_mismatch";
}

export interface PositioningAdapter {
  subscribe(listener: (estimate: PositionEstimate) => void): () => void;
  notifyAnchorScanned(anchorId: string): void;
  setActiveBundle(manifestUrl: string, bundleVersionId: string): Promise<void>;
  getCurrentEstimate(): PositionEstimate | null;
}

/** Canonical mapping from authoritative 2D facility coordinates (m) to Three.js right-handed Y-up. */
export function facilityToThree(x: number, y: number, elevationM: number): [number, number, number] {
  return [x, elevationM, -y];
}

/** Apply canonical Source-to-Facility affine transform (T * R * S * p, CCW positive). */
export function applyCoordinateTransform(
  xSrc: number,
  ySrc: number,
  t: CoordinateTransform
): Point2D {
  const rad = (t.rotation_deg * Math.PI) / 180;
  const sx = t.scale_x * xSrc;
  const sy = t.scale_y * ySrc;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [cos * sx - sin * sy + t.translate_x, sin * sx + cos * sy + t.translate_y];
}

/** Convert geographic compass heading (deg CW from True North) to Facility heading (deg CW from +Y). */
export function trueHeadingToFacility(
  trueCompassHeadingDeg: number,
  trueNorthOffsetDeg: number
): number {
  return (((trueCompassHeadingDeg - trueNorthOffsetDeg) % 360) + 360) % 360;
}

/** Compute expected visitor heading when standing facing a mounted QR anchor sticker. */
export function visitorHeadingFromQrAnchor(facingHeadingDeg: number): number {
  return (((facingHeadingDeg + 180) % 360) + 360) % 360;
}
