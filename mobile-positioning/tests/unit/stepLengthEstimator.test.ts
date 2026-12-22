import { describe, expect, it } from "vitest";
import { StepLengthEstimator } from "../../src/pdr/StepLengthEstimator.ts";
import type { StepEvent } from "../../src/types/steps.ts";

function makeStep(amplitudeMs2: number, quality = 0.95): StepEvent {
  return {
    stepIndex: 1,
    timestampMonotonicMs: 1000,
    timestampUtcMs: 1734847200000,
    periodMs: 550,
    peakAccelMs2: amplitudeMs2 * 0.5,
    valleyAccelMs2: -amplitudeMs2 * 0.5,
    amplitudeMs2,
    quality,
    accelerationSource: "including_gravity",
    walkingState: "walking",
  };
}

describe("StepLengthEstimator (SIMULATED — not real-device validation)", () => {
  it("computes Weinberg empirical formula K * (amplitude)^(1/4)", () => {
    const est = new StepLengthEstimator({ initialK: 0.5 });
    // amplitude = 16 -> 16^(1/4) = 2 -> L = 0.5 * 2 = 1.0 m
    const res = est.estimate(makeStep(16, 1.0));
    expect(res.stepLengthM).toBeCloseTo(1.0, 3);
    expect(res.method).toBe("weinberg_default");
    expect(res.clamped).toBe(false);
  });

  it("seeds different default step lengths from user height", () => {
    const shorter = new StepLengthEstimator({ userHeightM: 1.55 });
    const taller = new StepLengthEstimator({ userHeightM: 1.9 });
    const step = makeStep(3.5);

    expect(taller.estimate(step).stepLengthM).toBeGreaterThan(
      shorter.estimate(step).stepLengthM
    );
  });

  it("clamps outputs to physiological min/max bounds and widens uncertainty", () => {
    const est = new StepLengthEstimator({
      initialK: 0.5,
      minStepLengthM: 0.35,
      maxStepLengthM: 1.15,
    });

    const tiny = est.estimate(makeStep(0.05));
    expect(tiny.stepLengthM).toBe(0.35);
    expect(tiny.clamped).toBe(true);

    const huge = est.estimate(makeStep(100));
    expect(huge.stepLengthM).toBe(1.15);
    expect(huge.clamped).toBe(true);
  });

  it("calibrates cautiously toward observed K and narrows uncertainty", () => {
    const est = new StepLengthEstimator({
      initialK: 0.5,
      calibrationAdaptRate: 0.5,
    });
    const uncalSigma = est.estimate(makeStep(4.0, 0.9)).uncertaintyM;

    // 10 steps with amplitude 4.0 -> basis = 4^(1/4) = sqrt(2) = 1.41421356
    // If known distance = 8.48528 m, observed K = 0.60
    const steps = Array.from({ length: 10 }, () => ({ amplitudeMs2: 4.0 }));
    const cal = est.calibrate(10 * Math.pow(4.0, 0.25) * 0.6, steps);

    expect(cal.accepted).toBe(true);
    expect(cal.observedK).toBeCloseTo(0.6, 3);
    // Cautious blend (50% of 0.50 -> 0.60) = 0.55
    expect(cal.updatedK).toBeCloseTo(0.55, 3);
    expect(est.isCalibrated()).toBe(true);

    const calEst = est.estimate(makeStep(4.0, 0.9));
    expect(calEst.method).toBe("weinberg_calibrated");
    expect(calEst.uncertaintyM).toBeLessThan(uncalSigma);

    est.resetCalibration();
    expect(est.isCalibrated()).toBe(false);
    expect(est.getCalibrationFactorK()).toBeCloseTo(0.5, 4);
  });

  it("rejects invalid calibration inputs without mutating K", () => {
    const est = new StepLengthEstimator({ initialK: 0.5 });
    const steps = Array.from({ length: 5 }, () => ({ amplitudeMs2: 3.0 }));

    expect(est.calibrate(0, steps).accepted).toBe(false);
    expect(est.calibrate(5, [{ amplitudeMs2: 3.0 }, { amplitudeMs2: 3.0 }]).accepted).toBe(false);
    // Absurd distance yielding K > 0.85
    expect(est.calibrate(50, steps).accepted).toBe(false);
    expect(est.getCalibrationFactorK()).toBeCloseTo(0.5, 4);
    expect(est.isCalibrated()).toBe(false);
  });

  it("inflates uncertainty when step detection quality is lower", () => {
    const est = new StepLengthEstimator({ initialK: 0.5 });
    const highQ = est.estimate(makeStep(4.0, 1.0));
    const lowQ = est.estimate(makeStep(4.0, 0.3));
    expect(lowQ.uncertaintyM).toBeGreaterThan(highQ.uncertaintyM);
  });
});
