/**
 * Live Camera-Based AR Arrow Navigation Overlay
 *
 * Uses rear camera (`getUserMedia`) + device compass (`DeviceOrientationEvent`)
 * to point a smooth live directional arrow toward the next route waypoint.
 * Gracefully falls back to simulated radar/manual heading on desktop browsers.
 */

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Camera, CameraOff, ChevronLeft, ChevronRight, Compass, X } from "lucide-react";
import { trueHeadingToFacility } from "../../../../contracts/ts/index.ts";
import type { ComputedRoute } from "../lib/router.ts";
import { buildCameraGuidanceStep } from "../lib/pipelines/cameraGuidance.ts";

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
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatus, setCameraStatus] = useState("Tap Start Camera for live rear-view overlay");
  const [compassActive, setCompassActive] = useState(false);
  const [deviceHeadingDeg, setDeviceHeadingDeg] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);

  const guidance = buildCameraGuidanceStep(route, stepIndex, deviceHeadingDeg);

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
          {guidance.distanceM.toFixed(1)} m to next point · {guidance.remainingTotalM.toFixed(1)} m total remaining
        </div>
        <div
          style={{
            marginTop: 10,
            maxWidth: 420,
            padding: "8px 14px",
            borderRadius: 14,
            background: "rgba(15,23,42,0.62)",
            fontSize: 13.5,
          }}
        >
          {guidance.instruction}
        </div>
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
