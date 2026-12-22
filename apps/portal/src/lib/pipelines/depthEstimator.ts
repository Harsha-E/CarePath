/**
 * Pipeline: Blueprint + PDR + Optical Range Fusion Estimator
 *
 * Combines the calibrated blueprint distance (m), walked PDR distance (m),
 * and optional pinhole-camera doorway span estimate into a single transparent
 * distance readout with explicit provenance source.
 */

export type DistanceSource = "BLUEPRINT" | "PDR_UPDATED" | "OPTICAL_FUSED";

export interface FusedDistanceEstimate {
  remainingM: number;
  opticalDoorRangeM: number | null;
  source: DistanceSource;
  confidence: number;
}

/**
 * Estimates horizontal range to a detected doorway frame using standard mobile
 * horizontal FOV (~62° typical rear camera) and typical classroom door width (1.05 m).
 */
export function estimateDoorRangeFromSpan(
  spanRatio: number | null,
  knownDoorWidthM = 1.05,
  horizontalFovDeg = 62
): number | null {
  if (spanRatio === null || !(spanRatio > 0.06) || spanRatio > 0.92) return null;
  const halfFovRad = ((horizontalFovDeg / 2) * Math.PI) / 180;
  const focalNormalized = 0.5 / Math.tan(halfFovRad);
  const rangeM = (knownDoorWidthM * focalNormalized) / spanRatio;
  if (!Number.isFinite(rangeM) || rangeM < 0.5 || rangeM > 28) return null;
  return Number(rangeM.toFixed(1));
}

export function fuseNavigationDistance(params: {
  blueprintRemainingM: number;
  pdrWalkedSinceStepM: number;
  doorSpanRatio: number | null;
}): FusedDistanceEstimate {
  const { blueprintRemainingM, pdrWalkedSinceStepM, doorSpanRatio } = params;
  const pdrAdjusted = Math.max(0, blueprintRemainingM - pdrWalkedSinceStepM);
  const opticalRange = estimateDoorRangeFromSpan(doorSpanRatio);

  if (opticalRange !== null && Math.abs(opticalRange - pdrAdjusted) <= 4.0) {
    // Weighted blend: blueprint/PDR authoritative (65%), optical cue (35%)
    const blended = Number((pdrAdjusted * 0.65 + opticalRange * 0.35).toFixed(1));
    return {
      remainingM: blended,
      opticalDoorRangeM: opticalRange,
      source: "OPTICAL_FUSED",
      confidence: 0.78,
    };
  }

  if (pdrWalkedSinceStepM > 0.1) {
    return {
      remainingM: Number(pdrAdjusted.toFixed(1)),
      opticalDoorRangeM: opticalRange,
      source: "PDR_UPDATED",
      confidence: 0.72,
    };
  }

  return {
    remainingM: Number(blueprintRemainingM.toFixed(1)),
    opticalDoorRangeM: opticalRange,
    source: "BLUEPRINT",
    confidence: 0.85,
  };
}
