/**
 * Replayable Positioning & Scene-Understanding Benchmark Harness
 *
 * Strictly distinguishes `synthetic_replay` results from real-device Android
 * hardware tests — never misrepresents synthetic tests as real-world accuracy.
 */

import { AdaptivePdrEngine } from "./adaptivePdr.ts";
import { DynamicObstacleTracker } from "./sceneObstacles.ts";
import { HeuristicWalkableSegmenter } from "./walkableSegmentation.ts";

export interface ReplayBenchmarkReport {
  dataSource: "synthetic_replay";
  pdrDetectedSteps: number;
  pdrExpectedSteps: number;
  pdrStepRecallPct: number;
  pdrTotalDistanceM: number;
  pdrDriftPer10mM: number;
  obstacleFalsePositiveConfirmed: number;
  obstacleTruePositiveConfirmed: number;
  walkableSegmentLatencyMs: number;
  walkableCoverageRatio: number;
  realDeviceVerified: false;
  note: string;
}

export function runSyntheticReplayBenchmark(): ReplayBenchmarkReport {
  // 1. Replay 10 clean walking strides (~0.72 m each = 7.2 m reference path)
  const pdr = new AdaptivePdrEngine();
  const expectedSteps = 10;
  let detected = 0;
  for (let s = 0; s < expectedSteps; s++) {
    const base = 1000 + s * 600;
    pdr.processSample(0, 0, 8.2, base);
    const ev = pdr.processSample(0, 0, 12.4, base + 120);
    if (ev) detected += 1;
    pdr.processSample(0, 0, 9.8, base + 300);
  }
  const summary = pdr.getSummary();
  const refDistM = expectedSteps * 0.72;
  const driftPer10m = refDistM > 0 ? Math.abs(summary.totalDistanceM - refDistM) * (10 / refDistM) : 0;

  // 2. Verify single noisy frame does NOT trigger obstacle confirmation, while 3 persistent frames DO
  const tracker = new DynamicObstacleTracker({ minHitsToConfirm: 3, ttlMs: 3000 });
  tracker.ingest({ id: "noise", kind: "moving_person", floorId: "flr_test", x: 5, y: 5, confidence: 0.65, poseValid: true, depthConfidence: 0.8, timestampMs: 1000 });
  const fp = tracker.getConfirmed("flr_test", 1100).length;

  tracker.ingest({ id: "p1", kind: "stationary_temporary_object", floorId: "flr_test", x: 12, y: 12, confidence: 0.78, poseValid: true, depthConfidence: 0.85, timestampMs: 2000 });
  tracker.ingest({ id: "p2", kind: "stationary_temporary_object", floorId: "flr_test", x: 12.1, y: 12.0, confidence: 0.8, poseValid: true, depthConfidence: 0.86, timestampMs: 2300 });
  tracker.ingest({ id: "p3", kind: "stationary_temporary_object", floorId: "flr_test", x: 12.0, y: 12.1, confidence: 0.82, poseValid: true, depthConfidence: 0.88, timestampMs: 2600 });
  const tp = tracker.getConfirmed("flr_test", 2700).length;

  // 3. Benchmark heuristic walkable segmenter on a clean synthetic 80x60 corridor frame
  const w = 80;
  const h = 60;
  const luma = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      luma[y * w + x] = y >= h * 0.58 ? 190 : 120;
    }
  }
  const seg = new HeuristicWalkableSegmenter().segmentGrayscale(luma, w, h, 3000);

  return {
    dataSource: "synthetic_replay",
    pdrDetectedSteps: detected,
    pdrExpectedSteps: expectedSteps,
    pdrStepRecallPct: Number(((detected / expectedSteps) * 100).toFixed(1)),
    pdrTotalDistanceM: summary.totalDistanceM,
    pdrDriftPer10mM: Number(driftPer10m.toFixed(2)),
    obstacleFalsePositiveConfirmed: fp,
    obstacleTruePositiveConfirmed: tp,
    walkableSegmentLatencyMs: seg.latencyMs,
    walkableCoverageRatio: seg.walkableCoverageRatio,
    realDeviceVerified: false,
    note: "Synthetic replay only — physical Android accuracy (p50/p90/max) must be measured on-site.",
  };
}
