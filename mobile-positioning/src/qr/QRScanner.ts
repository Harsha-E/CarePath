import type { QrScannerEngine } from "../types/qr.ts";

export interface BarcodeDetectorLike {
  detect(source: unknown): Promise<Array<{ rawValue?: string }>>;
}

export interface BarcodeDetectorConstructorLike {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

export interface FrameImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export type JsQrDecoderFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { inversionAttempts?: "dontInvert" | "onlyInvert" | "attemptBoth" | "invertFirst" }
) => { data: string } | null;

export interface QRScannerOptions {
  /** Minimum interval (ms) between consecutive detections of the same QR string. */
  duplicateDebounceMs?: number;
  /** Optional injected BarcodeDetector constructor for testing. */
  barcodeDetectorCtor?: BarcodeDetectorConstructorLike | null;
  /** Optional injected lazy jsqr loader for deterministic testing. */
  loadJsQr?: () => Promise<JsQrDecoderFn>;
  /** Monotonic clock (ms) for debounce checks. */
  nowMonotonicMs?: () => number;
}

export interface ScanDetectionResult {
  rawText: string;
  engine: QrScannerEngine;
  timestampMonotonicMs: number;
}

const DEFAULT_DEBOUNCE_MS = 3000;

async function defaultLoadJsQr(): Promise<JsQrDecoderFn> {
  const mod = await import("jsqr");
  const decoder = (mod as { default?: JsQrDecoderFn }).default ?? (mod as unknown as JsQrDecoderFn);
  if (typeof decoder !== "function") {
    throw new Error("Failed to load jsqr decoder function.");
  }
  return decoder;
}

/**
 * Event-driven QR frame decoder using:
 * 1. Native `BarcodeDetector` (`formats: ["qr_code"]`) when supported.
 * 2. Lazy dynamic `jsqr` fallback when native QR detection is unavailable.
 *
 * Includes duplicate-scan debounce so a stationary sticker does not trigger
 * repeated relocalizations. Keeps parsing/resolution decoupled.
 */
export class QRScanner {
  private readonly duplicateDebounceMs: number;
  private readonly injectedBarcodeDetector: BarcodeDetectorConstructorLike | null | undefined;
  private readonly loadJsQr: () => Promise<JsQrDecoderFn>;
  private readonly nowMonotonicMs: () => number;

  private activeEngine: QrScannerEngine | null = null;
  private barcodeDetector: BarcodeDetectorLike | null = null;
  private jsQrDecoder: JsQrDecoderFn | null = null;

  private lastRawText: string | null = null;
  private lastDetectedMonoMs = -Infinity;
  private disposed = false;

  constructor(options: QRScannerOptions = {}) {
    this.duplicateDebounceMs = options.duplicateDebounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.injectedBarcodeDetector = options.barcodeDetectorCtor;
    this.loadJsQr = options.loadJsQr ?? defaultLoadJsQr;
    this.nowMonotonicMs =
      options.nowMonotonicMs ??
      (() => (typeof performance !== "undefined" ? performance.now() : 0));
  }

  getActiveEngine(): QrScannerEngine {
    return this.activeEngine ?? "unavailable";
  }

  async initialize(): Promise<QrScannerEngine> {
    if (this.disposed) return "unavailable";
    if (this.activeEngine) return this.activeEngine;

    const ctor = this.resolveBarcodeDetectorCtor();
    if (ctor) {
      try {
        let supportsQr = true;
        if (typeof ctor.getSupportedFormats === "function") {
          const formats = await ctor.getSupportedFormats();
          supportsQr = formats.includes("qr_code");
        }
        if (supportsQr) {
          this.barcodeDetector = new ctor({ formats: ["qr_code"] });
          this.activeEngine = "barcode_detector";
          return this.activeEngine;
        }
      } catch {
        // Fall through to lazy jsqr fallback.
      }
    }

    try {
      this.jsQrDecoder = await this.loadJsQr();
      this.activeEngine = "jsqr";
      return this.activeEngine;
    } catch {
      this.activeEngine = "unavailable";
      return this.activeEngine;
    }
  }

  resetDebounce(): void {
    this.lastRawText = null;
    this.lastDetectedMonoMs = -Infinity;
  }

  /**
   * Scan a single video frame (`source` for BarcodeDetector, `imageData` for jsqr).
   * Returns `null` if no QR is found, scanning is unavailable, or duplicate is debounced.
   */
  async scanFrame(params: {
    source?: unknown;
    imageData?: FrameImageData | null;
    bypassDebounce?: boolean;
  }): Promise<ScanDetectionResult | null> {
    if (this.disposed) return null;
    const engine = await this.initialize();
    if (engine === "unavailable") return null;

    let rawText: string | null = null;

    if (engine === "barcode_detector" && this.barcodeDetector && params.source) {
      const results = await this.barcodeDetector.detect(params.source);
      const first = results.find(
        (r) => typeof r.rawValue === "string" && r.rawValue.trim().length > 0
      );
      rawText = first?.rawValue ?? null;
    } else if (engine === "jsqr" && this.jsQrDecoder && params.imageData) {
      const { data, width, height } = params.imageData;
      if (width > 0 && height > 0 && data.length >= width * height * 4) {
        const result = this.jsQrDecoder(data, width, height, {
          inversionAttempts: "attemptBoth",
        });
        rawText = result?.data && result.data.trim().length > 0 ? result.data : null;
      }
    }

    if (!rawText) return null;

    const nowMono = this.nowMonotonicMs();
    if (
      !params.bypassDebounce &&
      this.lastRawText === rawText &&
      nowMono - this.lastDetectedMonoMs < this.duplicateDebounceMs
    ) {
      return null;
    }

    this.lastRawText = rawText;
    this.lastDetectedMonoMs = nowMono;
    return { rawText, engine, timestampMonotonicMs: nowMono };
  }

  dispose(): void {
    this.disposed = true;
    this.barcodeDetector = null;
    this.jsQrDecoder = null;
    this.activeEngine = null;
    this.resetDebounce();
  }

  private resolveBarcodeDetectorCtor(): BarcodeDetectorConstructorLike | null {
    if (this.injectedBarcodeDetector !== undefined) {
      return this.injectedBarcodeDetector;
    }
    if (typeof window !== "undefined" && "BarcodeDetector" in window) {
      return (
        window as unknown as { BarcodeDetector?: BarcodeDetectorConstructorLike }
      ).BarcodeDetector ?? null;
    }
    return null;
  }
}
