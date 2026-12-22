/**
 * Pipeline: Real-Time Camera Scene Analyzer (Door Candidate & Clearance Heuristic)
 *
 * Performs lightweight on-device Sobel vertical-edge & lower-path clutter analysis
 * on a downsampled 160x120 frame (~4 Hz) directly from the live video feed.
 *
 * HONESTY NOTICE:
 * This is a deterministic optical heuristic (NOT a certified safety/ML detector).
 * Always verify physical doors, stairs, and obstacles directly with your eyes.
 */

export type SceneTraversalStatus =
  | "DOOR_CANDIDATE"
  | "CLEAR_PASSAGE"
  | "OBSTACLE_CAUTION"
  | "LOW_LIGHT_UNKNOWN";

export interface SceneAnalysisResult {
  status: SceneTraversalStatus;
  confidence: number;
  meanLuminance: number;
  verticalEdgePeakLeftX: number | null;
  verticalEdgePeakRightX: number | null;
  estimatedDoorSpanRatio: number | null;
  floorClutterRatio: number;
  message: string;
}

const PROC_W = 160;
const PROC_H = 120;

export function analyzeGrayscaleFrame(
  luma: Uint8ClampedArray,
  width: number,
  height: number
): SceneAnalysisResult {
  let sumLum = 0;
  for (let i = 0; i < luma.length; i += 1) sumLum += luma[i]!;
  const meanLuminance = luma.length > 0 ? sumLum / luma.length : 0;

  if (meanLuminance < 32) {
    return {
      status: "LOW_LIGHT_UNKNOWN",
      confidence: 0.15,
      meanLuminance: Number(meanLuminance.toFixed(1)),
      verticalEdgePeakLeftX: null,
      verticalEdgePeakRightX: null,
      estimatedDoorSpanRatio: null,
      floorClutterRatio: 0,
      message: "Too dark for reliable optical scan — follow blueprint arrow & visually confirm.",
    };
  }

  // 1. Vertical edge projection across middle doorway band (y: 18% .. 76%)
  const yStart = Math.floor(height * 0.18);
  const yEnd = Math.floor(height * 0.76);
  const colEdges = new Float32Array(width);
  for (let y = yStart; y < yEnd; y += 1) {
    const row = y * width;
    for (let x = 2; x < width - 2; x += 1) {
      const gx = Math.abs(luma[row + x + 1]! - luma[row + x - 1]!);
      if (gx > 22) colEdges[x] += gx;
    }
  }

  const bandH = Math.max(1, yEnd - yStart);
  const leftMin = Math.floor(width * 0.12);
  const midX = Math.floor(width * 0.5);
  const rightMax = Math.floor(width * 0.88);

  let leftX = -1;
  let leftScore = 0;
  for (let x = leftMin; x < midX - 4; x += 1) {
    const s = colEdges[x]! / bandH;
    if (s > leftScore) {
      leftScore = s;
      leftX = x;
    }
  }

  let rightX = -1;
  let rightScore = 0;
  for (let x = midX + 4; x < rightMax; x += 1) {
    const s = colEdges[x]! / bandH;
    if (s > rightScore) {
      rightScore = s;
      rightX = x;
    }
  }

  // 2. Lower-path clearance / clutter density (y: 72% .. 95%, x: 25% .. 75%)
  const fyStart = Math.floor(height * 0.72);
  const fyEnd = Math.floor(height * 0.95);
  const fxStart = Math.floor(width * 0.25);
  const fxEnd = Math.floor(width * 0.75);
  let strongFloorEdges = 0;
  let floorPixels = 0;
  for (let y = fyStart; y < fyEnd; y += 1) {
    const row = y * width;
    for (let x = fxStart; x < fxEnd; x += 1) {
      const gx = Math.abs(luma[row + x + 1]! - luma[row + x - 1]!);
      const gy = Math.abs(luma[row + x + width]! - luma[row + x - width]!);
      if (gx + gy > 38) strongFloorEdges += 1;
      floorPixels += 1;
    }
  }
  const floorClutterRatio = floorPixels > 0 ? strongFloorEdges / floorPixels : 0;

  const hasDoorJambPair = leftX >= 0 && rightX >= 0 && leftScore >= 16 && rightScore >= 16;
  const doorSpanRatio = hasDoorJambPair ? (rightX - leftX) / width : null;

  if (floorClutterRatio > 0.26) {
    return {
      status: "OBSTACLE_CAUTION",
      confidence: Number(Math.min(0.78, 0.4 + floorClutterRatio).toFixed(2)),
      meanLuminance: Number(meanLuminance.toFixed(1)),
      verticalEdgePeakLeftX: hasDoorJambPair ? Number((leftX / width).toFixed(3)) : null,
      verticalEdgePeakRightX: hasDoorJambPair ? Number((rightX / width).toFixed(3)) : null,
      estimatedDoorSpanRatio: doorSpanRatio ? Number(doorSpanRatio.toFixed(3)) : null,
      floorClutterRatio: Number(floorClutterRatio.toFixed(3)),
      message: "Texture/obstacle detected in lower path — proceed carefully & look ahead.",
    };
  }

  if (hasDoorJambPair && doorSpanRatio !== null && doorSpanRatio >= 0.14 && doorSpanRatio <= 0.68) {
    return {
      status: "DOOR_CANDIDATE",
      confidence: Number(Math.min(0.76, (leftScore + rightScore) / 90).toFixed(2)),
      meanLuminance: Number(meanLuminance.toFixed(1)),
      verticalEdgePeakLeftX: Number((leftX / width).toFixed(3)),
      verticalEdgePeakRightX: Number((rightX / width).toFixed(3)),
      estimatedDoorSpanRatio: Number(doorSpanRatio.toFixed(3)),
      floorClutterRatio: Number(floorClutterRatio.toFixed(3)),
      message: "Vertical doorway frame candidate detected ahead — visually verify if open.",
    };
  }

  return {
    status: "CLEAR_PASSAGE",
    confidence: Number(Math.max(0.35, 0.72 - floorClutterRatio).toFixed(2)),
    meanLuminance: Number(meanLuminance.toFixed(1)),
    verticalEdgePeakLeftX: null,
    verticalEdgePeakRightX: null,
    estimatedDoorSpanRatio: null,
    floorClutterRatio: Number(floorClutterRatio.toFixed(3)),
    message: "Open corridor view ahead (heuristic scan — follow arrow & confirm visually).",
  };
}

export function analyzeVideoElementFrame(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement
): SceneAnalysisResult | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  scratchCanvas.width = PROC_W;
  scratchCanvas.height = PROC_H;
  const ctx = scratchCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, PROC_W, PROC_H);
  const rgba = ctx.getImageData(0, 0, PROC_W, PROC_H).data;
  const luma = new Uint8ClampedArray(PROC_W * PROC_H);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 1) {
    luma[j] = Math.round(0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!);
  }
  return analyzeGrayscaleFrame(luma, PROC_W, PROC_H);
}
