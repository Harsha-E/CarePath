import { useState } from "react";
import type { SensorDiagnosticsSnapshot, Vec3 } from "../../types/sensors.ts";

interface DiagnosticsScreenProps {
  diagnostics: SensorDiagnosticsSnapshot;
}

function fmt(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(digits);
}

function Vec3Triad({ vec, unit }: { vec: Vec3 | null; unit: string }) {
  return (
    <div className="triad">
      <div className="triad-cell">
        <div className="triad-axis">X ({unit})</div>
        <div className="triad-val">{vec ? fmt(vec.x, 2) : "—"}</div>
      </div>
      <div className="triad-cell">
        <div className="triad-axis">Y ({unit})</div>
        <div className="triad-val">{vec ? fmt(vec.y, 2) : "—"}</div>
      </div>
      <div className="triad-cell">
        <div className="triad-axis">Z ({unit})</div>
        <div className="triad-val">{vec ? fmt(vec.z, 2) : "—"}</div>
      </div>
    </div>
  );
}

export function DiagnosticsScreen({ diagnostics }: DiagnosticsScreenProps) {
  const [showRawGyroDeg, setShowRawGyroDeg] = useState(false);
  const {
    capabilities,
    lastMotion,
    lastOrientation,
    lastMagnetometer,
    health,
    motionRateHz,
    orientationRateHz,
    magnetometerRateHz,
    acceptedMotionSamples,
    acceptedOrientationSamples,
    acceptedMagnetometerSamples,
    invalidMotionSamples,
    invalidOrientationSamples,
    invalidMagnetometerSamples,
    interruptionCount,
    isPausedByVisibility,
    screenOrientationAngleDeg,
    lastError,
  } = diagnostics;

  const gyroVec = showRawGyroDeg
    ? lastMotion?.rotationRateDegPerSec ?? null
    : lastMotion?.rotationRateRadPerSec ?? null;
  const gyroUnit = showRawGyroDeg ? "°/s" : "rad/s";

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Stream Health</h2>
          <span
            className={
              health === "active"
                ? "badge ok"
                : health === "interrupted" || health === "permission_denied"
                  ? "badge err"
                  : "badge warn"
            }
          >
            {isPausedByVisibility ? "paused (hidden)" : health}
          </span>
        </div>
        <div className="kv-grid">
          <span className="kv-label">Motion Rate</span>
          <span className="kv-value">{fmt(motionRateHz, 1)} Hz</span>
          <span className="kv-label">Orientation Rate</span>
          <span className="kv-value">{fmt(orientationRateHz, 1)} Hz</span>
          <span className="kv-label">Magnetometer Rate</span>
          <span className="kv-value">{fmt(magnetometerRateHz, 1)} Hz</span>
          <span className="kv-label">Interruptions Detected</span>
          <span className="kv-value">{interruptionCount}</span>
          <span className="kv-label">Screen Rotation</span>
          <span className="kv-value">{fmt(screenOrientationAngleDeg, 0)}°</span>
          <span className="kv-label">Samples Accepted / Invalid</span>
          <span className="kv-value">
            M {acceptedMotionSamples}/{invalidMotionSamples} · O{" "}
            {acceptedOrientationSamples}/{invalidOrientationSamples} · G{" "}
            {acceptedMagnetometerSamples}/{invalidMagnetometerSamples}
          </span>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Accelerometer</h2>
          <span className="badge">
            {capabilities.deviceMotionSupported
              ? lastMotion?.accelerationSource ?? "waiting"
              : "unavailable"}
          </span>
        </div>
        <Vec3Triad vec={lastMotion?.acceleration ?? null} unit="m/s²" />
        <div className="kv-grid" style={{ marginTop: 10 }}>
          <span className="kv-label">dt (clamped?)</span>
          <span className="kv-value">
            {lastMotion?.dtSec !== null && lastMotion?.dtSec !== undefined
              ? `${fmt(lastMotion.dtSec * 1000, 1)} ms${lastMotion.dtClamped ? " (clamped)" : ""}`
              : "—"}
          </span>
          <span className="kv-label">Reported Interval</span>
          <span className="kv-value">
            {lastMotion?.reportedIntervalMs
              ? `${fmt(lastMotion.reportedIntervalMs, 1)} ms`
              : "—"}
          </span>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Gyroscope (Rotation Rate)</h2>
          <button
            type="button"
            className="btn small"
            onClick={() => setShowRawGyroDeg((prev) => !prev)}
          >
            {showRawGyroDeg ? "Show rad/s" : "Show °/s"}
          </button>
        </div>
        <Vec3Triad vec={gyroVec} unit={gyroUnit} />
        <p className="muted" style={{ marginTop: 8 }}>
          Axis mapping: X = beta (pitch), Y = gamma (roll), Z = alpha (yaw).
        </p>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Orientation &amp; Compass</h2>
          <span className="badge">
            {lastOrientation?.headingSource ?? "waiting"}
          </span>
        </div>
        <div className="kv-grid">
          <span className="kv-label">CW Compass Heading [0, 360)</span>
          <span className="kv-value">
            {lastOrientation?.compassHeadingDeg !== null &&
            lastOrientation?.compassHeadingDeg !== undefined
              ? `${fmt(lastOrientation.compassHeadingDeg, 1)}°`
              : "—"}
          </span>
          <span className="kv-label">Compass Accuracy</span>
          <span className="kv-value">
            {lastOrientation?.compassAccuracyDeg !== null &&
            lastOrientation?.compassAccuracyDeg !== undefined
              ? `±${fmt(lastOrientation.compassAccuracyDeg, 1)}°`
              : "—"}
          </span>
          <span className="kv-label">Absolute Frame</span>
          <span className="kv-value">
            {lastOrientation ? (lastOrientation.absolute ? "Yes" : "No") : "—"}
          </span>
          <span className="kv-label">Euler (α / β / γ)</span>
          <span className="kv-value">
            {lastOrientation
              ? `${fmt(lastOrientation.alphaDeg, 1)}° / ${fmt(lastOrientation.betaDeg, 1)}° / ${fmt(lastOrientation.gammaDeg, 1)}°`
              : "—"}
          </span>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Magnetometer (Optional API)</h2>
          <span className="badge">
            {capabilities.magnetometerApiSupported
              ? "supported"
              : "unsupported"}
          </span>
        </div>
        <Vec3Triad vec={lastMagnetometer?.fieldUt ?? null} unit="µT" />
        <div className="kv-grid" style={{ marginTop: 10 }}>
          <span className="kv-label">Field Magnitude |B|</span>
          <span className="kv-value">
            {lastMagnetometer ? `${fmt(lastMagnetometer.magnitudeUt, 1)} µT` : "—"}
          </span>
        </div>
      </section>

      {lastError ? (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">Last Sensor Error</h2>
            <span className="badge err">{lastError.code}</span>
          </div>
          <p className="muted">
            [{lastError.sensor}] {lastError.message}
          </p>
        </section>
      ) : null}
    </>
  );
}
