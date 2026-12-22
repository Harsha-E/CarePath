import {
  SCHEMA_VERSION,
  normalizeHeadingDeg,
  type PositionEstimate,
} from "../contracts/reexports.ts";
import { mapLifecycleToContractStatus } from "../types/lifecycle.ts";
import type {
  ConfidenceConfig,
  DriftThresholds,
  Phase4Diagnostics,
  PoseInitParams,
  PositioningPipelineSnapshot,
  SensorFusionConfig,
  TrajectoryPoint,
} from "../types/pdr.ts";
import type { HeadingSnapshot } from "../types/heading.ts";
import type { SensorStreamHealth } from "../types/sensors.ts";
import type { StepEvent, StepLengthEstimate } from "../types/steps.ts";
import { DriftMonitor } from "./DriftMonitor.ts";
import { PDRPositionEngine, roundMm } from "./PDRPositionEngine.ts";
import { PositionConfidenceManager } from "./PositionConfidenceManager.ts";
import { SensorFusion } from "./SensorFusion.ts";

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

    const contractStatus = mapLifecycleToContractStatus(driftSnap.lifecycleState);
    const isLost = contractStatus === "lost";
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
      lifecycleState: driftSnap.lifecycleState,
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
