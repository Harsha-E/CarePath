import type { PositioningLifecycleState } from "../../types/lifecycle.ts";
import type { SensorDiagnosticsSnapshot } from "../../types/sensors.ts";

interface InitScreenProps {
  diagnostics: SensorDiagnosticsSnapshot;
  lifecycleState: PositioningLifecycleState;
  onRequestPermissions: () => Promise<void>;
  onStartSensors: () => void;
  onStopSensors: () => void;
}

function permissionBadgeClass(state: string): string {
  if (state === "granted") return "badge ok";
  if (state === "denied") return "badge err";
  if (state === "prompt") return "badge warn";
  return "badge";
}

export function InitScreen({
  diagnostics,
  lifecycleState,
  onRequestPermissions,
  onStartSensors,
  onStopSensors,
}: InitScreenProps) {
  const { capabilities, permissions, health, isRunning } = diagnostics;
  const needsPermissionPrompt =
    permissions.motion === "prompt" || permissions.orientation === "prompt";

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Phase 1 — Sensor Initialization</h2>
          <span
            className={
              health === "active"
                ? "badge ok"
                : health === "interrupted" ||
                    health === "permission_denied" ||
                    health === "unavailable"
                  ? "badge err"
                  : "badge warn"
            }
          >
            {lifecycleState}
          </span>
        </div>
        <p className="muted">
          Acquire and verify mobile motion, gyroscope, and orientation sensors
          before enabling step detection (Phase 2), PDR (Phase 4), or QR
          anchoring (Phase 5).
        </p>
        <div className="button-row" style={{ marginTop: 12 }}>
          <button
            type="button"
            className="btn primary"
            onClick={() => void onRequestPermissions()}
            disabled={!capabilities.isSecureContext}
          >
            {needsPermissionPrompt
              ? "Grant Sensor Permissions"
              : "Re-check Permissions"}
          </button>
          {!isRunning ? (
            <button
              type="button"
              className="btn"
              onClick={onStartSensors}
              disabled={!capabilities.isSecureContext || needsPermissionPrompt}
            >
              Start Sensors
            </button>
          ) : (
            <button type="button" className="btn danger" onClick={onStopSensors}>
              Stop Sensors
            </button>
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Permission Status</h2>
          <span className="badge">{health}</span>
        </div>
        <div className="kv-grid">
          <span className="kv-label">HTTPS Secure Context</span>
          <span className="kv-value">
            <span
              className={capabilities.isSecureContext ? "badge ok" : "badge err"}
            >
              {capabilities.isSecureContext ? "Yes" : "No"}
            </span>
          </span>
          <span className="kv-label">Motion (Accel / Gyro)</span>
          <span className="kv-value">
            <span className={permissionBadgeClass(permissions.motion)}>
              {permissions.motion}
            </span>
          </span>
          <span className="kv-label">Orientation (Heading)</span>
          <span className="kv-value">
            <span className={permissionBadgeClass(permissions.orientation)}>
              {permissions.orientation}
            </span>
          </span>
          <span className="kv-label">Magnetometer (Generic API)</span>
          <span className="kv-value">
            <span className={permissionBadgeClass(permissions.magnetometer)}>
              {permissions.magnetometer}
            </span>
          </span>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Browser Capabilities</h2>
        </div>
        <div className="kv-grid">
          <span className="kv-label">DeviceMotionEvent</span>
          <span className="kv-value">
            {capabilities.deviceMotionSupported ? "Supported" : "Unavailable"}
          </span>
          <span className="kv-label">DeviceOrientationEvent</span>
          <span className="kv-value">
            {capabilities.deviceOrientationSupported
              ? "Supported"
              : "Unavailable"}
          </span>
          <span className="kv-label">Absolute Orientation Event</span>
          <span className="kv-value">
            {capabilities.absoluteOrientationEventSupported ? "Yes" : "No"}
          </span>
          <span className="kv-label">iOS Permission Prompt Required</span>
          <span className="kv-value">
            {capabilities.motionPermissionRequired ||
            capabilities.orientationPermissionRequired
              ? "Yes"
              : "No"}
          </span>
          <span className="kv-label">Camera (getUserMedia)</span>
          <span className="kv-value">
            {capabilities.cameraSupported ? "Supported" : "Unavailable"}
          </span>
          <span className="kv-label">Native BarcodeDetector</span>
          <span className="kv-value">
            {capabilities.barcodeDetectorSupported
              ? "Supported"
              : "Fallback (jsqr)"}
          </span>
        </div>
      </section>
    </>
  );
}
