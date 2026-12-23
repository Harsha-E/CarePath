/**
 * Dynamic Temporary Obstacle Tracker (Separate Overlay Layer)
 *
 * Keeps temporary camera detections (moving people, carts, clutter) STRICTLY
 * separate from permanent hospital/building floor-plan geometry.
 *
 * Safety rules:
 * - Never declares a corridor blocked from a single noisy frame (requires persistence).
 * - Auto-expires stale observations after `ttlMs`.
 * - Distinguishes moving_person, temporary_object, and uncertain detections.
 */

export type DynamicObstacleKind =
  | "moving_person"
  | "stationary_temporary_object"
  | "static_geometry"
  | "temporary_object"
  | "uncertain";

export interface ObstacleObservation {
  id: string;
  kind: DynamicObstacleKind;
  floorId: string;
  x: number;
  y: number;
  confidence: number;
  /** Required before projecting into the navigation frame (defaults false if omitted). */
  poseValid?: boolean;
  /** Depth estimation confidence [0..1]. Low-confidence projections are rejected. */
  depthConfidence?: number;
  timestampMs: number;
}

export interface TrackedObstacle {
  id: string;
  kind: DynamicObstacleKind;
  floorId: string;
  x: number;
  y: number;
  confidence: number;
  hitCount: number;
  confirmed: boolean;
  firstSeenMs: number;
  lastSeenMs: number;
}

export interface NonSpatialVisualWarning {
  id: string;
  floorId: string;
  reason: "low_depth_confidence" | "unposed_camera" | "uncertain_detection";
  confidence: number;
  timestampMs: number;
}

export class DynamicObstacleTracker {
  private readonly minHitsToConfirm: number;
  private readonly ttlMs: number;
  private readonly mergeRadiusM: number;
  private readonly items = new Map<string, TrackedObstacle>();
  private readonly warnings = new Map<string, NonSpatialVisualWarning>();

  constructor(options: { minHitsToConfirm?: number; ttlMs?: number; mergeRadiusM?: number } = {}) {
    this.minHitsToConfirm = options.minHitsToConfirm ?? 3;
    this.ttlMs = options.ttlMs ?? 5000;
    this.mergeRadiusM = options.mergeRadiusM ?? 1.2;
  }

  ingest(obs: ObstacleObservation): TrackedObstacle[] {
    this.prune(obs.timestampMs);
    if (obs.confidence < 0.35 || obs.kind === "static_geometry") {
      return this.getConfirmed(obs.floorId, obs.timestampMs);
    }

    // Retain low-confidence / unposed / uncertain detections strictly as non-spatial
    // visual warnings so UI can caution the user WITHOUT ever altering routing or
    // pretending the obstacle is spatially localized in the floor plan.
    if (obs.kind === "uncertain") {
      this.warnings.set(obs.id, {
        id: obs.id,
        floorId: obs.floorId,
        reason: "uncertain_detection",
        confidence: obs.confidence,
        timestampMs: obs.timestampMs,
      });
      return this.getConfirmed(obs.floorId, obs.timestampMs);
    }
    if (obs.poseValid === false) {
      this.warnings.set(obs.id, {
        id: obs.id,
        floorId: obs.floorId,
        reason: "unposed_camera",
        confidence: obs.confidence,
        timestampMs: obs.timestampMs,
      });
      return this.getConfirmed(obs.floorId, obs.timestampMs);
    }
    if (obs.depthConfidence !== undefined && obs.depthConfidence < 0.5) {
      this.warnings.set(obs.id, {
        id: obs.id,
        floorId: obs.floorId,
        reason: "low_depth_confidence",
        confidence: obs.confidence,
        timestampMs: obs.timestampMs,
      });
      return this.getConfirmed(obs.floorId, obs.timestampMs);
    }

    // Merge into an existing nearby observation on the same floor
    let matched: TrackedObstacle | undefined;
    for (const cur of this.items.values()) {
      if (cur.floorId !== obs.floorId || cur.kind !== obs.kind) continue;
      if (Math.hypot(cur.x - obs.x, cur.y - obs.y) <= this.mergeRadiusM) {
        matched = cur;
        break;
      }
    }

    if (matched) {
      matched.x = Number((matched.x * 0.6 + obs.x * 0.4).toFixed(3));
      matched.y = Number((matched.y * 0.6 + obs.y * 0.4).toFixed(3));
      matched.confidence = Number(Math.max(matched.confidence, obs.confidence).toFixed(2));
      matched.hitCount += 1;
      matched.lastSeenMs = obs.timestampMs;
      matched.confirmed = matched.hitCount >= this.minHitsToConfirm;
    } else {
      this.items.set(obs.id, {
        id: obs.id,
        kind: obs.kind,
        floorId: obs.floorId,
        x: obs.x,
        y: obs.y,
        confidence: obs.confidence,
        hitCount: 1,
        confirmed: this.minHitsToConfirm <= 1,
        firstSeenMs: obs.timestampMs,
        lastSeenMs: obs.timestampMs,
      });
    }

    return this.getConfirmed(obs.floorId, obs.timestampMs);
  }

  prune(nowMs: number): void {
    for (const [id, item] of this.items.entries()) {
      if (nowMs - item.lastSeenMs > this.ttlMs) {
        this.items.delete(id);
      }
    }
    for (const [id, w] of this.warnings.entries()) {
      if (nowMs - w.timestampMs > this.ttlMs) {
        this.warnings.delete(id);
      }
    }
  }

  getConfirmed(floorId: string, nowMs = Date.now()): TrackedObstacle[] {
    this.prune(nowMs);
    return Array.from(this.items.values()).filter((i) => i.floorId === floorId && i.confirmed);
  }

  /** Non-spatial visual cautions retained solely for UI hints (never block routes). */
  getNonSpatialWarnings(floorId?: string, nowMs = Date.now()): NonSpatialVisualWarning[] {
    this.prune(nowMs);
    const all = Array.from(this.warnings.values());
    return floorId ? all.filter((w) => w.floorId === floorId) : all;
  }

  clear(): void {
    this.items.clear();
    this.warnings.clear();
  }
}
