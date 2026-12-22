/**
 * Live Camera-Based AR Arrow Navigation Overlay
 *
 * Uses rear camera (`getUserMedia`) + device compass (`DeviceOrientationEvent`)
 * to point a smooth live directional arrow toward the next route waypoint.
 * Gracefully falls back to simulated radar/manual heading on desktop browsers.
 */

import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Camera,
  CameraOff,
  ChevronLeft,
  ChevronRight,
  Compass,
  Footprints,
  ScanLine,
  X,
} from "lucide-react";
import { trueHeadingToFacility } from "../../../../contracts/ts/index.ts";
import type { ComputedRoute } from "../lib/router.ts";
import { buildCameraGuidanceStep } from "../lib/pipelines/cameraGuidance.ts";
import { PdrStepDetector } from "../lib/pipelines/pdrTracker.ts";
import {
  analyzeVideoElementFrame,
  type SceneAnalysisResult,
} from "../lib/pipelines/cameraSceneAnalyzer.ts";
import { fuseNavigationDistance } from "../lib/pipelines/depthEstimator.ts";

interface Props {
  route: ComputedRoute;
  trueNorthOffsetDeg: number;
  northOffsetVerified: boolean;
  onClose: () => void;
}

export function CameraNavOverlay({
  route,
  trueNorthOffsetDeg,
  northOffsetVerified,
  onClose,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdrRef = useRef<PdrStepDetector>(new PdrStepDetector({ strideM: 0.72 }));
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatus, setCameraStatus] = useState("Tap Start Camera for live rear-view overlay");
  const [compassActive, setCompassActive] = useState(false);
  const [pdrActive, setPdrActive] = useState(false);
  const [pdrSteps, setPdrSteps] = useState(0);
  const [pdrDistM, setPdrDistM] = useState(0);
  const [scanEnabled, setScanEnabled] = useState(true);
  const [sceneAnalysis, setSceneAnalysis] = useState<SceneAnalysisResult | null>(null);
  const [deviceHeadingDeg, setDeviceHeadingDeg] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);

  const guidance = buildCameraGuidanceStep(route, stepIndex, deviceHeadingDeg);
  const fusedDist = guidance
    ? fuseNavigationDistance({
        blueprintRemainingM: guidance.distanceM,
        pdrWalkedSinceStepM: pdrDistM,
        doorSpanRatio: sceneAnalysis?.estimatedDoorSpanRatio ?? null,
      })
    : null;

  // Real DeviceMotionEvent accelerometer auto-step detection (PDR)
  useEffect(() => {
    if (!pdrActive) return;
    const onMotion = (ev: DeviceMotionEvent) => {
      const acc = ev.accelerationIncludingGravity ?? ev.acceleration;
      if (!acc) return;
      const detected = pdrRef.current.processSample(
        acc.x ?? 0,
        acc.y ?? 0,
        acc.z ?? 0,
        ev.timeStamp || Date.now()
      );
      if (detected) {
        const st = pdrRef.current.getState(true);
        setPdrSteps(st.steps);
        setPdrDistM(st.distanceM);
      }
    };
    window.addEventListener("devicemotion", onMotion);
    return () => window.removeEventListener("devicemotion", onMotion);
  }, [pdrActive]);

  // Auto-advance ONLY on flat same-floor segments. Floor transitions ALWAYS require explicit confirmation or QR scan!
  useEffect(() => {
    if (!guidance || guidance.isFloorChange) return;
    if (pdrDistM < Math.max(1.8, guidance.distanceM)) return;
    if (stepIndex < guidance.totalSteps - 1) {
      pdrRef.current.reset();
      setPdrSteps(0);
      setPdrDistM(0);
      setStepIndex((i) => i + 1);
    }
  }, [pdrDistM, guidance, stepIndex]);

  // Lightweight on-device optical doorway & lower-path clearance scan (~4 Hz)
  useEffect(() => {
    if (!cameraActive || !scanEnabled) {
      setSceneAnalysis(null);
      return;
    }
    if (!scratchCanvasRef.current) {
      scratchCanvasRef.current = document.createElement("canvas");
    }
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = scratchCanvasRef.current;
      if (!video || !canvas) return;
      const res = analyzeVideoElementFrame(video, canvas);
      if (res) setSceneAnalysis(res);
    }, 260);
    return () => window.clearInterval(timer);
  }, [cameraActive, scanEnabled]);

  useEffect(() => {
    return () => {
      const stream = videoRef.current?.srcObject as MediaStream | null;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const startCamera = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraStatus("Camera API unavailable on this browser — using radar preview.");
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraActive(true);
      setCameraStatus("Rear camera active");
    } catch {
      setCameraStatus("Camera permission denied or no camera — using radar preview.");
    }
  };

  const stopCamera = () => {
    const stream = videoRef.current?.srcObject as MediaStream | null;
    stream?.getTracks().forEach((t) => t.stop());
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraActive(false);
    setCameraStatus("Camera stopped (radar preview)");
  };

  useEffect(() => {
    if (!compassActive) return;
    const onOrient = (ev: DeviceOrientationEvent) => {
      const rawWebkit = (ev as DeviceOrientationEvent & { webkitCompassHeading?: number })
        .webkitCompassHeading;
      const trueHeading =
        typeof rawWebkit === "number"
          ? rawWebkit
          : typeof ev.alpha === "number"
            ? (360 - ev.alpha) % 360
            : null;
      if (trueHeading === null) return;
      const facilityHeading = trueHeadingToFacility(trueHeading, trueNorthOffsetDeg);
      setDeviceHeadingDeg(Math.round(facilityHeading));
    };
    window.addEventListener("deviceorientation", onOrient);
    return () => window.removeEventListener("deviceorientation", onOrient);
  }, [compassActive, trueNorthOffsetDeg]);

  const enableCompass = async () => {
    try {
      const doe = window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<"granted" | "denied">;
      };
      if (typeof doe?.requestPermission === "function") {
        const res = await doe.requestPermission();
        if (res !== "granted") {
          setCameraStatus("Compass permission denied — drag slider to simulate heading.");
          return;
        }
      }
      setCompassActive(true);
    } catch {
      setCameraStatus("Compass unavailable — drag slider to simulate heading.");
    }
  };

  if (!guidance) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "#0f172a",
        color: "#ffffff",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
      }}
    >
      {/* Live Camera Feed or Blueprint Radar Fallback */}
      <video
        ref={videoRef}
        playsInline
        muted
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          opacity: cameraActive ? 0.92 : 0,
          transition: "opacity 240ms ease",
        }}
      />
      {!cameraActive && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            background:
              "radial-gradient(circle at 50% 45%, rgba(40,181,168,0.22) 0%, rgba(15,23,42,0.96) 68%)",
          }}
        />
      )}

      {/* Top HUD */}
      <div
        style={{
          position: "relative",
          zIndex: 2,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "14px 16px",
          gap: 10,
          background: "linear-gradient(180deg, rgba(15,23,42,0.82) 0%, transparent 100%)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span
            className="pill"
            style={{
              background: route.allVerified ? "rgba(40,181,168,0.28)" : "rgba(243,152,26,0.28)",
              color: "#fff",
              border: "1px solid rgba(255,255,255,0.25)",
              fontSize: 11,
            }}
          >
            {route.allVerified ? "VERIFIED ROUTE" : "UNVERIFIED PREVIEW"}
          </span>
          <span style={{ fontSize: 11.5, opacity: 0.85 }}>
            {northOffsetVerified ? `True North ${trueNorthOffsetDeg.toFixed(1)}°` : "North Unverified"}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={onClose}
          style={{ borderRadius: 9999, background: "rgba(255,255,255,0.16)", color: "#fff", border: "1px solid rgba(255,255,255,0.28)" }}
        >
          <X size={15} /> Close
        </button>
      </div>

      {/* Center Directional Arrow */}
      <div
        style={{
          position: "relative",
          zIndex: 2,
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: 20,
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: 176,
            height: 176,
            borderRadius: "50%",
            background: "rgba(15,23,42,0.52)",
            border: `2px solid ${guidance.isFloorChange ? "#f3981a" : "#28b5a8"}`,
            display: "grid",
            placeItems: "center",
            boxShadow: guidance.isFloorChange
              ? "0 0 42px rgba(243,152,26,0.45)"
              : "0 0 42px rgba(40,181,168,0.45)",
            marginBottom: 18,
          }}
        >
          <div
            style={{
              transform: `rotate(${guidance.relativeArrowDeg}deg)`,
              transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
              display: "grid",
              placeItems: "center",
            }}
          >
            <ArrowUp
              size={92}
              strokeWidth={2.6}
              color={guidance.isFloorChange ? "#ffc069" : "#88e5dc"}
            />
          </div>
        </div>
        <div style={{ fontSize: 28, fontWeight: 800, letterSpacing: "-0.02em" }}>
          {guidance.turnLabel}
        </div>
        <div style={{ fontSize: 15, opacity: 0.9, marginTop: 4 }}>
          <strong>{(fusedDist?.remainingM ?? guidance.distanceM).toFixed(1)} m</strong> to next point
          {" · "}{fusedDist?.source ?? "BLUEPRINT"}
          {fusedDist?.opticalDoorRangeM ? ` · optical ~${fusedDist.opticalDoorRangeM} m` : ""}
        </div>
        <div
          style={{
            marginTop: 10,
            maxWidth: 440,
            padding: "8px 14px",
            borderRadius: 14,
            background: "rgba(15,23,42,0.62)",
            fontSize: 13.5,
          }}
        >
          {guidance.instruction}
        </div>
        {sceneAnalysis && (
          <div
            style={{
              marginTop: 8,
              maxWidth: 440,
              padding: "6px 12px",
              borderRadius: 9999,
              fontSize: 11.5,
              fontWeight: 600,
              background:
                sceneAnalysis.status === "OBSTACLE_CAUTION"
                  ? "rgba(220,38,38,0.38)"
                  : sceneAnalysis.status === "DOOR_CANDIDATE"
                    ? "rgba(40,181,168,0.36)"
                    : "rgba(15,23,42,0.58)",
              border: "1px solid rgba(255,255,255,0.22)",
            }}
          >
            EXPERIMENTAL HINT · {sceneAnalysis.status.replace(/_/g, " ")} ({Math.round(sceneAnalysis.confidence * 100)}%) · {sceneAnalysis.message}
          </div>
        )}
        {guidance.isFloorChange && (
          <button
            type="button"
            className="btn btn-primary"
            style={{ marginTop: 12, borderRadius: 9999 }}
            onClick={() => {
              pdrRef.current.reset();
              setPdrSteps(0);
              setPdrDistM(0);
              setStepIndex((i) => Math.min(guidance.totalSteps - 1, i + 1));
            }}
          >
            Confirm: I reached the next floor ({guidance.floorChangeDirection?.toUpperCase()})
          </button>
        )}
      </div>

      {/* Bottom Controls */}
      <div
        style={{
          position: "relative",
          zIndex: 2,
          padding: "14px 16px 20px",
          background: "linear-gradient(0deg, rgba(15,23,42,0.92) 0%, rgba(15,23,42,0.5) 85%, transparent 100%)",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
          {cameraActive ? (
            <button type="button" className="btn btn-sm" onClick={stopCamera}>
              <CameraOff size={14} /> Stop Camera
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void startCamera()}>
              <Camera size={14} /> Start Camera
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm ${compassActive ? "btn-primary" : ""}`}
            onClick={() => void enableCompass()}
          >
            <Compass size={14} /> {compassActive ? "Compass Live" : "Enable Compass"}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${pdrActive ? "btn-primary" : ""}`}
            onClick={async () => {
              if (!pdrActive) {
                const dme = window.DeviceMotionEvent as unknown as {
                  requestPermission?: () => Promise<"granted" | "denied">;
                };
                if (typeof dme?.requestPermission === "function") {
                  const res = await dme.requestPermission().catch(() => "denied");
                  if (res !== "granted") {
                    setCameraStatus("Motion permission denied — tap +1 Step to simulate.");
                    return;
                  }
                }
              }
              setPdrActive((v) => !v);
            }}
          >
            <Footprints size={14} /> {pdrActive ? `PDR Live (${pdrSteps})` : "Auto PDR"}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${scanEnabled ? "btn-primary" : ""}`}
            onClick={() => setScanEnabled((v) => !v)}
            title="On-device doorway & clearance optical heuristic scan (not certified safety)"
          >
            <ScanLine size={14} /> Scene Scan
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              pdrRef.current.manualStep();
              const st = pdrRef.current.getState(pdrActive);
              setPdrSteps(st.steps);
              setPdrDistM(st.distanceM);
            }}
            title="Simulate 1 walking step (0.72 m)"
          >
            +1 Step ({pdrDistM.toFixed(1)}m)
          </button>
          <span style={{ fontSize: 11.5, opacity: 0.8 }}>{cameraStatus}</span>
        </div>

        {/* Manual heading slider for desktop testing */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, maxWidth: 420, width: "100%", margin: "0 auto" }}>
          <span style={{ fontSize: 11.5, opacity: 0.8, whiteSpace: "nowrap" }}>Heading {deviceHeadingDeg}°</span>
          <input
            type="range"
            min={0}
            max={359}
            value={deviceHeadingDeg}
            onChange={(e) => setDeviceHeadingDeg(Number(e.target.value))}
            style={{ flex: 1, accentColor: "#28b5a8" }}
          />
          <span style={{ fontSize: 11.5, opacity: 0.8, whiteSpace: "nowrap" }}>
            Target {Math.round(guidance.targetBearingDeg)}°
          </span>
        </div>

        {/* Step-through navigation */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={stepIndex <= 0}
            onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft size={14} /> Prev
          </button>
          <span className="mono" style={{ fontSize: 12 }}>
            Step {guidance.stepIndex + 1} / {guidance.totalSteps}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={stepIndex >= guidance.totalSteps - 1}
            onClick={() => setStepIndex((i) => Math.min(guidance.totalSteps - 1, i + 1))}
          >
            Walk Next <ChevronRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
