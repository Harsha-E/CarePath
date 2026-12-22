import { useState } from "react";
import type { HeadingReference } from "../../types/heading.ts";
import type {
  PoseInitParams,
  PositioningPipelineSnapshot,
  TrajectoryPoint,
} from "../../types/pdr.ts";
import type { SensorDiagnosticsSnapshot } from "../../types/sensors.ts";

interface LiveTrackingScreenProps {
  diagnostics: SensorDiagnosticsSnapshot;
  positioning: PositioningPipelineSnapshot;
  onStartSensors: () => void;
  onStopSensors: () => void;
  onInitializeManualPin: (params: PoseInitParams) => void;
  onResetPositioning: () => void;
}

function fmt(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(digits);
}

function lifecycleBadgeClass(state: string): string {
  if (state === "TRACKING") return "badge ok";
  if (state === "POSITION_LOST" || state === "SENSOR_UNAVAILABLE") {
    return "badge err";
  }
  return "badge warn";
}

function fieldCheckBadgeClass(check: string): string {
  if (check === "validated") return "badge ok";
  if (check === "disturbed") return "badge err";
  return "badge warn";
}

function DiagnosticCoordinatePlane({
  trajectory,
  x,
  y,
  headingDeg,
}: {
  trajectory: TrajectoryPoint[];
  x: number | null;
  y: number | null;
  headingDeg: number | null;
}) {
  const size = 260;
  const pad = 28;
  const pts: Array<{ x: number; y: number }> = [...trajectory];
  if (x !== null && y !== null) pts.push({ x, y });

  let minX = -5;
  let maxX = 5;
  let minY = -5;
  let maxY = 5;

  if (pts.length > 0) {
    minX = Math.min(...pts.map((p) => p.x));
    maxX = Math.max(...pts.map((p) => p.x));
    minY = Math.min(...pts.map((p) => p.y));
    maxY = Math.max(...pts.map((p) => p.y));
    const span = Math.max(6, maxX - minX, maxY - minY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    minX = cx - span / 2 - 1;
    maxX = cx + span / 2 + 1;
    minY = cy - span / 2 - 1;
    maxY = cy + span / 2 + 1;
  }

  const worldSpan = Math.max(1e-3, maxX - minX);
  const scale = (size - 2 * pad) / worldSpan;
  const toSvgX = (wx: number) => pad + (wx - minX) * scale;
  const toSvgY = (wy: number) => size - pad - (wy - minY) * scale;

  const polyline = trajectory
    .map((p) => `${toSvgX(p.x).toFixed(1)},${toSvgY(p.y).toFixed(1)}`)
    .join(" ");

  const curSvgX = x !== null ? toSvgX(x) : size / 2;
  const curSvgY = y !== null ? toSvgY(y) : size / 2;
  const thetaRad = headingDeg !== null ? (headingDeg * Math.PI) / 180 : 0;
  const arrowLen = 22;
  const arrowX = curSvgX + Math.sin(thetaRad) * arrowLen;
  const arrowY = curSvgY - Math.cos(thetaRad) * arrowLen;

  return (
    <div className="diag-plane-wrap">
      <div className="diag-plane-label">
        PDR DIAGNOSTIC COORDINATE PLANE — NOT A HOSPITAL MAP
      </div>
      <svg
        width="100%"
        viewBox={`0 0 ${size} ${size}`}
        className="diag-plane-svg"
        role="img"
        aria-label="PDR diagnostic coordinate plane showing relative trajectory and heading"
      >
        <rect
          x="0"
          y="0"
          width={size}
          height={size}
          fill="#0f172a"
          rx="8"
        />
        <line
          x1={pad}
          y1={size / 2}
          x2={size - pad}
          y2={size / 2}
          stroke="#1e293b"
          strokeDasharray="4 4"
        />
        <line
          x1={size / 2}
          y1={pad}
          x2={size / 2}
          y2={size - pad}
          stroke="#1e293b"
          strokeDasharray="4 4"
        />
        <text x={size / 2} y="16" fill="#94a3b8" fontSize="10" textAnchor="middle">
          +Y North ({maxY.toFixed(1)} m)
        </text>
        <text x={size - 8} y={size / 2 - 6} fill="#94a3b8" fontSize="10" textAnchor="end">
          +X East ({maxX.toFixed(1)} m)
        </text>
        {trajectory.length > 1 ? (
          <polyline
            points={polyline}
            fill="none"
            stroke="#38bdf8"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        ) : null}
        {x !== null && y !== null ? (
          <>
            {headingDeg !== null ? (
              <line
                x1={curSvgX}
                y1={curSvgY}
                x2={arrowX}
                y2={arrowY}
                stroke="#f59e0b"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            ) : null}
            <circle cx={curSvgX} cy={curSvgY} r="5" fill="#22c55e" />
          </>
        ) : (
          <text
            x={size / 2}
            y={size / 2 + 4}
            fill="#64748b"
            fontSize="11"
            textAnchor="middle"
          >
            Not initialized
          </text>
        )}
      </svg>
      <p className="muted" style={{ marginTop: 6 }}>
        In-memory ring buffer: {trajectory.length} / 60 points (cleared on Reset
        and Stop; never persisted).
      </p>
    </div>
  );
}

export function LiveTrackingScreen({
  diagnostics,
  positioning,
  onStartSensors,
  onStopSensors,
  onInitializeManualPin,
  onResetPositioning,
}: LiveTrackingScreenProps) {
  const { estimate, diagnostics: pdr } = positioning;

  // Blank defaults per specification — never silently populated with production IDs.
  const [facilityId, setFacilityId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [buildingId, setBuildingId] = useState("");
  const [floorId, setFloorId] = useState("");
  const [xInput, setXInput] = useState("");
  const [yInput, setYInput] = useState("");
  const [zInput, setZInput] = useState("");
  const [headingInput, setHeadingInput] = useState("");
  const [headingRef, setHeadingRef] = useState<HeadingReference>("relative");
  const [formError, setFormError] = useState<string | null>(null);

  const handleLoadDemoValues = () => {
    setFacilityId("fac_citygen_01");
    setVersionId("ver_0001");
    setBuildingId("bld_main");
    setFloorId("flr_main_00");
    setXInput("5.0");
    setYInput("0.5");
    setZInput("0.0");
    setHeadingInput("0");
    setHeadingRef("relative");
    setFormError("Demo fixture values loaded. Tap 'Initialize Manual Start' explicitly.");
  };

  const handleManualInit = () => {
    const x = Number.parseFloat(xInput);
    const y = Number.parseFloat(yInput);
    const zM = Number.parseFloat(zInput);
    const headingDeg = Number.parseFloat(headingInput);
    try {
      onInitializeManualPin({
        facilityId,
        versionId,
        buildingId,
        floorId,
        x,
        y,
        zM,
        headingDeg,
        headingReference: headingRef,
        accuracyRadiusM: 1.5,
        headingAccuracyDeg: 15,
        source: "manual_pin",
        lastAnchorId: null,
      });
      setFormError(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const needsPermission =
    diagnostics.permissions.motion === "prompt" ||
    diagnostics.permissions.orientation === "prompt";

  return (
    <>
      {pdr.initializedSource === "qr_anchor" ? (
        <div className="banner">
          QR ANCHOR REFERENCE ({estimate.last_anchor_id ?? "—"}) — anchor/NavNode
          reference (not exact camera position; nominal facing heading refined by
          gyro/PDR)
        </div>
      ) : (
        <div className="banner">MANUAL START — NOT QR VERIFIED</div>
      )}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Live 2D Positioning (Phases 4–5)</h2>
          <span className={lifecycleBadgeClass(pdr.lifecycleState)}>
            {pdr.lifecycleState}
          </span>
        </div>

        <div className="kv-grid">
          <span className="kv-label">Facility / Version</span>
          <span className="kv-value">
            {pdr.facilityId || "—"} / {pdr.versionId || "—"}
          </span>
          <span className="kv-label">Building / Floor</span>
          <span className="kv-value">
            {pdr.buildingId ?? "—"} / {pdr.floorId ?? "—"}
          </span>
          <span className="kv-label">X (East) / Y (North)</span>
          <span className="kv-value">
            {pdr.xRoundedM !== null ? `${fmt(pdr.xRoundedM, 3)} m` : "—"} /{" "}
            {pdr.yRoundedM !== null ? `${fmt(pdr.yRoundedM, 3)} m` : "—"}
          </span>
          <span className="kv-label">Z (Floor Elevation)</span>
          <span className="kv-value">
            {pdr.zM !== null ? `${fmt(pdr.zM, 3)} m` : "—"}
          </span>
          <span className="kv-label">Walking Heading</span>
          <span className="kv-value">
            {pdr.walkingHeadingDeg !== null
              ? `${fmt(pdr.walkingHeadingDeg, 1)}° (${pdr.headingReference})`
              : "—"}
          </span>
          <span className="kv-label">Position Source</span>
          <span className="kv-value">
            <span className="badge">{estimate.source}</span>
          </span>
          <span className="kv-label">Steps / Distance</span>
          <span className="kv-value">
            {pdr.stepCount} · {fmt(pdr.distanceSinceResetM, 2)} m
          </span>
          <span className="kv-label">Accuracy Radius (95%)</span>
          <span className="kv-value">{fmt(pdr.accuracyRadiusM, 2)} m</span>
          <span className="kv-label">Confidence</span>
          <span className="kv-value">{fmt(pdr.confidence, 3)}</span>
          <span className="kv-label">Compass Health</span>
          <span className="kv-value">
            <span className="badge">{pdr.magneticHealth}</span>
          </span>
          <span className="kv-label">Magnetic Field Validation</span>
          <span className="kv-value">
            <span className={fieldCheckBadgeClass(pdr.magneticFieldCheck)}>
              {pdr.magneticFieldCheck}
            </span>
          </span>
          <span className="kv-label">Sensor Health</span>
          <span className="kv-value">
            <span className="badge">{pdr.sensorHealth}</span>
          </span>
        </div>

        {pdr.driftWarning ? (
          <p className="muted" style={{ marginTop: 8, color: "#fde68a" }}>
            Drift warning: {pdr.driftWarning}
          </p>
        ) : null}
        {pdr.relocalizationReason ? (
          <p className="muted" style={{ marginTop: 4, color: "#fca5a5" }}>
            Relocalization: {pdr.relocalizationReason}
          </p>
        ) : null}
        {pdr.lastFusionRejectionReason ? (
          <p className="muted" style={{ marginTop: 4 }}>
            Last step skipped: {pdr.lastFusionRejectionReason}
          </p>
        ) : null}

        <div className="button-row" style={{ marginTop: 12 }}>
          {!diagnostics.isRunning ? (
            <button
              type="button"
              className="btn primary"
              onClick={onStartSensors}
              disabled={!diagnostics.capabilities.isSecureContext || needsPermission}
            >
              Start
            </button>
          ) : (
            <button type="button" className="btn danger" onClick={onStopSensors}>
              Stop
            </button>
          )}
          <button type="button" className="btn" onClick={onResetPositioning}>
            Reset
          </button>
        </div>
      </section>

      <section className="card">
        <DiagnosticCoordinatePlane
          trajectory={pdr.trajectory}
          x={estimate.x}
          y={estimate.y}
          headingDeg={estimate.heading_deg}
        />
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Manual-Pin Initialization</h2>
          <button
            type="button"
            className="btn small"
            onClick={handleLoadDemoValues}
          >
            Load Demo Values
          </button>
        </div>
        <p className="muted" style={{ marginBottom: 10 }}>
          Manual initialization does not verify physical location. Use the QR
          tab for anchor-based relocalization.
        </p>

        <div className="form-grid">
          <label className="form-field">
            <span className="kv-label">Facility ID</span>
            <input
              className="text-input"
              value={facilityId}
              onChange={(e) => setFacilityId(e.target.value)}
              placeholder="e.g. fac_..."
            />
          </label>
          <label className="form-field">
            <span className="kv-label">Version ID</span>
            <input
              className="text-input"
              value={versionId}
              onChange={(e) => setVersionId(e.target.value)}
              placeholder="e.g. ver_..."
            />
          </label>
          <label className="form-field">
            <span className="kv-label">Building ID</span>
            <input
              className="text-input"
              value={buildingId}
              onChange={(e) => setBuildingId(e.target.value)}
              placeholder="e.g. bld_..."
            />
          </label>
          <label className="form-field">
            <span className="kv-label">Floor ID</span>
            <input
              className="text-input"
              value={floorId}
              onChange={(e) => setFloorId(e.target.value)}
              placeholder="e.g. flr_..."
            />
          </label>
          <label className="form-field">
            <span className="kv-label">X East (m)</span>
            <input
              className="text-input"
              type="number"
              step="0.1"
              value={xInput}
              onChange={(e) => setXInput(e.target.value)}
              placeholder="0.0"
            />
          </label>
          <label className="form-field">
            <span className="kv-label">Y North (m)</span>
            <input
              className="text-input"
              type="number"
              step="0.1"
              value={yInput}
              onChange={(e) => setYInput(e.target.value)}
              placeholder="0.0"
            />
          </label>
          <label className="form-field">
            <span className="kv-label">Elevation Z (m)</span>
            <input
              className="text-input"
              type="number"
              step="0.1"
              value={zInput}
              onChange={(e) => setZInput(e.target.value)}
              placeholder="0.0"
            />
          </label>
          <label className="form-field">
            <span className="kv-label">Heading CW (°)</span>
            <input
              className="text-input"
              type="number"
              step="5"
              value={headingInput}
              onChange={(e) => setHeadingInput(e.target.value)}
              placeholder="0"
            />
          </label>
        </div>

        <div className="inline-controls">
          <label className="kv-label" htmlFor="manual-hdg-ref">
            Reference:
          </label>
          <select
            id="manual-hdg-ref"
            className="text-input"
            style={{ width: "auto" }}
            value={headingRef}
            onChange={(e) => setHeadingRef(e.target.value as HeadingReference)}
          >
            <option value="relative">relative</option>
            <option value="facility">facility</option>
            <option value="true_north">true_north</option>
          </select>
          <button
            type="button"
            className="btn small primary"
            onClick={handleManualInit}
          >
            Initialize Manual Start
          </button>
        </div>

        {formError ? (
          <p className="muted" style={{ marginTop: 8 }}>
            {formError}
          </p>
        ) : null}
      </section>
    </>
  );
}
