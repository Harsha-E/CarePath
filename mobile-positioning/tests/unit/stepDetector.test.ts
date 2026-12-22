import { describe, expect, it } from "vitest";
import { StepDetector } from "../../src/pdr/StepDetector.ts";
import type { MotionSample } from "../../src/types/sensors.ts";
import type { StepEvent } from "../../src/types/steps.ts";

function makeSample(params: {
  tSec: number;
  dtSec: number | null;
  accel: { x: number; y: number; z: number };
  source: "linear" | "including_gravity";
  withGravity?: { x: number; y: number; z: number } | null;
}): MotionSample {
  return {
    timestampMonotonicMs: Math.round(params.tSec * 10000) / 10,
    timestampUtcMs: 1734847200000 + Math.round(params.tSec * 1000),
    dtSec: params.dtSec,
    dtClamped: false,
    acceleration: params.accel,
    accelerationSource: params.source,
    accelerationIncludingGravity: params.withGravity ?? null,
    rotationRateRadPerSec: null,
    rotationRateDegPerSec: null,
    reportedIntervalMs: 20,
    screenOrientationAngleDeg: 0,
  };
}

function feedSineWalk(
  detector: StepDetector,
  opts: {
    freqHz: number;
    amplitudeMs2: number;
    durationSec: number;
    dtSec?: number;
    source?: "including_gravity" | "linear_with_gravity";
    tiltDeg?: number;
  }
): StepEvent[] {
  const dt = opts.dtSec ?? 0.02;
  const tiltRad = ((opts.tiltDeg ?? 0) * Math.PI) / 180;
  const gx = 0;
  const gy = 9.81 * Math.sin(tiltRad);
  const gz = 9.81 * Math.cos(tiltRad);
  const ux = gx / 9.81;
  const uy = gy / 9.81;
  const uz = gz / 9.81;

  const events: StepEvent[] = [];
  const total = Math.floor(opts.durationSec / dt);
  for (let i = 0; i < total; i++) {
    const t = i * dt;
    const wave = opts.amplitudeMs2 * Math.sin(2 * Math.PI * opts.freqHz * t);
    const ax = wave * ux;
    const ay = wave * uy;
    const az = wave * uz;

    const sample =
      opts.source === "linear_with_gravity"
        ? makeSample({
            tSec: t,
            dtSec: i === 0 ? null : dt,
            accel: { x: ax, y: ay, z: az },
            source: "linear",
            withGravity: { x: gx + ax, y: gy + ay, z: gz + az },
          })
        : makeSample({
            tSec: t,
            dtSec: i === 0 ? null : dt,
            accel: { x: gx + ax, y: gy + ay, z: gz + az },
            source: "including_gravity",
            withGravity: { x: gx + ax, y: gy + ay, z: gz + az },
          });

    const ev = detector.processSample(sample);
    if (ev) events.push(ev);
  }
  return events;
}

describe("StepDetector (SIMULATED — not real-device validation)", () => {
  it("detects normal walking (~1.8 Hz) and classifies walking state with quality score", () => {
    const detector = new StepDetector();
    const events = feedSineWalk(detector, {
      freqHz: 1.8,
      amplitudeMs2: 2.2,
      durationSec: 6.0,
      source: "including_gravity",
    });

    expect(events.length).toBeGreaterThanOrEqual(9);
    expect(events.length).toBeLessThanOrEqual(11);
    expect(detector.getWalkingState()).toBe("walking");
    expect(detector.getCadenceStepsPerMin()).toBeGreaterThan(95);
    expect(detector.getCadenceStepsPerMin()).toBeLessThan(120);
    // All events must stay strictly inside [0, 1].
    for (const ev of events) {
      expect(ev.quality).toBeGreaterThanOrEqual(0);
      expect(ev.quality).toBeLessThanOrEqual(1);
    }
    // Step 1 is a cold-start transient (no prior negative valley and no prior
    // inter-step period), so StepDetector conservatively scores it lower than
    // confirmed steady-state walking steps.
    expect(events[0].periodMs).toBeNull();
    expect(events[0].quality).toBeGreaterThan(0.3);
    expect(events[0].quality).toBeLessThan(events[2].quality);
    // Steady-state steps with full valley-to-peak swing and regular cadence
    // must achieve high detection quality.
    for (const ev of events.slice(1)) {
      expect(ev.periodMs).not.toBeNull();
      expect(ev.quality).toBeGreaterThanOrEqual(0.75);
    }
  });

  it("scores weak marginal peaks conservatively lower than normal steady-state steps", () => {
    const detector = new StepDetector();
    const weakEvents = feedSineWalk(detector, {
      freqHz: 1.8,
      amplitudeMs2: 0.95,
      durationSec: 5.0,
      source: "including_gravity",
    });

    if (weakEvents.length > 1) {
      const steadyMean =
        weakEvents.slice(1).reduce((s, e) => s + e.quality, 0) /
        (weakEvents.length - 1);
      expect(steadyMean).toBeLessThan(0.85);
      for (const ev of weakEvents) {
        expect(ev.quality).toBeGreaterThanOrEqual(0);
        expect(ev.quality).toBeLessThanOrEqual(1);
      }
    }
  });

  it("handles tilted device using linear+gravity projection without double-counting", () => {
    const detector = new StepDetector();
    const events = feedSineWalk(detector, {
      freqHz: 1.8,
      amplitudeMs2: 2.2,
      durationSec: 6.0,
      source: "linear_with_gravity",
      tiltDeg: 45,
    });

    expect(events.length).toBeGreaterThanOrEqual(9);
    expect(events.length).toBeLessThanOrEqual(11);
    expect(detector.getWalkingState()).toBe("walking");
  });

  it("detects slow walking (~1.0 Hz) reliably", () => {
    const detector = new StepDetector();
    const events = feedSineWalk(detector, {
      freqHz: 1.0,
      amplitudeMs2: 1.5,
      durationSec: 8.0,
      source: "including_gravity",
    });

    expect(events.length).toBeGreaterThanOrEqual(7);
    expect(events.length).toBeLessThanOrEqual(8);
    expect(detector.getCadenceStepsPerMin()).toBeGreaterThan(50);
    expect(detector.getCadenceStepsPerMin()).toBeLessThan(70);
    expect(detector.getWalkingState()).toBe("walking");
  });

  it("stays stationary with zero steps under low-amplitude noise", () => {
    const detector = new StepDetector();
    const dt = 0.02;
    for (let i = 0; i < 200; i++) {
      const noise = 0.1 * Math.sin(i * 1.7);
      const ev = detector.processSample(
        makeSample({
          tSec: i * dt,
          dtSec: i === 0 ? null : dt,
          accel: { x: 0, y: 0, z: 9.81 + noise },
          source: "including_gravity",
        })
      );
      expect(ev).toBeNull();
    }
    expect(detector.getStepCount()).toBe(0);
    expect(detector.getWalkingState()).toBe("stationary");
  });

  it("rejects extreme shake/drop spikes as false steps", () => {
    const detector = new StepDetector();
    const dt = 0.02;
    const events: StepEvent[] = [];

    for (let i = 0; i < 80; i++) {
      let az = 9.81;
      if (i >= 15 && i <= 20) az = 9.81 + 16.0; // violent shake/drop impulse
      const ev = detector.processSample(
        makeSample({
          tSec: i * dt,
          dtSec: i === 0 ? null : dt,
          accel: { x: 0, y: 0, z: az },
          source: "including_gravity",
        })
      );
      if (ev) events.push(ev);
    }

    expect(events).toHaveLength(0);
    expect(detector.getRejectedCounts().falseSteps).toBeGreaterThanOrEqual(1);
    expect(detector.getWalkingState()).toBe("irregular");
  });

  it("rejects duplicate heel-strike bounce inside refractory window", () => {
    const detector = new StepDetector({ minStepIntervalMs: 300 });
    const dt = 0.02;
    const events: StepEvent[] = [];

    // Two distinct pulses only ~180 ms apart (index 10 and index 19).
    for (let i = 0; i < 60; i++) {
      let bump = 0;
      if (i >= 10 && i <= 12) bump = 3.2;
      if (i >= 19 && i <= 21) bump = 3.2;
      const ev = detector.processSample(
        makeSample({
          tSec: i * dt,
          dtSec: i === 0 ? null : dt,
          accel: { x: 0, y: 0, z: 9.81 + bump },
          source: "including_gravity",
        })
      );
      if (ev) events.push(ev);
    }

    expect(events).toHaveLength(1);
    expect(detector.getRejectedCounts().duplicateSteps).toBeGreaterThanOrEqual(1);
  });

  it("classifies irregular cadence as irregular", () => {
    const detector = new StepDetector();
    const dt = 0.02;
    // Inject step impulses with wildly alternating gaps: 0.42s, 1.10s, 0.44s, 1.08s
    const pulseTimesSec = [0.4, 0.82, 1.92, 2.36, 3.44];
    const events: StepEvent[] = [];

    for (let i = 0; i < 200; i++) {
      const t = i * dt;
      const nearPulse = pulseTimesSec.some((pt) => t >= pt && t < pt + 0.08);
      const ev = detector.processSample(
        makeSample({
          tSec: t,
          dtSec: i === 0 ? null : dt,
          accel: { x: 0, y: 0, z: 9.81 + (nearPulse ? 3.2 : -0.4) },
          source: "including_gravity",
        })
      );
      if (ev) events.push(ev);
    }

    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(detector.getWalkingState()).toBe("irregular");
  });

  it("clears counters, filters, and walking state on reset()", () => {
    const detector = new StepDetector();
    feedSineWalk(detector, {
      freqHz: 1.8,
      amplitudeMs2: 2.2,
      durationSec: 4.0,
    });
    expect(detector.getStepCount()).toBeGreaterThan(0);

    detector.reset();
    expect(detector.getStepCount()).toBe(0);
    expect(detector.getCadenceStepsPerMin()).toBe(0);
    expect(detector.getWalkingState()).toBe("stationary");
    expect(detector.getRejectedCounts()).toEqual({
      falseSteps: 0,
      duplicateSteps: 0,
    });
  });
});
