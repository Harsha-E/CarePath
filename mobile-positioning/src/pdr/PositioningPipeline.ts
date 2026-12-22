import {
  SCHEMA_VERSION,
  normalizeHeadingDeg,
  type Bounds2D,
  type PositionEstimate,
} from "../contracts/reexports.ts";
import { mapLifecycleToContractStatus } from "../types/lifecycle.ts";
import type {
  ConfidenceConfig,
  DriftThresholds,
  InternalPoseState,
  Matrix3,
  Phase4Diagnostics,
  PoseInitParams,
  PositioningPipelineSnapshot,
  SensorFusionConfig,
  TrajectoryPoint,
} from "../types/pdr.ts";
import type { HeadingReference, HeadingSnapshot } from "../types/heading.ts";
import type { SensorStreamHealth } from "../types/sensors.ts";
import type { StepEvent, StepLengthEstimate } from "../types/steps.ts";
import { DriftMonitor, type DriftCheckpoint } from "./DriftMonitor.ts";
import {
  PDRPositionEngine,
  roundMm,
  type EngineCheckpoint,
} from "./PDRPositionEngine.ts";
import {
  PositionConfidenceManager,
  isPositiveSemidefinite3x3,
} from "./PositionConfidenceManager.ts";
import { SensorFusion } from "./SensorFusion.ts";

export interface AnchorCorrectionParams {
  facilityId: string;
  versionId: string;
  buildingId: string;
  floorId: string;
  anchorId: string;
  x: number;
  y: number;
  zM: number;
  headingDeg: number;
  headingReference: HeadingReference;
  accuracyRadiusM: number;
  headingAccuracyDeg: number;
  floorBoundsM?: Bounds2D | null;
  allowFacilitySwitch?: boolean;
  timestampMonotonicMs?: number;
  timestampUtcMs?: number;
}

export interface PreparedPositionCorrection {
  readonly nextPose: Readonly<InternalPoseState>;
  readonly preparedCovariance: Matrix3;
  readonly previousFloorId: string | null;
  readonly floorChanged: boolean;
  readonly residualM: number | null;
  readonly nextTrajectory: ReadonlyArray<TrajectoryPoint>;
  readonly nowMonoMs: number;
  readonly nowUtcMs: number;
}

export type PreparePositionResult =
  | { ok: true; prepared: PreparedPositionCorrection }
  | { ok: false; code: "VALIDATION_FAILED" | "FACILITY_MISMATCH"; reason: string };

export interface PositioningCheckpoint {
  engine: EngineCheckpoint;
  covariance: Matrix3 | null;
  drift: DriftCheckpoint;
  trajectory: TrajectoryPoint[];
  sequence: number;
  lastSensorHealth: SensorStreamHealth;
  lastHeading: HeadingSnapshot;
  lastCadenceSpm: number;
  lastStepQuality: number | null;
  lastWalkingState: string;
  lastFusionRejectionReason: string | null;
  lastEmitMonoMs: number;
  versionMismatchReason: string | null;
}

export interface PositioningPipelineOptions {
  fusionConfig?: SensorFusionConfig;
  confidenceConfig?: ConfidenceConfig;
  driftThresholds?: DriftThresholds;
  /** Max bounded in-memory trajectory points for diagnostic SVG plane (default 60). */
  maxTrajectoryPoints?: number;
  nowMonotonicMs?: () => number;
  nowUtcMs?: () => number;
}

export interface PositioningPipelineListener {
  onSnapshot?: (snapshot: PositioningPipelineSnapshot) => void;
}

const DEFAULT_MAX_TRAJECTORY_POINTS = 60;
const FALLBACK_ID = "uninitialized";

/**
 * Pure TypeScript coordinator combining:
 *   SensorFusion + PDRPositionEngine + PositionConfidenceManager + DriftMonitor
 *
 * Emits CarePath v1.0.0 `PositionEstimate`-compatible snapshots with ALL
 * diagnostic fields kept strictly separate in `diagnostics`.
 *
 * Bounded in-memory trajectory ring buffer (max 60 points, zero persistence).
 */
export class PositioningPipeline {
  private readonly fusion: SensorFusion;
  private readonly engine: PDRPositionEngine;
  private readonly confidence: PositionConfidenceManager;
  private readonly drift: DriftMonitor;
  private readonly maxTrajectoryPoints: number;
  private readonly nowMonotonicMs: () => number;
  private readonly nowUtcMs: () => number;

  private readonly listeners = new Set<
    (snapshot: PositioningPipelineSnapshot) => void
  >();

  private trajectory: TrajectoryPoint[] = [];
  private sequence = 0;
  private lastSensorHealth: SensorStreamHealth = "idle";
  private lastHeading: HeadingSnapshot = {
    deviceHeadingDeg: null,
    walkingHeadingDeg: null,
    walkingOffsetDeg: 0,
    headingReference: "relative",
    headingAccuracyDeg: null,
    headingConfidence: 0,
    magneticHealth: "uncalibrated_building",
    magneticFieldCheck: "unavailable",
    gyroBiasRadPerSec: { x: 0, y: 0, z: 0 },
    deviceReorientationFlag: false,
    reorientationReason: null,
    acceptedCompassUpdates: 0,
    rejectedCompassUpdates: 0,
    disturbanceReason: null,
    screenOrientationAngleDeg: 0,
    lastWorldUpYawRateRadPerSec: null,
    updatedAtUtcMs: 0,
  };
  private lastCadenceSpm = 0;
  private lastStepQuality: number | null = null;
  private lastWalkingState: string = "stationary";
  private lastFusionRejectionReason: string | null = null;
  private lastEmitMonoMs = -Infinity;
  private versionMismatchReason: string | null = null;

  constructor(options: PositioningPipelineOptions = {}) {
    this.fusion = new SensorFusion(options.fusionConfig);
    this.engine = new PDRPositionEngine();
    this.confidence = new PositionConfidenceManager(options.confidenceConfig);
    this.drift = new DriftMonitor(options.driftThresholds);
    this.maxTrajectoryPoints = Math.max(
      1,
      Math.min(60, options.maxTrajectoryPoints ?? DEFAULT_MAX_TRAJECTORY_POINTS)
    );
    this.nowMonotonicMs =
      options.nowMonotonicMs ??
      (() => (typeof performance !== "undefined" ? performance.now() : 0));
    this.nowUtcMs = options.nowUtcMs ?? (() => Math.round(Date.now()));
  }

  subscribe(listener: PositioningPipelineListener): () => void {
    if (listener.onSnapshot) {
      this.listeners.add(listener.onSnapshot);
      listener.onSnapshot(this.getSnapshot());
    }
    return () => {
      if (listener.onSnapshot) {
        this.listeners.delete(listener.onSnapshot);
      }
    };
  }

  initializePose(params: PoseInitParams): PositioningPipelineSnapshot {
    const nowMono = params.timestampMonotonicMs ?? this.nowMonotonicMs();
    const nowUtc = params.timestampUtcMs ?? this.nowUtcMs();

    const state = this.engine.initializePose({
      ...params,
      timestampMonotonicMs: nowMono,
      timestampUtcMs: nowUtc,
    });
    this.confidence.initialize(
      params.accuracyRadiusM,
      params.headingAccuracyDeg
    );
    this.drift.onInitialize(nowMono);
    this.lastFusionRejectionReason = null;
    this.trajectory = [
      {
        x: roundMm(state.x),
        y: roundMm(state.y),
        timestampUtcMs: nowUtc,
      },
    ];
    this.lastHeading = {
      ...this.lastHeading,
      walkingHeadingDeg: state.headingDeg,
      headingReference: state.headingReference,
      headingAccuracyDeg: state.initialHeadingAccuracyDeg,
    };

    const snap = this.buildSnapshot(nowMono, nowUtc);
    return this.emitSnapshot(snap, nowMono, true);
  }

  updateContext(params: {
    sensorHealth: SensorStreamHealth;
    heading: HeadingSnapshot;
    cadenceStepsPerMin?: number;
    walkingState?: string;
    nowMonotonicMs?: number;
    nowUtcMs?: number;
  }): void {
    this.lastSensorHealth = params.sensorHealth;
    this.lastHeading = params.heading;
    if (params.cadenceStepsPerMin !== undefined) {
      this.lastCadenceSpm = params.cadenceStepsPerMin;
    }
    if (params.walkingState !== undefined) {
      this.lastWalkingState = params.walkingState;
    }
    const nowMono = params.nowMonotonicMs ?? this.nowMonotonicMs();
    const nowUtc = params.nowUtcMs ?? this.nowUtcMs();
    const snap = this.buildSnapshot(nowMono, nowUtc);
    this.emitSnapshot(snap, nowMono, false);
  }

  processStep(
    step: StepEvent,
    stepLength: StepLengthEstimate,
    heading?: HeadingSnapshot,
    sensorHealth?: SensorStreamHealth
  ): PositioningPipelineSnapshot {
    if (heading) this.lastHeading = heading;
    if (sensorHealth) this.lastSensorHealth = sensorHealth;
    this.lastWalkingState = step.walkingState;
    this.lastStepQuality = step.quality;

    const decision = this.fusion.fuse({
      isInitialized: this.engine.isInitialized(),
      step,
      stepLength,
      heading: this.lastHeading,
      sensorHealth: this.lastSensorHealth,
    });

    if (!decision.accepted) {
      this.lastFusionRejectionReason = decision.reason;
      const snap = this.buildSnapshot(
        step.timestampMonotonicMs,
        step.timestampUtcMs
      );
      return this.emitSnapshot(snap, step.timestampMonotonicMs, true);
    }

    this.lastFusionRejectionReason = null;
    const { state } = this.engine.propagate(decision);
    this.confidence.propagateStep(decision);
    this.drift.recordStepDistance(decision.stepLengthM);

    this.pushTrajectoryPoint({
      x: roundMm(state.x),
      y: roundMm(state.y),
      timestampUtcMs: decision.timestampUtcMs,
    });

    const snap = this.buildSnapshot(
      decision.timestampMonotonicMs,
      decision.timestampUtcMs
    );
    return this.emitSnapshot(snap, decision.timestampMonotonicMs, true);
  }

  clearTrajectory(): void {
    this.trajectory = [];
    const nowMono = this.nowMonotonicMs();
    const snap = this.buildSnapshot(nowMono, this.nowUtcMs());
    this.emitSnapshot(snap, nowMono, true);
  }

  reset(): void {
    this.engine.reset();
    this.confidence.reset();
    this.drift.reset();
    this.trajectory = [];
    this.lastStepQuality = null;
    this.lastCadenceSpm = 0;
    this.lastWalkingState = "stationary";
    this.lastFusionRejectionReason = null;
    this.versionMismatchReason = null;
    this.sequence = 0;
    this.lastEmitMonoMs = -Infinity;
    const nowMono = this.nowMonotonicMs();
    const snap = this.buildSnapshot(nowMono, this.nowUtcMs());
    this.emitSnapshot(snap, nowMono, true);
    this.lastEmitMonoMs = -Infinity;
  }

  getSnapshot(nowMonoMs?: number, nowUtcMs?: number): PositioningPipelineSnapshot {
    return this.buildSnapshot(
      nowMonoMs ?? this.nowMonotonicMs(),
      nowUtcMs ?? this.nowUtcMs()
    );
  }

  /**
   * Prepare an immutable QR anchor correction without mutating ANY live state.
   * Part of Phase 5's atomic prepare -> validate -> commit transaction.
   */
  prepareAnchorCorrection(params: AnchorCorrectionParams): PreparePositionResult {
    if (
      typeof params.anchorId !== "string" ||
      params.anchorId.trim().length < 2 ||
      params.anchorId.trim().length > 128 ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(params.anchorId.trim())
    ) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        reason: "anchorId must be a valid CarePath OpaqueId.",
      };
    }

    const initParams: PoseInitParams = {
      facilityId: params.facilityId,
      versionId: params.versionId,
      buildingId: params.buildingId,
      floorId: params.floorId,
      x: params.x,
      y: params.y,
      zM: params.zM,
      headingDeg: params.headingDeg,
      headingReference: params.headingReference,
      accuracyRadiusM: params.accuracyRadiusM,
      headingAccuracyDeg: params.headingAccuracyDeg,
      source: "qr_anchor",
      lastAnchorId: params.anchorId.trim(),
      floorBoundsM: params.floorBoundsM ?? null,
    };

    try {
      this.engine.validateInitParams(initParams);
    } catch (err) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    const cur = this.engine.getState();
    if (
      cur &&
      !params.allowFacilitySwitch &&
      cur.facilityId !== params.facilityId.trim()
    ) {
      return {
        ok: false,
        code: "FACILITY_MISMATCH",
        reason: `Anchor facility '${params.facilityId}' differs from active facility '${cur.facilityId}'.`,
      };
    }

    let preparedCovariance: Matrix3;
    try {
      preparedCovariance = this.confidence.buildInitialCovariance(
        params.accuracyRadiusM,
        params.headingAccuracyDeg
      );
      if (!isPositiveSemidefinite3x3(preparedCovariance)) {
        return {
          ok: false,
          code: "VALIDATION_FAILED",
          reason: "Prepared covariance failed PSD check.",
        };
      }
    } catch (err) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    const nowMonoMs = params.timestampMonotonicMs ?? this.nowMonotonicMs();
    const nowUtcMs = Math.max(0, Math.round(params.timestampUtcMs ?? this.nowUtcMs()));

    const previousFloorId = cur?.floorId ?? null;
    const floorChanged =
      cur !== null &&
      (cur.buildingId !== params.buildingId.trim() ||
        cur.floorId !== params.floorId.trim());
    const residualM =
      cur !== null && !floorChanged
        ? Math.round(
            Math.hypot(params.x - cur.x, params.y - cur.y) * 1000
          ) / 1000
        : null;

    const nextPose: InternalPoseState = Object.freeze({
      facilityId: params.facilityId.trim(),
      versionId: params.versionId.trim(),
      buildingId: params.buildingId.trim(),
      floorId: params.floorId.trim(),
      x: params.x,
      y: params.y,
      zM: params.zM,
      headingDeg: normalizeHeadingDeg(params.headingDeg),
      headingReference: params.headingReference,
      source: "qr_anchor",
      initializedSource: "qr_anchor",
      lastAnchorId: params.anchorId.trim(),
      floorBoundsM: params.floorBoundsM
        ? Object.freeze({ ...params.floorBoundsM })
        : null,
      initializedAtMonoMs: nowMonoMs,
      initializedAtUtcMs: nowUtcMs,
      initialAccuracyRadiusM: params.accuracyRadiusM,
      initialHeadingAccuracyDeg: params.headingAccuracyDeg,
    });

    const nextTrajectory: ReadonlyArray<TrajectoryPoint> = Object.freeze([
      Object.freeze({
        x: roundMm(params.x),
        y: roundMm(params.y),
        timestampUtcMs: nowUtcMs,
      }),
    ]);

    return {
      ok: true,
      prepared: Object.freeze({
        nextPose,
        preparedCovariance,
        previousFloorId,
        floorChanged,
        residualM,
        nextTrajectory,
        nowMonoMs,
        nowUtcMs,
      }),
    };
  }

  /**
   * Commit a previously prepared and validated QR anchor correction.
   * On cross-floor transitions, emits a transient `floor_transition` estimate
   * carrying `target_floor_id` before committing the settled new-floor pose.
   */
  commitPreparedAnchorCorrection(
    prepared: PreparedPositionCorrection
  ): PositioningPipelineSnapshot {
    if (prepared.floorChanged && prepared.previousFloorId) {
      const transitionSnap = this.buildSnapshot(
        prepared.nowMonoMs,
        prepared.nowUtcMs
      );
      const transEstimate: PositionEstimate = {
        ...transitionSnap.estimate,
        target_floor_id: prepared.nextPose.floorId,
        status: "floor_transition",
      };
      this.emitSnapshot(
        {
          estimate: transEstimate,
          diagnostics: {
            ...transitionSnap.diagnostics,
            lifecycleState: "FLOOR_TRANSITION",
          },
        },
        prepared.nowMonoMs,
        true
      );
    }

    this.versionMismatchReason = null;
    this.engine.commitPreparedPose(prepared.nextPose);
    this.confidence.setCovariance(prepared.preparedCovariance);
    this.drift.onInitialize(prepared.nowMonoMs);
    this.trajectory = prepared.nextTrajectory.map((p) => ({ ...p }));
    this.lastFusionRejectionReason = null;
    this.lastHeading = {
      ...this.lastHeading,
      walkingHeadingDeg: prepared.nextPose.headingDeg,
      headingReference: prepared.nextPose.headingReference,
      headingAccuracyDeg: prepared.nextPose.initialHeadingAccuracyDeg,
    };

    const snap = this.buildSnapshot(prepared.nowMonoMs, prepared.nowUtcMs);
    return this.emitSnapshot(snap, prepared.nowMonoMs, true);
  }

  applyAnchorCorrection(params: AnchorCorrectionParams):
    | { ok: true; snapshot: PositioningPipelineSnapshot; prepared: PreparedPositionCorrection }
    | { ok: false; code: "VALIDATION_FAILED" | "FACILITY_MISMATCH"; reason: string } {
    const prep = this.prepareAnchorCorrection(params);
    if (!prep.ok) return prep;
    const snapshot = this.commitPreparedAnchorCorrection(prep.prepared);
    return { ok: true, snapshot, prepared: prep.prepared };
  }

  setVersionMismatch(reason: string): PositioningPipelineSnapshot {
    this.versionMismatchReason = reason;
    const nowMono = this.nowMonotonicMs();
    const snap = this.buildSnapshot(nowMono, this.nowUtcMs());
    return this.emitSnapshot(snap, nowMono, true);
  }

  captureCheckpoint(): PositioningCheckpoint {
    return {
      engine: this.engine.captureCheckpoint(),
      covariance: this.confidence.getCovariance(),
      drift: this.drift.captureCheckpoint(),
      trajectory: this.trajectory.map((p) => ({ ...p })),
      sequence: this.sequence,
      lastSensorHealth: this.lastSensorHealth,
      lastHeading: {
        ...this.lastHeading,
        gyroBiasRadPerSec: { ...this.lastHeading.gyroBiasRadPerSec },
      },
      lastCadenceSpm: this.lastCadenceSpm,
      lastStepQuality: this.lastStepQuality,
      lastWalkingState: this.lastWalkingState,
      lastFusionRejectionReason: this.lastFusionRejectionReason,
      lastEmitMonoMs: this.lastEmitMonoMs,
      versionMismatchReason: this.versionMismatchReason,
    };
  }

  restoreCheckpoint(cp: PositioningCheckpoint): void {
    this.engine.restoreCheckpoint(cp.engine);
    this.confidence.setCovariance(cp.covariance);
    this.drift.restoreCheckpoint(cp.drift);
    this.trajectory = cp.trajectory.map((p) => ({ ...p }));
    this.sequence = cp.sequence;
    this.lastSensorHealth = cp.lastSensorHealth;
    this.lastHeading = {
      ...cp.lastHeading,
      gyroBiasRadPerSec: { ...cp.lastHeading.gyroBiasRadPerSec },
    };
    this.lastCadenceSpm = cp.lastCadenceSpm;
    this.lastStepQuality = cp.lastStepQuality;
    this.lastWalkingState = cp.lastWalkingState;
    this.lastFusionRejectionReason = cp.lastFusionRejectionReason;
    this.lastEmitMonoMs = cp.lastEmitMonoMs;
    this.versionMismatchReason = cp.versionMismatchReason;
  }

  private pushTrajectoryPoint(pt: TrajectoryPoint): void {
    this.trajectory.push(pt);
    if (this.trajectory.length > this.maxTrajectoryPoints) {
      this.trajectory.shift();
    }
  }

  private buildSnapshot(
    nowMonoMs: number,
    nowUtcMs: number
  ): PositioningPipelineSnapshot {
    const state = this.engine.getState();
    const rounded = this.engine.getRoundedPosition();
    const accuracyRadiusM = this.engine.isInitialized()
      ? this.confidence.getAccuracyRadiusM()
      : 99.0;

    const driftSnap = this.drift.evaluate({
      isInitialized: state !== null,
      sensorHealth: this.lastSensorHealth,
      accuracyRadiusM,
      heading: this.lastHeading,
      x: state?.x ?? null,
      y: state?.y ?? null,
      floorBoundsM: state?.floorBoundsM ?? null,
      nowMonoMs,
    });

    const effectiveLifecycle = this.versionMismatchReason
      ? "VERSION_MISMATCH"
      : driftSnap.lifecycleState;
    const contractStatus = mapLifecycleToContractStatus(effectiveLifecycle);
    const isLost =
      contractStatus === "lost" || contractStatus === "version_mismatch";
    const confidence = isLost
      ? 0
      : this.confidence.getConfidence({
          heading: this.lastHeading,
          sensorHealth: this.lastSensorHealth,
          lastWalkingState: this.lastWalkingState,
        });

    const headingDeg =
      !isLost && state
        ? normalizeHeadingDeg(
            this.lastHeading.walkingHeadingDeg ?? state.headingDeg
          )
        : null;
    const headingAccuracyDeg =
      !isLost && state
        ? Math.min(
            180,
            Math.max(
              0,
              this.lastHeading.headingAccuracyDeg ??
                state.initialHeadingAccuracyDeg
            )
          )
        : null;

    const timestampMs = Math.max(0, Math.round(nowUtcMs));
    const currentSeq = this.sequence;

    // Strictly contract-shaped PositionEstimate (NO extra diagnostic properties).
    const estimate: PositionEstimate = {
      schema_version: SCHEMA_VERSION,
      facility_id: state?.facilityId ?? FALLBACK_ID,
      version_id: state?.versionId ?? FALLBACK_ID,
      building_id: !isLost && state ? state.buildingId : null,
      floor_id: !isLost && state ? state.floorId : null,
      target_floor_id: null,
      x: !isLost && rounded ? rounded.x : null,
      y: !isLost && rounded ? rounded.y : null,
      z_m: !isLost && rounded ? rounded.zM : null,
      heading_deg: headingDeg,
      heading_reference: state?.headingReference ?? "relative",
      accuracy_radius_m: accuracyRadiusM,
      heading_accuracy_deg: headingAccuracyDeg,
      confidence,
      source: !isLost && state ? state.source : "unknown",
      last_anchor_id: state?.lastAnchorId ?? null,
      sequence: currentSeq,
      timestamp_ms: timestampMs,
      status: contractStatus,
    };

    const diagnostics: Phase4Diagnostics = {
      lifecycleState: effectiveLifecycle,
      isInitialized: state !== null,
      initializedSource: state?.initializedSource ?? null,
      activeSource: estimate.source,
      facilityId: state?.facilityId ?? "",
      versionId: state?.versionId ?? "",
      buildingId: state?.buildingId ?? null,
      floorId: state?.floorId ?? null,
      xRoundedM: rounded?.x ?? null,
      yRoundedM: rounded?.y ?? null,
      zM: rounded?.zM ?? null,
      walkingHeadingDeg: this.lastHeading.walkingHeadingDeg ?? state?.headingDeg ?? null,
      headingReference: state?.headingReference ?? this.lastHeading.headingReference,
      headingAccuracyDeg: headingAccuracyDeg,
      stepCount: this.engine.getStepsPropagated(),
      cadenceStepsPerMin: this.lastCadenceSpm,
      lastStepQuality: this.lastStepQuality,
      accuracyRadiusM,
      confidence,
      covariance: this.confidence.getCovariance(),
      biasSigmaDeg: this.confidence.getBiasSigmaDeg(),
      largestEigenvalueM2: this.confidence.getLargestEigenvalueM2(),
      magneticHealth: this.lastHeading.magneticHealth,
      magneticFieldCheck: this.lastHeading.magneticFieldCheck,
      sensorHealth: this.lastSensorHealth,
      deviceReorientationFlag: this.lastHeading.deviceReorientationFlag,
      distanceSinceResetM: driftSnap.distanceSinceResetM,
      timeSinceResetSec: driftSnap.timeSinceResetSec,
      interruptionDurationSec: driftSnap.interruptionDurationSec,
      interruptionCount: driftSnap.interruptionCount,
      magneticDisturbanceDurationSec: driftSnap.magneticDisturbanceDurationSec,
      outOfBounds: driftSnap.outOfBounds,
      driftWarning: driftSnap.driftWarning,
      relocalizationReason: driftSnap.relocalizationReason,
      lastFusionRejectionReason: this.lastFusionRejectionReason,
      trajectory: [...this.trajectory],
      updatedAtUtcMs: timestampMs,
    };

    return { estimate, diagnostics };
  }

  private emitSnapshot(
    snap: PositioningPipelineSnapshot,
    nowMonoMs: number,
    force: boolean
  ): PositioningPipelineSnapshot {
    if (!force && nowMonoMs - this.lastEmitMonoMs < 200) return snap;
    this.lastEmitMonoMs = nowMonoMs;
    this.sequence += 1;
    const nextSnap: PositioningPipelineSnapshot = {
      estimate: { ...snap.estimate, sequence: this.sequence },
      diagnostics: snap.diagnostics,
    };
    for (const listener of this.listeners) {
      listener(nextSnap);
    }
    return nextSnap;
  }
}
