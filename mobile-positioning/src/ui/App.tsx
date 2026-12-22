import { useState } from "react";
import { useSensorController } from "./hooks/useSensorController.ts";
import { DiagnosticsScreen } from "./screens/DiagnosticsScreen.tsx";
import { InitScreen } from "./screens/InitScreen.tsx";
import { LiveTrackingScreen } from "./screens/LiveTrackingScreen.tsx";
import { QrRelocalizeScreen } from "./screens/QrRelocalizeScreen.tsx";

type TabId = "init" | "live" | "qr" | "diagnostics";

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("init");
  const {
    diagnostics,
    steps,
    heading,
    positioning,
    qrDiagnostics,
    mockAnchors,
    bundleSourceMode,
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
    initializeManualPin,
    resetPositioning,
    processPhysicalQr,
    simulateMockQr,
  } = useSensorController();

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">CarePath Mobile Positioning</h1>
          <p className="app-subtitle">
            Phase 6 · Positioning Module &amp; Integration Ready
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
          Phase 6 complete: sensors, steps, heading, 2D PDR, QR relocalization
          (mock_fixture mode) &amp; PositioningAdapter. Phase 7 real-device
          validation pending.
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

        {activeTab === "live" ? (
          <LiveTrackingScreen
            diagnostics={diagnostics}
            positioning={positioning}
            onStartSensors={startSensors}
            onStopSensors={stopSensors}
            onInitializeManualPin={initializeManualPin}
            onResetPositioning={resetPositioning}
          />
        ) : null}

        {activeTab === "qr" ? (
          <QrRelocalizeScreen
            positioning={positioning}
            qrDiagnostics={qrDiagnostics}
            mockAnchors={mockAnchors}
            sourceMode={bundleSourceMode}
            onProcessPhysicalQr={processPhysicalQr}
            onSimulateMockQr={simulateMockQr}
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
