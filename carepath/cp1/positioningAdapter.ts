/**
 * CarePath CP-1 implementation of the canonical PositioningAdapter interface.
 */

import type { PositionEstimate, PositioningAdapter } from "../../contracts/ts/index.ts";
import { AnchorResolver } from "./anchorResolver.ts";
import {
  loadVerifiedBundle,
  type LoadBundleOptions,
  type LoadedBundle,
} from "./bundleLoader.ts";
import { CarePathError } from "./errors.ts";
import {
  buildLostEstimate,
  buildQrAnchorEstimate,
  buildVersionMismatchEstimate,
} from "./positionEstimate.ts";

export interface CarePathPositioningAdapterOptions extends LoadBundleOptions {
  requireVerifiedAnchor?: boolean;
}

export class CarePathPositioningAdapter implements PositioningAdapter {
  private readonly listeners = new Set<(estimate: PositionEstimate) => void>();
  private readonly options: CarePathPositioningAdapterOptions;
  private activeBundle: LoadedBundle | null = null;
  private resolver: AnchorResolver | null = null;
  private currentEstimate: PositionEstimate | null = null;
  private sequence = 0;

  constructor(options: CarePathPositioningAdapterOptions = {}) {
    this.options = options;
  }

  subscribe(listener: (estimate: PositionEstimate) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getCurrentEstimate(): PositionEstimate | null {
    return this.currentEstimate;
  }

  getActiveBundle(): LoadedBundle | null {
    return this.activeBundle;
  }

  async setActiveBundle(manifestPath: string, bundleVersionId: string): Promise<void> {
    const bundle = await loadVerifiedBundle(manifestPath, this.options);
    if (bundle.manifest.version_id !== bundleVersionId) {
      throw new CarePathError(
        "BUNDLE_IDENTITY_MISMATCH",
        `Loaded bundle version '${bundle.manifest.version_id}' does not match requested '${bundleVersionId}'`,
        { expected: bundleVersionId, actual: bundle.manifest.version_id }
      );
    }
    this.activeBundle = bundle;
    this.resolver = new AnchorResolver(bundle);
    this.sequence = 0;
    this.currentEstimate = null;
  }

  notifyAnchorScanned(anchorId: string): void {
    const { bundle, resolver } = this.requireActiveBundle();
    const resolved = resolver.resolveAnchorId(anchorId, {
      requireVerifiedAnchor: this.options.requireVerifiedAnchor,
    });
    const estimate = buildQrAnchorEstimate(
      bundle.manifest.facility_id,
      bundle.manifest.version_id,
      resolved,
      { sequence: this.nextSequence() }
    );
    this.emit(estimate);
  }

  /**
   * Handle a full raw QR scan string (canonical JSON payload or deep-link URL).
   * Returns and emits a canonical PositionEstimate (tracking, low_confidence, or version_mismatch).
   */
  handleQrScan(rawQr: string): PositionEstimate {
    const { bundle, resolver } = this.requireActiveBundle();
    const resolution = resolver.resolveRaw(rawQr, {
      requireVerifiedAnchor: this.options.requireVerifiedAnchor,
    });

    const estimate =
      resolution.status === "version_mismatch"
        ? buildVersionMismatchEstimate(
            bundle.manifest.facility_id,
            bundle.manifest.version_id,
            resolution,
            { sequence: this.nextSequence() }
          )
        : buildQrAnchorEstimate(
            bundle.manifest.facility_id,
            bundle.manifest.version_id,
            resolution,
            { sequence: this.nextSequence() }
          );

    this.emit(estimate);
    return estimate;
  }

  emitLost(lastAnchorId: string | null = null): PositionEstimate {
    const { bundle } = this.requireActiveBundle();
    const estimate = buildLostEstimate(
      bundle.manifest.facility_id,
      bundle.manifest.version_id,
      lastAnchorId ?? this.currentEstimate?.last_anchor_id ?? null,
      { sequence: this.nextSequence() }
    );
    this.emit(estimate);
    return estimate;
  }

  private requireActiveBundle(): { bundle: LoadedBundle; resolver: AnchorResolver } {
    if (!this.activeBundle || !this.resolver) {
      throw new CarePathError(
        "NO_ACTIVE_BUNDLE",
        "No verified facility bundle is active. Call setActiveBundle() first."
      );
    }
    return { bundle: this.activeBundle, resolver: this.resolver };
  }

  private nextSequence(): number {
    return this.sequence++;
  }

  private emit(estimate: PositionEstimate): void {
    this.currentEstimate = estimate;
    for (const listener of this.listeners) {
      listener(estimate);
    }
  }
}
