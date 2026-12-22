import type {
  Building,
  Floor,
  NavNode,
  QrAnchor,
} from "../contracts/reexports.ts";

export type CameraStatus =
  | "idle"
  | "requesting"
  | "active"
  | "denied"
  | "unavailable"
  | "stopped"
  | "error";

export type CameraErrorCode =
  | "INSECURE_CONTEXT"
  | "UNSUPPORTED"
  | "PERMISSION_DENIED"
  | "DEVICE_NOT_FOUND"
  | "STREAM_ERROR";

export interface CameraSnapshot {
  status: CameraStatus;
  hasStream: boolean;
  errorCode: CameraErrorCode | null;
  errorMessage: string | null;
}

export type QrScannerEngine = "barcode_detector" | "jsqr" | "unavailable";

export type QrScanOrigin =
  | "physical_camera"
  | "mock_fixture"
  | "host_notification";

export type ParsedQrPayload =
  | {
      kind: "payload_v1";
      payload: QrAnchor["qr_payload"];
      rawText: string;
    }
  | {
      kind: "url";
      url: string;
      rawText: string;
    };

export type QrParseErrorCode =
  | "EMPTY_PAYLOAD"
  | "MALFORMED_JSON"
  | "UNEXPECTED_KEYS"
  | "UNSUPPORTED_PAYLOAD_VERSION"
  | "INVALID_IDENTIFIER"
  | "UNKNOWN_FORMAT";

export type QrParseResult =
  | { ok: true; parsed: ParsedQrPayload }
  | { ok: false; code: QrParseErrorCode; message: string; rawText: string };

export type QrResolutionErrorCode =
  | "NO_ACTIVE_BUNDLE"
  | "SCHEMA_VERSION_MISMATCH"
  | "BUNDLE_VERSION_MISMATCH"
  | "DUPLICATE_ANCHOR_ID"
  | "DUPLICATE_SHORT_CODE"
  | "FACILITY_MISMATCH"
  | "UNSUPPORTED_PAYLOAD_VERSION"
  | "UNKNOWN_ANCHOR"
  | "UNVERIFIED_ANCHOR"
  | "INVALID_ANCHOR_REF"
  | "COORDINATE_MISMATCH"
  | "MALFORMED_PAYLOAD";

export interface ResolvedQrAnchor {
  anchor: QrAnchor;
  building: Building;
  floor: Floor;
  navNode: NavNode;
  /** Nominal facing heading toward the sticker (NOT verified body orientation). */
  nominalVisitorHeadingDeg: number;
  /** True if sticker qr_payload.ver differs from active bundle version_id. */
  mintedVersionMismatch: boolean;
  mintedVersionId: string | null;
  warnings: string[];
  bundleFacilityId: string;
  bundleVersionId: string;
  sourceMode: "mock_fixture" | "live_bundle";
  origin: QrScanOrigin;
}

export type QrResolutionResult =
  | { ok: true; resolved: ResolvedQrAnchor }
  | { ok: false; code: QrResolutionErrorCode; message: string };

export type AnchorCorrectionErrorCode =
  | "VALIDATION_FAILED"
  | "FACILITY_MISMATCH"
  | "DUPLICATE_SCAN"
  | "BUNDLE_VERSION_MISMATCH"
  | "HEADING_PREPARE_FAILED"
  | "POSITION_PREPARE_FAILED"
  | "COMMIT_FAILED";

export interface AnchorCorrectionApplied {
  applied: true;
  anchorId: string;
  shortCode: string;
  buildingId: string;
  floorId: string;
  previousFloorId: string | null;
  floorChanged: boolean;
  /** 2D Euclidean residual (m) on same floor prior to snap, or null. */
  residualM: number | null;
  accuracyRadiusM: number;
  headingAccuracyDeg: number;
  nominalVisitorHeadingDeg: number;
  warnings: string[];
  origin: QrScanOrigin;
  sourceMode: "mock_fixture" | "live_bundle";
  timestampUtcMs: number;
}

export interface AnchorCorrectionRejected {
  applied: false;
  code: AnchorCorrectionErrorCode | QrResolutionErrorCode;
  message: string;
}

export type AnchorCorrectionResult =
  | AnchorCorrectionApplied
  | AnchorCorrectionRejected;

export interface QrRelocalizationDiagnostics {
  lastScanRawPreview: string | null;
  lastScanOrigin: QrScanOrigin | null;
  lastScanStatus: "idle" | "accepted" | "rejected";
  lastScanMessage: string | null;
  lastWarnings: string[];
  lastAcceptedAnchorId: string | null;
  lastAcceptedShortCode: string | null;
  lastResidualM: number | null;
  lastFloorChangeLabel: string | null;
  lastCorrectionUtcMs: number | null;
  acceptedCount: number;
  rejectedCount: number;
  duplicateSuppressedCount: number;
}
