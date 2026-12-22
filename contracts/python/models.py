"""Canonical Pydantic v2 models mirroring /contracts/v1/*.schema.json (v1.0.0)."""

from __future__ import annotations

from typing import Annotated, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field

SCHEMA_VERSION: Literal["1.0.0"] = "1.0.0"

OpaqueId = Annotated[str, Field(min_length=2, max_length=128, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")]
Sha256Hex = Annotated[str, Field(min_length=64, max_length=64, pattern=r"^[0-9a-f]{64}$")]
Point2D = tuple[float, float]
Ring2D = Annotated[list[Point2D], Field(min_length=4)]
Polygon2D = Annotated[list[Ring2D], Field(min_length=1)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Provenance(StrictModel):
    source: Literal["dxf", "svg", "pdf_vector", "raster_cv", "manual"]
    source_id: Optional[str] = None
    source_layer: Optional[str] = None
    source_ref: Optional[str] = None
    confidence: float = Field(ge=0.0, le=1.0)
    status: Literal["unverified", "verified", "flagged", "rejected"]


class AccessibilityAttrs(StrictModel):
    wheelchair_accessible: bool
    stretcher_accessible: bool
    verified: bool


class CoordinateTransform(StrictModel):
    source_units: Literal["mm", "cm", "m", "in", "ft", "pt", "px", "unknown"]
    scale_x: float = Field(gt=0)
    scale_y: float = Field(gt=0)
    rotation_deg: float = Field(ge=-360, le=360)
    translate_x: float
    translate_y: float
    calibration_method: Literal["cad_header", "two_point_manual", "known_door_ref", "uncalibrated"]
    calibration_verified: bool


class Bounds2D(StrictModel):
    min_x: float
    min_y: float
    max_x: float
    max_y: float


class ProvenanceSourceRecord(StrictModel):
    source_id: OpaqueId
    filename: str = Field(min_length=1)
    format: Literal["dxf", "svg", "pdf_vector", "pdf_raster", "png", "jpg"]
    sha256: Sha256Hex
    uploaded_at: str


class Department(StrictModel):
    id: str
    name: str
    color_hex: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")


class Wall(StrictModel):
    id: str
    centerline: list[Point2D] = Field(min_length=2)
    thickness_m: float = Field(gt=0)
    height_m: float = Field(gt=0)
    is_exterior: bool
    provenance: Provenance


class Space(StrictModel):
    id: str
    name: str
    room_code: Optional[str] = None
    type: Literal[
        "room",
        "corridor",
        "lobby",
        "waiting",
        "elevator_shaft",
        "stairwell",
        "ramp",
        "restroom",
        "restricted",
        "outdoor",
        "service",
    ]
    department_id: Optional[str] = None
    polygon: Polygon2D
    holes: list[Ring2D] = Field(default_factory=list)
    label_point: Point2D
    is_navigable: bool
    accessibility: AccessibilityAttrs
    provenance: Provenance


class Opening(StrictModel):
    id: str
    wall_id: Optional[str] = None
    kind: Literal["door", "double_door", "sliding_door", "archway", "emergency_exit"]
    center: Point2D
    width_m: float = Field(gt=0)
    angle_deg: float = Field(ge=0, lt=360)
    connects_space_ids: tuple[str, str]
    is_automatic: bool
    is_locked: bool
    staff_only: bool
    accessibility: AccessibilityAttrs
    provenance: Provenance


class POI(StrictModel):
    id: str
    name: str
    category: Literal[
        "reception", "pharmacy", "imaging", "lab", "restroom", "water", "helpdesk", "opd", "clinic", "entrance", "exit"
    ]
    space_id: str
    position: Point2D
    nav_node_id: str
    searchable: bool


class Floor(StrictModel):
    id: str
    floor_index: int
    floor_label: str
    elevation_m: float
    floor_to_floor_height_m: float = Field(gt=0)
    bounds_m: Bounds2D
    transform: CoordinateTransform
    walls: list[Wall]
    spaces: list[Space]
    openings: list[Opening]
    pois: list[POI]


class GeoReference(StrictModel):
    origin_lat: float = Field(ge=-90, le=90)
    origin_lng: float = Field(ge=-180, le=180)
    magnetic_declination_deg: Optional[float] = None


class Building(StrictModel):
    id: str
    name: str
    true_north_offset_deg: float = Field(ge=0, lt=360)
    north_offset_verified: bool
    geo_reference: Optional[GeoReference] = None
    floors: list[Floor] = Field(min_length=1)


class VerticalConnectorStop(StrictModel):
    floor_id: str
    space_id: str
    nav_node_id: str


class VerticalConnector(StrictModel):
    id: str
    name: str
    kind: Literal["elevator", "stairs", "ramp", "escalator"]
    wheelchair_accessible: bool
    stretcher_accessible: bool
    operational: bool
    stops: list[VerticalConnectorStop] = Field(min_length=2)
    verified: bool


class VerificationEntityRef(StrictModel):
    kind: Literal[
        "space", "wall", "opening", "nav_node", "nav_edge", "qr_anchor", "floor", "vertical_connector"
    ]
    id: str


class VerificationIssue(StrictModel):
    id: str
    severity: Literal["blocking", "warning", "info"]
    code: Literal[
        "DISCONNECTED_ROOM",
        "UNVERIFIED_DOOR",
        "UNLINKED_VERTICAL_CONNECTOR",
        "UNCALIBRATED_SCALE",
        "MISSING_ACCESSIBILITY",
        "UNVERIFIED_QR_ANCHOR",
        "WALL_GAP",
        "OVERLAPPING_SPACE",
        "MISSING_NORTH_OFFSET",
    ]
    floor_id: Optional[OpaqueId]
    entity_ref: VerificationEntityRef
    location: Point2D
    message: str


class FacilityModel(StrictModel):
    schema_version: Literal["1.0.0"]
    tenant_id: str
    facility_id: str
    version_id: str
    status: Literal["draft", "published"]
    name: str
    updated_at: str
    provenance_sources: list[ProvenanceSourceRecord]
    departments: list[Department]
    buildings: list[Building] = Field(min_length=1)
    vertical_connectors: list[VerticalConnector]
    verification_issues: list[VerificationIssue]


class NavValidationSummary(StrictModel):
    is_valid: bool
    blocking_errors: int = Field(ge=0)
    warnings: int = Field(ge=0)
    connected_components: int = Field(ge=1)
    validated_at: str


class NavNode(StrictModel):
    id: str
    building_id: str
    floor_id: str
    x: float
    y: float
    z_m: float
    kind: Literal[
        "entrance",
        "room_centroid",
        "doorway",
        "corridor_waypoint",
        "junction",
        "elevator_landing",
        "stair_landing",
        "ramp_landing",
        "qr_anchor",
        "poi",
    ]
    space_id: Optional[str] = None
    label: Optional[str] = None
    verified: bool


class NavEdgeAccessibility(StrictModel):
    wheelchair_accessible: bool
    stretcher_accessible: bool
    step_free: bool
    staff_only: bool
    verified: bool


class NavEdge(StrictModel):
    id: str
    from_node_id: str
    to_node_id: str
    bidirectional: bool
    distance_m: float = Field(gt=0)
    estimated_time_s: float = Field(gt=0)
    mode: Literal["walk", "elevator", "stairs", "ramp", "escalator"]
    clear_width_m: float = Field(gt=0)
    heading_deg: Optional[float] = Field(ge=0, lt=360)
    accessibility: NavEdgeAccessibility
    vertical_connector_id: Optional[str]
    instruction_template: Optional[str]
    verified: bool


class NavigationGraph(StrictModel):
    schema_version: Literal["1.0.0"]
    facility_id: str
    version_id: str
    validation: NavValidationSummary
    nodes: list[NavNode] = Field(min_length=1)
    edges: list[NavEdge]


class QrPosition(StrictModel):
    x: float
    y: float
    z_m: float


class QrPayload(StrictModel):
    v: Literal[1]
    fac: str
    ver: str
    qra: str


class QrAnchor(StrictModel):
    id: str
    short_code: str
    building_id: str
    floor_id: str
    nav_node_id: str
    position: QrPosition
    mount_height_m: float = Field(ge=0.2, le=4.0)
    facing_heading_deg: float = Field(ge=0, lt=360)
    qr_url: str
    qr_payload: QrPayload
    verified: bool
    last_verified_at: Optional[str]


class QrAnchorCollection(StrictModel):
    schema_version: Literal["1.0.0"]
    facility_id: str
    version_id: str
    anchors: list[QrAnchor]


class BundleFileEntry(StrictModel):
    path: str = Field(min_length=1)
    sha256: Sha256Hex
    size_bytes: int = Field(gt=0)


class BundleFiles(StrictModel):
    facility: BundleFileEntry
    nav_graph: BundleFileEntry
    qr_anchors: BundleFileEntry
    search_index: BundleFileEntry


class BundleManifest(StrictModel):
    schema_version: Literal["1.0.0"]
    tenant_id: str
    facility_id: str
    version_id: str
    published_at: str
    min_client_version: str
    files: BundleFiles


class SearchIndexEntry(StrictModel):
    id: OpaqueId
    label: str = Field(min_length=1)
    keywords: list[Annotated[str, Field(min_length=1)]]
    floor_id: OpaqueId
    floor_label: str = Field(min_length=1)
    nav_node_id: OpaqueId


class SearchIndex(StrictModel):
    schema_version: Literal["1.0.0"]
    facility_id: OpaqueId
    version_id: OpaqueId
    entries: list[SearchIndexEntry]


class PositionEstimate(StrictModel):
    schema_version: Literal["1.0.0"]
    facility_id: OpaqueId
    version_id: OpaqueId
    building_id: Optional[OpaqueId]
    floor_id: Optional[OpaqueId]
    target_floor_id: Optional[OpaqueId] = None
    x: Optional[float]
    y: Optional[float]
    z_m: Optional[float] = None
    heading_deg: Optional[float] = Field(ge=0, lt=360)
    heading_reference: Optional[Literal["facility", "true_north", "relative"]] = None
    accuracy_radius_m: float = Field(ge=0)
    heading_accuracy_deg: Optional[float] = Field(ge=0, le=180)
    confidence: float = Field(ge=0.0, le=1.0)
    source: Literal["qr_anchor", "pdr", "pdr_fused", "manual_pin", "unknown"]
    last_anchor_id: Optional[str]
    sequence: Optional[int] = Field(default=None, ge=0)
    timestamp_ms: int = Field(ge=0)
    status: Literal["tracking", "low_confidence", "lost", "floor_transition", "version_mismatch"]
