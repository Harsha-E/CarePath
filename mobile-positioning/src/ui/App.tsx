import { useState } from "react";
import { useSensorController } from "./hooks/useSensorController.ts";
import { DiagnosticsScreen } from "./screens/DiagnosticsScreen.tsx";
import { InitScreen } from "./screens/InitScreen.tsx";

type TabId = "init" | "live" | "qr" | "diagnostics";

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("init");
  const {
    diagnostics,
    steps,
    heading,
    lifecycleState,
    requestPermissions,
    startSensors,
    stopSensors,
    resetSteps,
    setUserHeightM,
    startCalibration,
    finishCalibration,
    cancelCalibration,
    resetHeading,
    alignWalkingHeading,
    clearReorientationFlag,
  } = useSensorController();

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">CarePath Mobile Positioning</h1>
          <p className="app-subtitle">
            Phase 3 · Heading Estimation &amp; Magnetic Reliability
          </p>
        </div>
        <span className="badge">Contract v1.0.0</span>
      </header>

      {!diagnostics.capabilities.isSecureContext ? (
        <div className="banner error">
          Insecure context detected. Serve over HTTPS for browser sensors and
          camera access.
        </div>
      ) : (
        <div className="banner">
          Phase 3 active: sensors, steps &amp; heading reliability. 2D PDR
          engine (Phase 4) and QR relocalization (Phase 5) are next.
        </div>
      )}

      <main className="app-content">
        {activeTab === "init" ? (
          <InitScreen
            diagnostics={diagnostics}
            lifecycleState={lifecycleState}
            onRequestPermissions={requestPermissions}
            onStartSensors={startSensors}
            onStopSensors={stopSensors}
          />
        ) : null}

        {activeTab === "diagnostics" ? (
          <DiagnosticsScreen
            diagnostics={diagnostics}
            steps={steps}
            heading={heading}
            onResetSteps={resetSteps}
            onSetUserHeightM={setUserHeightM}
            onStartCalibration={startCalibration}
            onFinishCalibration={finishCalibration}
            onCancelCalibration={cancelCalibration}
            onResetHeading={resetHeading}
            onAlignWalkingHeading={alignWalkingHeading}
            onClearReorientationFlag={clearReorientationFlag}
          />
        ) : null}

        {activeTab === "live" ? (
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Live Positioning</h2>
              <span className="badge warn">Phase 4</span>
            </div>
            <p className="muted">
              Steps ({steps.stepCount}, {steps.walkingState}) and heading (
              {heading.walkingHeadingDeg !== null
                ? `${heading.walkingHeadingDeg.toFixed(1)}° ${heading.headingReference}`
                : "uninitialized"}
              ) are active in Diagnostics. Sensor fusion, 2D X/Y coordinates,
              and drift monitoring arrive in Phase 4. No simulated coordinates
              are displayed.
            </p>
          </section>
        ) : null}

        {activeTab === "qr" ? (
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">QR Relocalization</h2>
              <span className="badge warn">Phase 5</span>
            </div>
            <p className="muted">
              On-demand camera scanning (native <code>BarcodeDetector</code>{" "}
              with approved <code>jsqr</code> fallback), CarePath{" "}
              <code>qr_payload</code> validation, and anchor drift correction
              will be implemented in Phase 5.
            </p>
          </section>
        ) : null}
      </main>

      <nav className="tab-bar" aria-label="Positioning navigation">
        <button
          type="button"
          className={`tab-btn ${activeTab === "init" ? "active" : ""}`}
          onClick={() => setActiveTab("init")}
        >
          Init
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "live" ? "active" : ""}`}
          onClick={() => setActiveTab("live")}
        >
          Live
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "qr" ? "active" : ""}`}
          onClick={() => setActiveTab("qr")}
        >
          QR
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === "diagnostics" ? "active" : ""}`}
          onClick={() => setActiveTab("diagnostics")}
        >
          Diagnostics
        </button>
      </nav>
    </div>
  );
}
