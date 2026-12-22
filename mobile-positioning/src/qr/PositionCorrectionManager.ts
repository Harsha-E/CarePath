import type { HeadingPipeline } from "../pdr/HeadingPipeline.ts";
import type { PositioningPipeline } from "../pdr/PositioningPipeline.ts";
import type {
  AnchorCorrectionErrorCode,
  AnchorCorrectionResult,
  QrRelocalizationDiagnostics,
  QrResolutionErrorCode,
  QrScanOrigin,
  ResolvedQrAnchor,
} from "../types/qr.ts";
import type { QRAnchorResolver } from "./QRAnchorResolver.ts";

export interface PositionCorrectionOptions {
  /**
   * Conservative default 95% radius (m) for validated anchor/NavNode reference.
   * NOT a measured physical camera accuracy guarantee.
   */
  defaultAnchorAccuracyRadiusM?: number;
  /**
   * Conservative default heading uncertainty (deg) for nominal facing heading
   * from `visitorHeadingFromQrAnchor()` (NOT verified body/walking orientation).
   */
  defaultAnchorHeadingAccuracyDeg?: number;
  /** Suppress repeated corrections for the same anchor inside this window (ms). */
  duplicateDebounceMs?: number;
  /** Allow switching to a different facility_id on explicit reset/override. */
  allowFacilitySwitch?: boolean;
  /** Monotonic clock (ms) for duplicate debounce. */
  nowMonotonicMs?: () => number;
  /** Unix epoch UTC ms clock for timestamps. */
  nowUtcMs?: () => number;
  /**
   * Optional coordinator hook executed immediately before commit — used by
   * unit tests to inject a simulated failure and prove atomic rollback.
   */
  beforeCommitHook?: (resolved: ResolvedQrAnchor) => void;
}

const DEFAULT_ANCHOR_ACCURACY_RADIUS_M = 1.0;
const DEFAULT_ANCHOR_HEADING_ACCURACY_DEG = 15.0;
const DEFAULT_DUPLICATE_DEBOUNCE_MS = 3000;

/**
 * Coordinates QR payload resolution and GENUINELY ATOMIC position + heading
 * relocalization across `PositioningPipeline` and `HeadingPipeline`.
 *
 * Transaction protocol (prepare -> validate -> commit, with full checkpoint
 * rollback safety net on any thrown commit error):
 *   1. Parse & resolve QR anchor via `QRAnchorResolver` (zero live mutation).
 *   2. Check duplicate-anchor debounce (zero live mutation).
 *   3. Call `positioningPipeline.prepareAnchorCorrection(...)` AND
 *      `headingPipeline.prepareAnchorHeadingUpdate(...)` (both immutable/pure).
 *   4. Cross-validate both prepared results (consistent heading/frame/values).
 *   5. Capture checkpoints of BOTH pipelines, invoke optional `beforeCommitHook`,
 *      commit BOTH updates together; on any throw, restore BOTH checkpoints so
 *      ZERO partial state survives.
 *
 * Preserves Phase 2 `StepPipeline` stride calibration untouched.
 */
export class PositionCorrectionManager {
  private readonly resolver: QRAnchorResolver;
  private readonly positioningPipeline: PositioningPipeline;
  private readonly headingPipeline: HeadingPipeline;
  private readonly defaultAccuracyRadiusM: number;
  private readonly defaultHeadingAccuracyDeg: number;
  private readonly duplicateDebounceMs: number;
  private readonly allowFacilitySwitch: boolean;
  private readonly nowMonotonicMs: () => number;
  private readonly nowUtcMs: () => number;
  private readonly beforeCommitHook?: (resolved: ResolvedQrAnchor) => void;

  private lastAcceptedAnchorId: string | null = null;
  private lastAcceptedMonoMs = -Infinity;

  private diag: QrRelocalizationDiagnostics = {
    lastScanRawPreview: null,
    lastScanOrigin: null,
    lastScanStatus: "idle",
    lastScanMessage: null,
    lastWarnings: [],
    lastAcceptedAnchorId: null,
    lastAcceptedShortCode: null,
    lastResidualM: null,
    lastFloorChangeLabel: null,
    lastCorrectionUtcMs: null,
    acceptedCount: 0,
    rejectedCount: 0,
    duplicateSuppressedCount: 0,
  };

  constructor(params: {
    resolver: QRAnchorResolver;
    positioningPipeline: PositioningPipeline;
    headingPipeline: HeadingPipeline;
    options?: PositionCorrectionOptions;
  }) {
    this.resolver = params.resolver;
    this.positioningPipeline = params.positioningPipeline;
    this.headingPipeline = params.headingPipeline;

    const opts = params.options ?? {};
    this.defaultAccuracyRadiusM =
      opts.defaultAnchorAccuracyRadiusM ?? DEFAULT_ANCHOR_ACCURACY_RADIUS_M;
    this.defaultHeadingAccuracyDeg =
      opts.defaultAnchorHeadingAccuracyDeg ?? DEFAULT_ANCHOR_HEADING_ACCURACY_DEG;
    this.duplicateDebounceMs =
      opts.duplicateDebounceMs ?? DEFAULT_DUPLICATE_DEBOUNCE_MS;
    this.allowFacilitySwitch = opts.allowFacilitySwitch ?? false;
    this.nowMonotonicMs =
      opts.nowMonotonicMs ??
      (() => (typeof performance !== "undefined" ? performance.now() : 0));
    this.nowUtcMs = opts.nowUtcMs ?? (() => Math.round(Date.now()));
    this.beforeCommitHook = opts.beforeCommitHook;
  }

  getDiagnostics(): QrRelocalizationDiagnostics {
    return {
      ...this.diag,
      lastWarnings: [...this.diag.lastWarnings],
    };
  }

  resetDiagnostics(): void {
    this.lastAcceptedAnchorId = null;
    this.lastAcceptedMonoMs = -Infinity;
    this.diag = {
      lastScanRawPreview: null,
      lastScanOrigin: null,
      lastScanStatus: "idle",
      lastScanMessage: null,
      lastWarnings: [],
      lastAcceptedAnchorId: null,
      lastAcceptedShortCode: null,
      lastResidualM: null,
      lastFloorChangeLabel: null,
      lastCorrectionUtcMs: null,
      acceptedCount: 0,
      rejectedCount: 0,
      duplicateSuppressedCount: 0,
    };
  }

  processRawScan(
    rawText: string,
    origin: QrScanOrigin,
    options: {
      bypassDuplicateCheck?: boolean;
      allowFacilitySwitch?: boolean;
      accuracyRadiusM?: number;
      headingAccuracyDeg?: number;
    } = {}
  ): AnchorCorrectionResult {
    this.diag.lastScanRawPreview =
      rawText.length > 80 ? `${rawText.slice(0, 80)}…` : rawText;
    this.diag.lastScanOrigin = origin;

    const resolution = this.resolver.resolveRaw(rawText, origin);
    if (!resolution.ok) {
      if (
        resolution.code === "SCHEMA_VERSION_MISMATCH" ||
        resolution.code === "BUNDLE_VERSION_MISMATCH"
      ) {
        this.positioningPipeline.setVersionMismatch(resolution.message);
      }
      return this.recordRejection(resolution.code, resolution.message);
    }

    return this.applyResolvedAnchor(resolution.resolved, options);
  }

  applyResolvedAnchor(
    resolved: ResolvedQrAnchor,
    options: {
      bypassDuplicateCheck?: boolean;
      allowFacilitySwitch?: boolean;
      accuracyRadiusM?: number;
      headingAccuracyDeg?: number;
    } = {}
  ): AnchorCorrectionResult {
    const nowMono = this.nowMonotonicMs();
    const nowUtc = Math.max(0, Math.round(this.nowUtcMs()));

    // Stage 0: Duplicate scan suppression (zero live mutation).
    if (
      !options.bypassDuplicateCheck &&
      this.lastAcceptedAnchorId === resolved.anchor.id &&
      nowMono - this.lastAcceptedMonoMs < this.duplicateDebounceMs
    ) {
      this.diag.duplicateSuppressedCount += 1;
      const msg = `Duplicate scan of anchor '${resolved.anchor.short_code}' suppressed (${this.duplicateDebounceMs} ms debounce).`;
      this.diag.lastScanStatus = "rejected";
      this.diag.lastScanMessage = msg;
      return { applied: false, code: "DUPLICATE_SCAN", message: msg };
    }

    const accuracyRadiusM = options.accuracyRadiusM ?? this.defaultAccuracyRadiusM;
    const headingAccuracyDeg =
      options.headingAccuracyDeg ?? this.defaultHeadingAccuracyDeg;

    const buildingCal = {
      northOffsetVerified: resolved.building.north_offset_verified,
      trueNorthOffsetDeg: resolved.building.true_north_offset_deg,
      magneticDeclinationDeg:
        resolved.building.geo_reference?.magnetic_declination_deg ?? 0,
    };

    // Stage 1: Prepare BOTH updates immutably (ZERO live mutation).
    const headingPrep = this.headingPipeline.prepareAnchorHeadingUpdate({
      headingDeg: resolved.nominalVisitorHeadingDeg,
      buildingCalibration: buildingCal,
      accuracyDeg: headingAccuracyDeg,
    });
    if (!headingPrep.ok) {
      return this.recordRejection("HEADING_PREPARE_FAILED", headingPrep.reason);
    }

    const posPrep = this.positioningPipeline.prepareAnchorCorrection({
      facilityId: resolved.bundleFacilityId,
      versionId: resolved.bundleVersionId,
      buildingId: resolved.building.id,
      floorId: resolved.floor.id,
      anchorId: resolved.anchor.id,
      x: resolved.anchor.position.x,
      y: resolved.anchor.position.y,
      zM: resolved.floor.elevation_m,
      headingDeg: headingPrep.prepared.walkingHeadingDeg,
      headingReference: headingPrep.prepared.headingReference,
      accuracyRadiusM,
      headingAccuracyDeg: headingPrep.prepared.headingAccuracyDeg,
      floorBoundsM: resolved.floor.bounds_m,
      allowFacilitySwitch: options.allowFacilitySwitch ?? this.allowFacilitySwitch,
      timestampMonotonicMs: nowMono,
      timestampUtcMs: nowUtc,
    });
    if (!posPrep.ok) {
      return this.recordRejection(
        posPrep.code === "FACILITY_MISMATCH"
          ? "FACILITY_MISMATCH"
          : "POSITION_PREPARE_FAILED",
        posPrep.reason
      );
    }

    // Stage 2: Cross-validate consistency across both prepared states.
    if (
      posPrep.prepared.nextPose.headingDeg !==
        headingPrep.prepared.walkingHeadingDeg ||
      posPrep.prepared.nextPose.headingReference !==
        headingPrep.prepared.headingReference
    ) {
      return this.recordRejection(
        "VALIDATION_FAILED",
        "Prepared heading and position updates are inconsistent."
      );
    }

    // Stage 3 & 4: Capture full checkpoints, commit atomically, roll back BOTH on any throw.
    const headingCheckpoint = this.headingPipeline.captureCheckpoint();
    const posCheckpoint = this.positioningPipeline.captureCheckpoint();

    try {
      if (this.beforeCommitHook) {
        this.beforeCommitHook(resolved);
      }
      this.headingPipeline.commitPreparedHeadingUpdate(headingPrep.prepared);
      this.positioningPipeline.commitPreparedAnchorCorrection(posPrep.prepared);
    } catch (err) {
      // Roll back BOTH pipelines so ZERO partial state survives.
      this.headingPipeline.restoreCheckpoint(headingCheckpoint);
      this.positioningPipeline.restoreCheckpoint(posCheckpoint);
      const msg = err instanceof Error ? err.message : String(err);
      return this.recordRejection(
        "COMMIT_FAILED",
        `Atomic anchor correction failed and was rolled back: ${msg}`
      );
    }

    // Record diagnostics only after atomic commit succeeded.
    this.lastAcceptedAnchorId = resolved.anchor.id;
    this.lastAcceptedMonoMs = nowMono;

    const floorChangeLabel = posPrep.prepared.floorChanged
      ? `${posPrep.prepared.previousFloorId ?? "?"} → ${resolved.floor.floor_label} (${resolved.floor.id})`
      : null;

    this.diag.lastScanStatus = "accepted";
    this.diag.lastScanOrigin = resolved.origin;
    this.diag.lastScanMessage = posPrep.prepared.floorChanged
      ? `Cross-floor relocalization applied at ${resolved.anchor.short_code} (${floorChangeLabel}).`
      : `Anchor reference applied at ${resolved.anchor.short_code}.`;
    this.diag.lastWarnings = [...resolved.warnings];
    this.diag.lastAcceptedAnchorId = resolved.anchor.id;
    this.diag.lastAcceptedShortCode = resolved.anchor.short_code;
    this.diag.lastResidualM = posPrep.prepared.residualM;
    this.diag.lastFloorChangeLabel = floorChangeLabel;
    this.diag.lastCorrectionUtcMs = nowUtc;
    this.diag.acceptedCount += 1;

    return {
      applied: true,
      anchorId: resolved.anchor.id,
      shortCode: resolved.anchor.short_code,
      buildingId: resolved.building.id,
      floorId: resolved.floor.id,
      previousFloorId: posPrep.prepared.previousFloorId,
      floorChanged: posPrep.prepared.floorChanged,
      residualM: posPrep.prepared.residualM,
      accuracyRadiusM,
      headingAccuracyDeg: headingPrep.prepared.headingAccuracyDeg,
      nominalVisitorHeadingDeg: headingPrep.prepared.walkingHeadingDeg,
      warnings: [...resolved.warnings],
      origin: resolved.origin,
      sourceMode: resolved.sourceMode,
      timestampUtcMs: nowUtc,
    };
  }

  private recordRejection(
    code: AnchorCorrectionErrorCode | QrResolutionErrorCode,
    message: string
  ): AnchorCorrectionResult {
    this.diag.lastScanStatus = "rejected";
    this.diag.lastScanMessage = message;
    this.diag.lastWarnings = [];
    this.diag.rejectedCount += 1;
    return { applied: false, code, message };
  }
}
