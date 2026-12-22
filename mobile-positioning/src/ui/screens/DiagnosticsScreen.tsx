import { useState } from "react";
import type { SensorDiagnosticsSnapshot, Vec3 } from "../../types/sensors.ts";
import type {
  StepCalibrationResult,
  StepPipelineSnapshot,
} from "../../types/steps.ts";

interface DiagnosticsScreenProps {
  diagnostics: SensorDiagnosticsSnapshot;
  steps: StepPipelineSnapshot;
  onResetSteps: () => void;
  onSetUserHeightM: (heightM: number | undefined) => void;
  onStartCalibration: () => void;
  onFinishCalibration: (knownDistanceM: number) => StepCalibrationResult;
  onCancelCalibration: () => void;
}

function fmt(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(digits);
}

function walkingBadgeClass(state: StepPipelineSnapshot["walkingState"]): string {
  if (state === "walking") return "badge ok";
  if (state === "irregular") return "badge warn";
  return "badge";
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

export function DiagnosticsScreen({
  diagnostics,
  steps,
  onResetSteps,
  onSetUserHeightM,
  onStartCalibration,
  onFinishCalibration,
  onCancelCalibration,
}: DiagnosticsScreenProps) {
  const [showRawGyroDeg, setShowRawGyroDeg] = useState(false);
  const [heightInput, setHeightInput] = useState("1.72");
  const [calibrating, setCalibrating] = useState(false);
  const [knownDistInput, setKnownDistInput] = useState("10");
  const [calMessage, setCalMessage] = useState<string | null>(null);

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

  const handleApplyHeight = () => {
    const parsed = Number.parseFloat(heightInput);
    if (Number.isFinite(parsed) && parsed >= 1.2 && parsed <= 2.3) {
      onSetUserHeightM(parsed);
      setCalMessage(`Seeded default K from height ${parsed.toFixed(2)} m (resets calibration).`);
    } else {
      setCalMessage("Enter a height between 1.20 m and 2.30 m.");
    }
  };

  const handleToggleCalibration = () => {
    if (!calibrating) {
      onStartCalibration();
      setCalibrating(true);
      setCalMessage("Calibration recording: walk a known straight distance, then tap Finish.");
    } else {
      const dist = Number.parseFloat(knownDistInput);
      const res = onFinishCalibration(dist);
      setCalibrating(false);
      if (res.accepted) {
        setCalMessage(
          `Calibrated (${res.stepsUsed} steps): K ${res.previousK.toFixed(3)} → ${res.updatedK.toFixed(3)}`
        );
      } else {
        setCalMessage(`Calibration rejected: ${res.reason ?? "invalid input"}`);
      }
    }
  };

  const handleCancelCalibration = () => {
    onCancelCalibration();
    setCalibrating(false);
    setCalMessage("Calibration cancelled.");
  };

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Step Detection &amp; Stride (Phase 2)</h2>
          <span className={walkingBadgeClass(steps.walkingState)}>
            {steps.walkingState}
          </span>
        </div>
        <div className="kv-grid">
          <span className="kv-label">Detected Steps</span>
          <span className="kv-value">{steps.stepCount}</span>
          <span className="kv-label">Cadence</span>
          <span className="kv-value">{fmt(steps.cadenceStepsPerMin, 1)} spm</span>
          <span className="kv-label">Last Step Quality</span>
          <span className="kv-value">
            {steps.lastStep ? fmt(steps.lastStep.quality, 2) : "—"}
          </span>
          <span className="kv-label">Last Step Length</span>
          <span className="kv-value">
            {steps.lastStepLength
              ? `${fmt(steps.lastStepLength.stepLengthM, 2)} ± ${fmt(steps.lastStepLength.uncertaintyM, 2)} m`
              : "—"}
          </span>
          <span className="kv-label">Scalar Distance Sum (not 2D X/Y)</span>
          <span className="kv-value">
            {fmt(steps.cumulativeDistanceM, 2)} ±{" "}
            {fmt(steps.cumulativeDistanceSigmaM, 2)} m
          </span>
          <span className="kv-label">Rejected False / Duplicate</span>
          <span className="kv-value">
            {steps.rejectedFalseSteps} / {steps.rejectedDuplicateSteps}
          </span>
          <span className="kv-label">Weinberg K ({steps.isCalibrated ? "calibrated" : "default"})</span>
          <span className="kv-value">{fmt(steps.calibrationFactorK, 4)}</span>
          <span className="kv-label">Filtered Accel / Variance</span>
          <span className="kv-value">
            {fmt(steps.filteredAccelMs2, 2)} m/s² · {fmt(steps.signalVariance, 3)}
          </span>
        </div>

        <div className="inline-controls">
          <label className="kv-label" htmlFor="height-m-input">
            Height (m):
          </label>
          <input
            id="height-m-input"
            className="num-input"
            type="number"
            step="0.01"
            min="1.2"
            max="2.3"
            value={heightInput}
            onChange={(e) => setHeightInput(e.target.value)}
          />
          <button type="button" className="btn small" onClick={handleApplyHeight}>
            Apply
          </button>
          <button type="button" className="btn small" onClick={onResetSteps}>
            Reset Steps
          </button>
        </div>

        <div className="inline-controls">
          <label className="kv-label" htmlFor="cal-dist-input">
            Known dist (m):
          </label>
          <input
            id="cal-dist-input"
            className="num-input"
            type="number"
            step="0.5"
            min="1"
            value={knownDistInput}
            onChange={(e) => setKnownDistInput(e.target.value)}
          />
          <button
            type="button"
            className={`btn small ${calibrating ? "primary" : ""}`}
            onClick={handleToggleCalibration}
          >
            {calibrating ? "Finish Cal." : "Start Cal."}
          </button>
          {calibrating ? (
            <button
              type="button"
              className="btn small danger"
              onClick={handleCancelCalibration}
            >
              Cancel
            </button>
          ) : null}
        </div>

        {calMessage ? (
          <p className="muted" style={{ marginTop: 8 }}>
            {calMessage}
          </p>
        ) : null}
      </section>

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
