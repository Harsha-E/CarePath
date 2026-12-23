/**
 * Unified Native Observation Envelope & Gate
 *
 * Ensures every incoming barometer, ARCore, OCR, and QR observation carries
 * strict facility/bundle/session identity and monotonic timestamps.
 * Rejects stale, out-of-order, duplicate, cross-facility, and post-dispose events.
 */

export type ObservationEventType = "qr" | "barometer" | "arcore" | "ocr";

export interface ObservationEnvelope<TPayload = unknown> {
  eventType: ObservationEventType;
  facilityId: string;
  bundleVersionId: string;
  sessionId: string;
  /** Strictly monotonic event timestamp (ms) from source clock. */
  timestampMs: number;
  /** Optional per-source monotonic sequence number. */
  seq?: number;
  valid: boolean;
  payload: TPayload;
}

export class NativeObservationGate {
  private readonly facilityId: string;
  private readonly bundleVersionId: string;
  private readonly sessionId: string;
  private readonly lastTsByType = new Map<ObservationEventType, number>();
  private readonly lastSeqByType = new Map<ObservationEventType, number>();
  private disposed = false;

  constructor(params: { facilityId: string; bundleVersionId: string; sessionId: string }) {
    this.facilityId = params.facilityId;
    this.bundleVersionId = params.bundleVersionId;
    this.sessionId = params.sessionId;
  }

  accept(env: ObservationEnvelope): { accepted: boolean; reason: string } {
    if (this.disposed) return { accepted: false, reason: "SESSION_DISPOSED" };
    if (!env.valid) return { accepted: false, reason: "INVALID_OBSERVATION" };
    if (env.facilityId !== this.facilityId) return { accepted: false, reason: "FACILITY_MISMATCH" };
    if (env.bundleVersionId !== this.bundleVersionId) return { accepted: false, reason: "BUNDLE_VERSION_MISMATCH" };
    if (env.sessionId !== this.sessionId) return { accepted: false, reason: "SESSION_MISMATCH" };
    if (!Number.isFinite(env.timestampMs) || env.timestampMs < 0) {
      return { accepted: false, reason: "INVALID_TIMESTAMP" };
    }

    // Per-source sequence check catches out-of-order delivery even with equal timestamps
    if (typeof env.seq === "number") {
      const prevSeq = this.lastSeqByType.get(env.eventType);
      if (prevSeq !== undefined && env.seq <= prevSeq) {
        return { accepted: false, reason: "DUPLICATE_OR_OUT_OF_ORDER_SEQ" };
      }
      this.lastSeqByType.set(env.eventType, env.seq);
    } else {
      const prevTs = this.lastTsByType.get(env.eventType);
      if (prevTs !== undefined) {
        if (env.timestampMs === prevTs) return { accepted: false, reason: "DUPLICATE_TIMESTAMP" };
        if (env.timestampMs < prevTs) return { accepted: false, reason: "OUT_OF_ORDER_STALE" };
      }
    }

    const prevTs = this.lastTsByType.get(env.eventType);
    if (prevTs !== undefined && env.timestampMs < prevTs) {
      return { accepted: false, reason: "OUT_OF_ORDER_STALE" };
    }
    this.lastTsByType.set(env.eventType, env.timestampMs);
    return { accepted: true, reason: "ACCEPTED" };
  }

  dispose(): void {
    this.disposed = true;
    this.lastTsByType.clear();
    this.lastSeqByType.clear();
  }
}
