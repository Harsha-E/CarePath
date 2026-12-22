import { describe, expect, it } from "vitest";
import {
  facilityToThree,
  magneticHeadingToFacility,
  normalizeHeadingDeg,
  trueHeadingToFacility,
  visitorHeadingFromQrAnchor,
} from "../../src/contracts/reexports.ts";
import { mapLifecycleToContractStatus } from "../../src/types/lifecycle.ts";

describe("Contract re-exports & helpers (v1.0.0)", () => {
  it("normalizes headings strictly into half-open [0, 360)", () => {
    expect(normalizeHeadingDeg(0)).toBe(0);
    expect(normalizeHeadingDeg(360)).toBe(0);
    expect(normalizeHeadingDeg(720.5)).toBeCloseTo(0.5, 6);
    expect(normalizeHeadingDeg(-90)).toBe(270);
    // Floating-point wraparound edge case where naive modulo returns 360.
    expect(normalizeHeadingDeg(-1e-17)).toBe(0);
    expect(normalizeHeadingDeg(-1e-17)).toBeLessThan(360);
    expect(() => normalizeHeadingDeg(Number.NaN)).toThrow(RangeError);
  });

  it("applies City General declination + true_north_offset math per contracts/README.md", () => {
    // Mock fixture: true_north_offset_deg = 18.5, magnetic_declination_deg = -0.8
    // Magnetic 19.3 -> True 18.5 -> Facility 0.0
    expect(magneticHeadingToFacility(19.3, -0.8, 18.5)).toBeCloseTo(0.0, 6);
    expect(trueHeadingToFacility(108.5, 18.5)).toBeCloseTo(90.0, 6);
  });

  it("reuses canonical QR heading reset and Three.js mapping", () => {
    expect(visitorHeadingFromQrAnchor(180)).toBe(0);
    expect(visitorHeadingFromQrAnchor(0)).toBe(180);
    expect(facilityToThree(5.0, 0.5, 0.0)).toEqual([5.0, 0.0, -0.5]);
  });

  it("maps every internal LifecycleState to a valid contract PositionEstimate.status", () => {
    expect(mapLifecycleToContractStatus("UNINITIALIZED")).toBe("lost");
    expect(mapLifecycleToContractStatus("WAITING_FOR_PERMISSION")).toBe("lost");
    expect(mapLifecycleToContractStatus("WAITING_FOR_QR")).toBe("lost");
    expect(mapLifecycleToContractStatus("SENSOR_UNAVAILABLE")).toBe("lost");
    expect(mapLifecycleToContractStatus("POSITION_LOST")).toBe("lost");
    expect(mapLifecycleToContractStatus("TRACKING")).toBe("tracking");
    expect(mapLifecycleToContractStatus("LOW_CONFIDENCE")).toBe("low_confidence");
    expect(mapLifecycleToContractStatus("RELOCALIZATION_REQUIRED")).toBe(
      "low_confidence"
    );
    expect(mapLifecycleToContractStatus("FLOOR_TRANSITION")).toBe(
      "floor_transition"
    );
    expect(mapLifecycleToContractStatus("VERSION_MISMATCH")).toBe(
      "version_mismatch"
    );
  });
});
