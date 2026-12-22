import {
  SCHEMA_VERSION,
  normalizeHeadingDeg,
  type PositionEstimate,
  type PositioningAdapter,
} from "../contracts/reexports.ts";
import type { HeadingPipeline } from "../pdr/HeadingPipeline.ts";
import type { PositioningPipeline } from "../pdr/PositioningPipeline.ts";
import { PositionCorrectionManager } from "../qr/PositionCorrectionManager.ts";
import { QRAnchorResolver } from "../qr/QRAnchorResolver.ts";
import type { BundleProvider } from "../types/bundle.ts";
import type {
  AnchorCorrectionResult,
  QrRelocalizationDiagnostics,
} from "../types/qr.ts";
import { BundleIntegrationError } from "./bundleIntegrity.ts";

const OPAQUE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

export interface AdapterDiagnostics {
  activeSourceMode: "mock_fixture" | "live_bundle" | "none";
  activeFacilityId: string | null;
  activeBundleVersionId: string | null;
  lastBundleError: { code: string; message: string } | null;
  lastAnchorNotificationResult: AnchorCorrectionResult | null;
  qrDiagnostics: QrRelocalizationDiagnostics;
  subscriberCount: number;
  disposed: boolean;
}

export interface CarePathIntegrationAdapterOptions {
  bundleProvider: BundleProvider;
  positioningPipeline: PositioningPipeline;
  headingPipeline: HeadingPipeline;
  /** Optional shared resolver/correction manager (avoids duplicate engines). */
  resolver?: QRAnchorResolver;
  correctionManager?: PositionCorrectionManager;
}

function sanitizeEstimate(
  raw: PositionEstimate,
  nextSequence: number
): PositionEstimate {
  // Emit strictly canonical contract fields only — no undocumented properties.
  return {
    schema_version: SCHEMA_VERSION,
    facility_id: raw.facility_id,
    version_id: raw.version_id,
    building_id: raw.building_id,
    floor_id: raw.floor_id,
    target_floor_id: raw.target_floor_id ?? null,
    x: raw.x,
    y: raw.y,
    z_m: raw.z_m ?? null,
    heading_deg:
      raw.heading_deg !== null ? normalizeHeadingDeg(raw.heading_deg) : null,
    heading_reference: raw.heading_reference ?? "relative",
    accuracy_radius_m: Math.max(0, raw.accuracy_radius_m),
    heading_accuracy_deg: raw.heading_accuracy_deg,
    confidence: Math.max(0, Math.min(1, raw.confidence)),
    source: raw.source,
    last_anchor_id: raw.last_anchor_id,
    sequence: nextSequence,
    timestamp_ms: Math.max(0, Math.round(raw.timestamp_ms)),
    status: raw.status,
  };
}

/**
 * Production integration boundary implementing the exact canonical CarePath
 * `PositioningAdapter` interface without altering `contracts/ts/index.ts`.
 *
 * Module-only helpers (`getDiagnostics`, `getActiveSourceMode`, `dispose`) are
 * kept strictly separate from the canonical contract interface.
 */
export class CarePathIntegrationAdapter implements PositioningAdapter {
  private readonly bundleProvider: BundleProvider;
  private readonly positioningPipeline: PositioningPipeline;
  private readonly resolver: QRAnchorResolver;
  private readonly correctionManager: PositionCorrectionManager;

  private readonly subscribers = new Set<(estimate: PositionEstimate) => void>();
  private readonly unsubPipeline: () => void;

  private currentEstimate: PositionEstimate | null = null;
  private lastSequence = -1;
  private lastBundleError: { code: string; message: string } | null = null;
  private lastAnchorResult: AnchorCorrectionResult | null = null;
  private disposed = false;

  constructor(options: CarePathIntegrationAdapterOptions) {
    this.bundleProvider = options.bundleProvider;
    this.positioningPipeline = options.positioningPipeline;
    this.resolver =
      options.resolver ?? new QRAnchorResolver(options.bundleProvider);
    this.correctionManager =
      options.correctionManager ??
      new PositionCorrectionManager({
        resolver: this.resolver,
        positioningPipeline: options.positioningPipeline,
        headingPipeline: options.headingPipeline,
      });

    this.unsubPipeline = this.positioningPipeline.subscribe({
      onSnapshot: (snap) => {
        if (this.disposed) return;
        this.publishEstimate(snap.estimate);
      },
    });
  }

  subscribe(listener: (estimate: PositionEstimate) => void): () => void {
    if (this.disposed) {
      return () => {};
    }
    this.subscribers.add(listener);
    if (this.currentEstimate !== null) {
      listener({ ...this.currentEstimate });
    }
    return () => {
      this.subscribers.delete(listener);
    };
  }

  getCurrentEstimate(): PositionEstimate | null {
    return this.currentEstimate ? { ...this.currentEstimate } : null;
  }

  /**
   * Canonical void contract notification invoked by the host when an anchor is
   * scanned externally. Routes through the exact same `QRAnchorResolver` +
   * atomic `PositionCorrectionManager` path with origin `"host_notification"`.
   * Fails safely without unhandled throws or partial state mutation.
   */
  notifyAnchorScanned(anchorId: string): void {
    if (this.disposed) return;

    if (
      typeof anchorId !== "string" ||
      anchorId.length < 2 ||
      anchorId.length > 128 ||
      !OPAQUE_ID_RE.test(anchorId)
    ) {
      this.lastAnchorResult = {
        applied: false,
        code: "VALIDATION_FAILED",
        message: `Invalid anchorId '${String(anchorId)}'.`,
      };
      return;
    }

    try {
      const active = this.bundleProvider.getActiveBundle();
      if (!active) {
        this.lastAnchorResult = {
          applied: false,
          code: "NO_ACTIVE_BUNDLE",
          message: "No verified facility bundle is active.",
        };
        return;
      }

      const anchor = active.qrAnchors.anchors.find((a) => a.id === anchorId);
      if (!anchor) {
        this.lastAnchorResult = {
          applied: false,
          code: "UNKNOWN_ANCHOR",
          message: `Anchor '${anchorId}' was not found in active bundle '${active.manifest.version_id}'.`,
        };
        return;
      }

      const res = this.correctionManager.processRawScan(
        JSON.stringify(anchor.qr_payload),
        "host_notification"
      );
      this.lastAnchorResult = res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastAnchorResult = {
        applied: false,
        code: "COMMIT_FAILED",
        message: msg,
      };
    }
  }

  /**
   * Load and atomically activate a verified facility bundle.
   * - Never silently falls back to mock data.
   * - Preserves a previously valid active bundle on failure.
   * - Transitions pipeline to `version_mismatch` if no valid bundle exists.
   */
  async setActiveBundle(
    manifestUrl: string,
    bundleVersionId: string
  ): Promise<void> {
    if (this.disposed) {
      throw new BundleIntegrationError(
        "UNKNOWN_ERROR",
        "CarePathIntegrationAdapter has been disposed."
      );
    }

    const hadValidBundle = this.bundleProvider.getActiveBundle() !== null;
    try {
      await this.bundleProvider.loadBundle(manifestUrl, bundleVersionId);
      this.lastBundleError = null;
    } catch (err) {
      const typed =
        err instanceof BundleIntegrationError
          ? err
          : new BundleIntegrationError(
              "UNKNOWN_ERROR",
              err instanceof Error ? err.message : String(err)
            );
      this.lastBundleError = { code: typed.code, message: typed.message };

      if (!hadValidBundle) {
        this.positioningPipeline.setVersionMismatch(typed.message);
      }
      throw typed;
    }
  }

  // --- Module-only helpers (NOT part of canonical PositioningAdapter) ---

  getActiveSourceMode(): "mock_fixture" | "live_bundle" | "none" {
    return this.bundleProvider.getActiveBundle()?.sourceMode ?? "none";
  }

  getDiagnostics(): AdapterDiagnostics {
    const active = this.bundleProvider.getActiveBundle();
    return {
      activeSourceMode: active?.sourceMode ?? "none",
      activeFacilityId: active?.facility.facility_id ?? null,
      activeBundleVersionId: active?.manifest.version_id ?? null,
      lastBundleError: this.lastBundleError ? { ...this.lastBundleError } : null,
      lastAnchorNotificationResult: this.lastAnchorResult,
      qrDiagnostics: this.correctionManager.getDiagnostics(),
      subscriberCount: this.subscribers.size,
      disposed: this.disposed,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubPipeline();
    this.subscribers.clear();
  }

  private publishEstimate(raw: PositionEstimate): void {
    const candidateSeq =
      typeof raw.sequence === "number" && Number.isInteger(raw.sequence)
        ? raw.sequence
        : this.lastSequence + 1;
    const nextSeq =
      candidateSeq > this.lastSequence ? candidateSeq : this.lastSequence + 1;
    this.lastSequence = nextSeq;

    const clean = sanitizeEstimate(raw, nextSeq);
    this.currentEstimate = clean;
    for (const listener of this.subscribers) {
      listener({ ...clean });
    }
  }
}
