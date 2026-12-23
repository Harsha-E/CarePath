/**
 * Modular Walkable-Area Semantic Segmentation Interface
 *
 * Defines the canonical class taxonomy and output contract for lightweight
 * offline segmentation models (e.g. LiteRT / MediaPipe Tasks Vision WebAssembly).
 *
 * IMPORTANT SAFETY RULE:
 * A 2D camera segmentation mask is NEVER a verified navigation polygon and must
 * NEVER automatically alter the published hospital/building floor plan.
 */

export type SceneSemanticClass =
  | "floor"
  | "walkable_surface"
  | "wall"
  | "furniture"
  | "person"
  | "door"
  | "stairs"
  | "ramp"
  | "unknown";

export interface WalkableSegmentationResult {
  modelId: string;
  modelKind: "deterministic_heuristic" | "litert_on_device" | "mediapipe_wasm";
  width: number;
  height: number;
  /** Downsampled per-cell class indices matching `classLegend`. */
  mask: Uint8Array;
  classLegend: readonly SceneSemanticClass[];
  walkableCoverageRatio: number;
  confidence: number;
  latencyMs: number;
  timestampMs: number;
  /** Always false: camera masks cannot certify physical safety or legal access. */
  isVerifiedNavigationPolygon: false;
}

export interface WalkableSegmentationModel {
  readonly modelId: string;
  readonly modelKind: WalkableSegmentationResult["modelKind"];
  segmentGrayscale(luma: Uint8ClampedArray, width: number, height: number, timestampMs?: number): WalkableSegmentationResult;
}

const DEFAULT_LEGEND: readonly SceneSemanticClass[] = [
  "unknown",
  "floor",
  "walkable_surface",
  "wall",
  "furniture",
  "person",
  "door",
  "stairs",
  "ramp",
];

/**
 * Lightweight zero-dependency deterministic baseline heuristic.
 * Estimates lower-band walkable floor vs high-gradient wall/clutter regions
 * purely for UI caution hints and offline fallback when no ML model is loaded.
 * NOT an ML segmentation model — explicitly labeled `deterministic_heuristic`.
 */
export class HeuristicWalkableSegmenter implements WalkableSegmentationModel {
  readonly modelId = "heuristic-edge-band-v1";
  readonly modelKind = "deterministic_heuristic" as const;

  segmentGrayscale(
    luma: Uint8ClampedArray,
    width: number,
    height: number,
    timestampMs = Date.now()
  ): WalkableSegmentationResult {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const mask = new Uint8Array(width * height);
    let walkableCount = 0;
    let totalLum = 0;

    for (let i = 0; i < luma.length; i++) totalLum += luma[i]!;
    const meanLum = luma.length > 0 ? totalLum / luma.length : 0;

    if (meanLum < 30) {
      // Too dark — classify all pixels as unknown (0)
      return {
        modelId: this.modelId,
        modelKind: this.modelKind,
        width,
        height,
        mask,
        classLegend: DEFAULT_LEGEND,
        walkableCoverageRatio: 0,
        confidence: 0.1,
        latencyMs: Number(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0).toFixed(2)),
        timestampMs,
        isVerifiedNavigationPolygon: false,
      };
    }

    const floorStartY = Math.floor(height * 0.58);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = row + x;
        const gx = Math.abs(luma[idx + 1]! - luma[idx - 1]!);
        const gy = Math.abs(luma[idx + width]! - luma[idx - width]!);
        const grad = gx + gy;

        if (y >= floorStartY) {
          if (grad < 28) {
            mask[idx] = 2; // walkable_surface
            walkableCount += 1;
          } else {
            mask[idx] = 4; // furniture / clutter candidate
          }
        } else {
          if (gx > 35 && gy < 20) {
            mask[idx] = 6; // door jamb edge candidate
          } else if (grad > 32) {
            mask[idx] = 3; // wall edge
          } else {
            mask[idx] = 3; // wall plane
          }
        }
      }
    }

    const lowerPixels = Math.max(1, (height - floorStartY - 1) * Math.max(1, width - 2));
    const ratio = walkableCount / lowerPixels;
    const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();

    return {
      modelId: this.modelId,
      modelKind: this.modelKind,
      width,
      height,
      mask,
      classLegend: DEFAULT_LEGEND,
      walkableCoverageRatio: Number(ratio.toFixed(3)),
      confidence: Number(Math.min(0.65, 0.25 + (meanLum / 255) * 0.35).toFixed(2)),
      latencyMs: Number((t1 - t0).toFixed(2)),
      timestampMs,
      isVerifiedNavigationPolygon: false,
    };
  }
}
