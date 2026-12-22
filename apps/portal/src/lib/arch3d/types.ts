/**
 * Core types for the CarePath 2.5D Hospital Model Generation Engine.
 * All visual/furniture/semantic types live outside canonical v1.0.0 navigation
 * contracts so inferred assets never masquerade as verified CAD source data.
 */

export type RoomSemanticCategory =
  // Patient care
  | "general_ward"
  | "private_patient_room"
  | "icu"
  | "emergency_room"
  | "recovery_room"
  | "isolation_room"
  | "operating_theatre"
  | "consultation_room"
  | "examination_room"
  // Clinical support
  | "nursing_station"
  | "pharmacy"
  | "laboratory"
  | "radiology"
  | "imaging_room"
  | "blood_collection"
  | "medical_storage"
  | "sterilization_room"
  // Public areas
  | "reception"
  | "waiting_area"
  | "registration"
  | "lobby"
  | "corridor"
  | "cafeteria"
  | "public_restroom"
  // Operational areas
  | "staff_room"
  | "admin_office"
  | "equipment_room"
  | "utility_room"
  | "electrical_room"
  | "housekeeping"
  | "restricted_area"
  // Circulation / shell
  | "elevator_shaft"
  | "stairwell"
  | "ramp"
  | "outdoor"
  | "generic_room";

export interface RoomClassification {
  spaceId: string;
  category: RoomSemanticCategory;
  confidence: number;
  evidence: string[];
  needsReview: boolean;
  source: "metadata" | "label" | "space_type" | "geometry_context" | "fallback";
}

export type AssetOrigin =
  | "source_imported"
  | "verified_metadata"
  | "inferred_classification"
  | "manual_placed"
  | "manual_corrected";

export type AssetCategory =
  | "patient_furniture"
  | "medical_equipment"
  | "reception_public"
  | "bathroom"
  | "environmental";

export type FurnitureAssetId =
  // Patient furniture
  | "hospital_bed"
  | "adjustable_bed"
  | "bedside_table"
  | "patient_chair"
  | "visitor_chair"
  | "overbed_table"
  | "ward_cabinet"
  | "privacy_screen"
  | "storage_cupboard"
  // Medical equipment
  | "iv_stand"
  | "patient_monitor"
  | "ecg_machine"
  | "ventilator"
  | "infusion_pump"
  | "oxygen_cylinder"
  | "wheelchair"
  | "stretcher"
  | "exam_table"
  | "ultrasound_machine"
  | "medical_cart"
  | "defibrillator_cart"
  | "instrument_trolley"
  // Reception & public
  | "reception_desk"
  | "nurse_station"
  | "office_desk"
  | "computer_monitor"
  | "office_chair"
  | "waiting_bench"
  | "waiting_chair"
  | "sofa"
  | "coffee_table"
  | "water_dispenser"
  | "info_kiosk"
  // Bathroom
  | "toilet"
  | "washbasin"
  | "mirror"
  | "grab_bar"
  | "bathroom_partition"
  // Environmental
  | "potted_plant"
  | "waste_bin"
  | "wall_sign"
  | "notice_board";

export interface FurnitureCatalogItem {
  id: FurnitureAssetId;
  name: string;
  category: AssetCategory;
  widthM: number;
  depthM: number;
  heightM: number;
  wallClearanceM: number;
  frontClearanceM: number;
  shadowCast: boolean;
  roomCompatibility: RoomSemanticCategory[];
  description: string;
}

export interface PlacedAsset {
  id: string;
  assetId: FurnitureAssetId;
  spaceId: string;
  floorId: string;
  /** Facility local X coordinate (meters). */
  x: number;
  /** Facility local Y coordinate (meters). */
  y: number;
  /** Elevation above floor surface (meters). */
  zOffsetM: number;
  /** Rotation in radians around vertical axis (0 = facing +Y / north in facility frame). */
  rotationRad: number;
  widthM: number;
  depthM: number;
  heightM: number;
  origin: AssetOrigin;
  confidence: number;
  reviewStatus: "unreviewed" | "confirmed" | "adjusted";
  label: string;
}

export interface WallSegmentSpan {
  startDistM: number;
  endDistM: number;
  kind: "solid" | "opening";
  openingId?: string;
  openingHeightM?: number;
}

export interface SceneValidationIssue {
  id: string;
  severity: "error" | "warning" | "info";
  kind: "geometry" | "placement" | "visual" | "review";
  code: string;
  message: string;
  floorId: string | null;
  entityId: string | null;
}

export type QualityPreset = "high" | "balanced" | "performance";

export type PresentationMode = "single_floor" | "cutaway_multi" | "exploded";

export interface LayerVisibility {
  walls: boolean;
  windows: boolean;
  furniture: boolean;
  labels: boolean;
  navOverlay: boolean;
  openings: boolean;
}

export type SelectableEntity =
  | { kind: "space"; id: string; floorId: string; name: string; dimensions?: string; meta?: string }
  | { kind: "asset"; id: string; floorId: string; assetId: FurnitureAssetId; spaceId: string; name: string; dimensions: string; origin: AssetOrigin; confidence: number }
  | { kind: "wall"; id: string; floorId: string; name: string; dimensions: string; meta: string }
  | { kind: "opening"; id: string; floorId: string; name: string; dimensions: string; meta: string };

export interface SceneAssetOverrides {
  /** Overrides keyed by placed asset ID. */
  moved: Record<string, { x: number; y: number; rotationRad: number; assetId?: FurnitureAssetId }>;
  removedIds: string[];
  added: PlacedAsset[];
}
