import { useCallback, useEffect, useRef, useState } from "react";
import type { QrAnchor } from "../../contracts/reexports.ts";
import { CameraManager } from "../../qr/CameraManager.ts";
import { QRScanner } from "../../qr/QRScanner.ts";
import type { PositioningPipelineSnapshot } from "../../types/pdr.ts";
import type {
  AnchorCorrectionResult,
  CameraSnapshot,
  QrRelocalizationDiagnostics,
  QrScannerEngine,
} from "../../types/qr.ts";

interface QrRelocalizeScreenProps {
  positioning: PositioningPipelineSnapshot;
  qrDiagnostics: QrRelocalizationDiagnostics;
  mockAnchors: ReadonlyArray<QrAnchor>;
  sourceMode: "mock_fixture" | "live_bundle" | "none";
  onProcessPhysicalQr: (rawText: string) => AnchorCorrectionResult;
  onSimulateMockQr: (anchor: QrAnchor) => AnchorCorrectionResult;
}

const SCAN_INTERVAL_MS = 180;
const MAX_CANVAS_WIDTH = 640;

function fmt(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(digits);
}

function cameraBadgeClass(status: CameraSnapshot["status"]): string {
  if (status === "active") return "badge ok";
  if (status === "denied" || status === "unavailable" || status === "error") {
    return "badge err";
  }
  return "badge warn";
}

function scanBadgeClass(status: QrRelocalizationDiagnostics["lastScanStatus"]): string {
  if (status === "accepted") return "badge ok";
  if (status === "rejected") return "badge err";
  return "badge";
}

export function QrRelocalizeScreen({
  positioning,
  qrDiagnostics,
  mockAnchors,
  sourceMode,
  onProcessPhysicalQr,
  onSimulateMockQr,
}: QrRelocalizeScreenProps) {
  const cameraRef = useRef<CameraManager | null>(null);
  const scannerRef = useRef<QRScanner | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  if (!cameraRef.current) {
    cameraRef.current = new CameraManager();
  }
  if (!scannerRef.current) {
    scannerRef.current = new QRScanner();
  }

  const [camera, setCamera] = useState<CameraSnapshot>(() =>
    cameraRef.current!.getSnapshot()
  );
  const [scannerEngine, setScannerEngine] = useState<QrScannerEngine>("unavailable");
  const [isScanning, setIsScanning] = useState(false);

  const stopCameraAndLoop = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    setIsScanning(false);
    cameraRef.current?.stop();
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    const cam = cameraRef.current!;
    const scanner = scannerRef.current!;
    const unsub = cam.subscribe((snap) => setCamera(snap));
    return () => {
      unsub();
      if (scanTimerRef.current !== null) {
        window.clearInterval(scanTimerRef.current);
        scanTimerRef.current = null;
      }
      cam.dispose();
      scanner.dispose();
    };
  }, []);

  const runSingleScanTick = useCallback(async () => {
    const video = videoRef.current;
    const scanner = scannerRef.current;
    if (!video || !scanner || video.readyState < 2) return;

    const engine = scanner.getActiveEngine();
    let imageData: ImageData | null = null;
    if (engine === "jsqr") {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (vw <= 0 || vh <= 0) return;
      const scale = Math.min(1, MAX_CANVAS_WIDTH / vw);
      const cw = Math.max(1, Math.round(vw * scale));
      const ch = Math.max(1, Math.round(vh * scale));
      const canvas = canvasRef.current ?? document.createElement("canvas");
      canvasRef.current = canvas;
      if (canvas.width !== cw) canvas.width = cw;
      if (canvas.height !== ch) canvas.height = ch;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, cw, ch);
      imageData = ctx.getImageData(0, 0, cw, ch);
    }

    const detected = await scanner.scanFrame({
      source: video,
      imageData,
    });
    if (!detected) return;

    const result = onProcessPhysicalQr(detected.rawText);
    if (result.applied) {
      stopCameraAndLoop();
    }
  }, [onProcessPhysicalQr, stopCameraAndLoop]);

  const handleStartScanner = async () => {
    const cam = cameraRef.current!;
    const scanner = scannerRef.current!;
    scanner.resetDebounce();

    const stream = await cam.start();
    if (!stream) return;

    if (videoRef.current) {
      videoRef.current.srcObject = stream as unknown as MediaStream;
      try {
        await videoRef.current.play();
      } catch {
        // Ignore autoplay rejection; playsInline + muted handles iOS Safari.
      }
    }

    const engine = await scanner.initialize();
    setScannerEngine(engine);
    if (engine === "unavailable") {
      stopCameraAndLoop();
      return;
    }

    setIsScanning(true);
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
    }
    scanTimerRef.current = window.setInterval(() => {
      void runSingleScanTick();
    }, SCAN_INTERVAL_MS);
  };

  const pdr = positioning.diagnostics;

  return (
    <>
      {sourceMode === "mock_fixture" ? (
        <div className="banner">
          SIMULATED MOCK QR SCAN — MOCK FIXTURE DATA (NOT PHYSICAL CAMERA OR
          PRODUCTION RECORDS) · sourceMode: mock_fixture
        </div>
      ) : null}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">QR Anchor Relocalization (Phase 5)</h2>
          <span className={cameraBadgeClass(camera.status)}>{camera.status}</span>
        </div>

        <p className="muted" style={{ marginBottom: 8 }}>
          QR coordinates identify a validated anchor/NavNode reference. They do
          not guarantee the visitor&apos;s exact camera position. The initial
          1.0 m accuracy radius is a conservative engineering estimate, not a
          measured production guarantee.
        </p>
        <p className="muted" style={{ marginBottom: 10 }}>
          QR-derived heading is a nominal facing estimate based on the
          assumption that the visitor is facing the sticker. It is not verified
          body or walking direction. Gyroscope and PDR updates refine the
          heading afterward.
        </p>

        <div className="qr-preview-wrap">
          <video
            ref={videoRef}
            className="qr-video"
            playsInline
            muted
            autoPlay
            aria-label="QR camera scanner preview"
          />
          {!isScanning ? (
            <div className="qr-video-overlay">
              Camera stopped (no video is recorded or uploaded)
            </div>
          ) : null}
        </div>

        {camera.errorMessage ? (
          <p className="muted" style={{ marginTop: 8, color: "#fca5a5" }}>
            [{camera.errorCode}] {camera.errorMessage} Use the Live tab&apos;s
            manual start fallback or mock simulation below for desktop testing.
          </p>
        ) : null}

        <div className="button-row" style={{ marginTop: 12 }}>
          {!isScanning ? (
            <button
              type="button"
              className="btn primary"
              onClick={() => void handleStartScanner()}
            >
              Start Camera Scan
            </button>
          ) : (
            <button
              type="button"
              className="btn danger"
              onClick={stopCameraAndLoop}
            >
              Stop Camera
            </button>
          )}
        </div>

        <div className="kv-grid" style={{ marginTop: 12 }}>
          <span className="kv-label">Scanner Engine</span>
          <span className="kv-value">{scannerEngine}</span>
          <span className="kv-label">Active Facility / Floor</span>
          <span className="kv-value">
            {pdr.facilityId || "—"} / {pdr.floorId ?? "—"}
          </span>
          <span className="kv-label">Lifecycle Status</span>
          <span className="kv-value">{pdr.lifecycleState}</span>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Last Scan &amp; Anchor Reference</h2>
          <span className={scanBadgeClass(qrDiagnostics.lastScanStatus)}>
            {qrDiagnostics.lastScanStatus}
          </span>
        </div>
        <div className="kv-grid">
          <span className="kv-label">Scan Origin</span>
          <span className="kv-value">{qrDiagnostics.lastScanOrigin ?? "—"}</span>
          <span className="kv-label">Last Accepted Anchor</span>
          <span className="kv-value">
            {qrDiagnostics.lastAcceptedShortCode
              ? `${qrDiagnostics.lastAcceptedShortCode} (${qrDiagnostics.lastAcceptedAnchorId})`
              : "—"}
          </span>
          <span className="kv-label">Anchor Reference (X / Y / Z)</span>
          <span className="kv-value">
            {pdr.initializedSource === "qr_anchor" && pdr.xRoundedM !== null
              ? `${fmt(pdr.xRoundedM, 3)} / ${fmt(pdr.yRoundedM, 3)} / ${fmt(pdr.zM, 3)} m`
              : "—"}
          </span>
          <span className="kv-label">Position Uncertainty (95%)</span>
          <span className="kv-value">{fmt(pdr.accuracyRadiusM, 2)} m</span>
          <span className="kv-label">Nominal Heading (±uncertainty)</span>
          <span className="kv-value">
            {pdr.walkingHeadingDeg !== null
              ? `${fmt(pdr.walkingHeadingDeg, 1)}° (±${fmt(pdr.headingAccuracyDeg, 1)}°)`
              : "—"}
          </span>
          <span className="kv-label">Drift Residual on Last Fix</span>
          <span className="kv-value">
            {qrDiagnostics.lastResidualM !== null
              ? `${fmt(qrDiagnostics.lastResidualM, 2)} m`
              : "—"}
          </span>
          <span className="kv-label">Floor Transition</span>
          <span className="kv-value">
            {qrDiagnostics.lastFloorChangeLabel ?? "—"}
          </span>
          <span className="kv-label">Accepted / Rejected / Debounced</span>
          <span className="kv-value">
            {qrDiagnostics.acceptedCount} / {qrDiagnostics.rejectedCount} /{" "}
            {qrDiagnostics.duplicateSuppressedCount}
          </span>
        </div>

        {qrDiagnostics.lastScanMessage ? (
          <p className="muted" style={{ marginTop: 8 }}>
            {qrDiagnostics.lastScanMessage}
          </p>
        ) : null}
        {qrDiagnostics.lastWarnings.length > 0 ? (
          <p className="muted" style={{ marginTop: 4, color: "#fde68a" }}>
            Warning: {qrDiagnostics.lastWarnings.join(" ")}
          </p>
        ) : null}
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">Simulate Mock QR Scan (Dev Only)</h2>
          <span className="badge warn">mock_fixture</span>
        </div>
        <p className="muted" style={{ marginBottom: 10 }}>
          Mock fixture data — NOT physical camera scans or production hospital
          records. Each button passes <code>JSON.stringify(anchor.qr_payload)</code>{" "}
          through the exact same parser, resolver, and atomic correction pipeline
          as a live camera scan.
        </p>
        <div className="button-row">
          {mockAnchors.map((anchor) => (
            <button
              key={anchor.id}
              type="button"
              className="btn small"
              onClick={() => onSimulateMockQr(anchor)}
            >
              {anchor.id} ({anchor.short_code})
            </button>
          ))}
        </div>
      </section>
    </>
  );
}
