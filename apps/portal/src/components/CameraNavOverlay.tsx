/**
 * Accessible Visual Wayfinding Overlay (Camera + Auto Compass + Auto PDR)
 *
 * Designed for zero cognitive load and language-barrier-free navigation:
 * - Automatically starts rear camera, heading sensor, step tracking, and
 *   haptic turn alerts (zero technical toggles or sliders for visitors).
 * - High-contrast directional signage (Swiss/transit clarity, no neon glows).
 * - Built-in "Show to Staff" full-screen visual card for deaf / non-verbal
 *   visitors or anyone crossing a language barrier.
 */

import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Hand,
  MapPin,
  TrendingDown,
  TrendingUp,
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
  destinationLabel?: string;
  destinationFloorLabel?: string;
  trueNorthOffsetDeg: number;
  northOffsetVerified: boolean;
  onClose: () => void;
}

function vibrate(pattern: number | number[]) {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore on devices without haptics.
  }
}

export function CameraNavOverlay({
  route,
  destinationLabel = route.nodes[route.nodes.length - 1]?.label ?? "Destination",
  destinationFloorLabel,
  trueNorthOffsetDeg,
  onClose,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdrRef = useRef<PdrStepDetector>(new PdrStepDetector({ strideM: 0.72 }));

  const [cameraActive, setCameraActive] = useState(false);
  const [sensorLive, setSensorLive] = useState(false);
  const [pdrDistM, setPdrDistM] = useState(0);
  const [sceneAnalysis, setSceneAnalysis] = useState<SceneAnalysisResult | null>(null);
  const [deviceHeadingDeg, setDeviceHeadingDeg] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [showStaffCard, setShowStaffCard] = useState(false);

  const guidance = buildCameraGuidanceStep(route, stepIndex, deviceHeadingDeg);
  const isArrived = stepIndex >= route.steps.length - 1 && Boolean(guidance && (guidance.distanceM - pdrDistM) <= 1.2);
  const fusedDist = guidance
    ? fuseNavigationDistance({
        blueprintRemainingM: guidance.distanceM,
        pdrWalkedSinceStepM: pdrDistM,
        doorSpanRatio: sceneAnalysis?.estimatedDoorSpanRatio ?? null,
      })
    : null;

  // Haptic alert on every turn / floor change / arrival for deaf & low-vision visitors.
  useEffect(() => {
    if (!guidance) return;
    if (isArrived) {
      vibrate([120, 60, 120, 60, 240]);
    } else if (guidance.isFloorChange) {
      vibrate([180, 90, 180]);
    } else if (stepIndex > 0) {
      vibrate(80);
    }
  }, [stepIndex, guidance?.isFloorChange, isArrived]);

  // Auto-start rear camera, heading sensor, and PDR accelerometer without nagging buttons.
  useEffect(() => {
    let cancelled = false;

    const bootCamera = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) return;
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraActive(true);
      } catch {
        // Silent graceful fallback to high-contrast solid signage view.
      }
    };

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
      setDeviceHeadingDeg(Math.round(trueHeadingToFacility(trueHeading, trueNorthOffsetDeg)));
      setSensorLive(true);
    };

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
        setPdrDistM(pdrRef.current.getState(true).distanceM);
      }
    };

    void bootCamera();
    window.addEventListener("deviceorientation", onOrient);
    window.addEventListener("devicemotion", onMotion);

    return () => {
      cancelled = true;
      window.removeEventListener("deviceorientation", onOrient);
      window.removeEventListener("devicemotion", onMotion);
      const stream = videoRef.current?.srcObject as MediaStream | null;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [trueNorthOffsetDeg]);

  // Auto-advance only on flat same-floor segments; floor changes require visual confirmation.
  useEffect(() => {
    if (!guidance || guidance.isFloorChange) return;
    if (pdrDistM < Math.max(1.8, guidance.distanceM)) return;
    if (stepIndex < guidance.totalSteps - 1) {
      pdrRef.current.reset();
      setPdrDistM(0);
      setStepIndex((i) => i + 1);
    }
  }, [pdrDistM, guidance, stepIndex]);

  // Silent on-device obstacle caution scan while camera is active (~2.5 Hz).
  useEffect(() => {
    if (!cameraActive) return;
    if (!scratchCanvasRef.current) scratchCanvasRef.current = document.createElement("canvas");
    const timer = window.setInterval(() => {
      if (!videoRef.current || !scratchCanvasRef.current) return;
      const res = analyzeVideoElementFrame(videoRef.current, scratchCanvasRef.current);
      if (res) setSceneAnalysis(res);
    }, 400);
    return () => window.clearInterval(timer);
  }, [cameraActive]);

  if (!guidance) return null;

  const progressPct = Math.round(((guidance.stepIndex + 1) / Math.max(1, guidance.totalSteps)) * 100);
  const remainingM = Math.max(0, fusedDist?.remainingM ?? guidance.distanceM);

  const handleNext = () => {
    pdrRef.current.reset();
    setPdrDistM(0);
    setStepIndex((i) => Math.min(guidance.totalSteps - 1, i + 1));
  };

  const handlePrev = () => {
    pdrRef.current.reset();
    setPdrDistM(0);
    setStepIndex((i) => Math.max(0, i - 1));
  };

  // Language-free "Show to Staff" full-screen assistance card.
  if (showStaffCard) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Destination help card"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 130,
          background: "#FFFFFF",
          color: "#0F172A",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "28px 24px 36px",
        }}
      >
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            onClick={() => setShowStaffCard(false)}
            aria-label="Close help card"
            style={{
              minHeight: 44,
              minWidth: 44,
              borderRadius: 12,
              border: "1px solid #CBD5E1",
              background: "#F8FAFC",
              color: "#0F172A",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: "0 14px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <X size={18} /> Back
          </button>
        </div>

        <div style={{ textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 84,
              height: 84,
              borderRadius: 24,
              background: "#0F766E",
              color: "#FFFFFF",
              display: "grid",
              placeItems: "center",
            }}
          >
            <MapPin size={44} strokeWidth={2.2} />
          </div>
          <div style={{ fontSize: 15, fontWeight: 600, color: "#475569" }}>
            Please point me to
          </div>
          <div style={{ fontSize: 34, fontWeight: 800, lineHeight: 1.12, letterSpacing: "-0.025em", maxWidth: 420 }}>
            {destinationLabel}
          </div>
          {destinationFloorLabel && (
            <div
              style={{
                padding: "8px 18px",
                borderRadius: 9999,
                background: "#F1F5F9",
                fontSize: 18,
                fontWeight: 700,
                color: "#0F172A",
              }}
            >
              Floor {destinationFloorLabel}
            </div>
          )}
        </div>

        <div style={{ textAlign: "center", fontSize: 13, color: "#64748B" }}>
          Show this screen to staff or security
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "#0B1220",
        color: "#FFFFFF",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        fontFamily: "var(--font-sans)",
      }}
    >
      {/* Rear camera background (clean, unblurred, zero sci-fi overlays) */}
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
          opacity: cameraActive ? 0.86 : 0,
          transition: "opacity 220ms cubic-bezier(0.23, 1, 0.32, 1)",
        }}
      />

      {/* Subtle legibility scrims only at top & bottom */}
      <div
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          background: cameraActive
            ? "linear-gradient(180deg, rgba(11,18,32,0.78) 0%, rgba(11,18,32,0.18) 38%, rgba(11,18,32,0.28) 62%, rgba(11,18,32,0.92) 100%)"
            : "#0B1220",
        }}
      />

      {/* Minimal Top Bar */}
      <header
        style={{
          position: "relative",
          zIndex: 2,
          padding: "14px 16px 10px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "rgba(255,255,255,0.78)" }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 9999,
                background: sensorLive ? "#2DD4BF" : "#F59E0B",
                flexShrink: 0,
              }}
            />
            <span>{destinationFloorLabel ? `Floor ${destinationFloorLabel}` : "Live Guidance"}</span>
          </div>
          <div
            style={{
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: "-0.015em",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {destinationLabel}
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close navigation"
          style={{
            minHeight: 44,
            minWidth: 44,
            borderRadius: 12,
            border: "1px solid rgba(255,255,255,0.24)",
            background: "rgba(15,23,42,0.68)",
            color: "#FFFFFF",
            display: "grid",
            placeItems: "center",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <X size={20} />
        </button>
      </header>

      {/* Thin Step Progress Bar */}
      <div style={{ position: "relative", zIndex: 2, padding: "0 16px" }}>
        <div style={{ height: 4, borderRadius: 9999, background: "rgba(255,255,255,0.18)", overflow: "hidden" }}>
          <div
            style={{
              height: "100%",
              width: `${progressPct}%`,
              background: "#2DD4BF",
              transition: "width 240ms cubic-bezier(0.23, 1, 0.32, 1)",
            }}
          />
        </div>
      </div>

      {/* High-Contrast Signage Arrow Center */}
      <main
        aria-live="polite"
        style={{
          position: "relative",
          zIndex: 2,
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          padding: "16px 24px",
          textAlign: "center",
          gap: 14,
        }}
      >
        <div
          style={{
            width: 148,
            height: 148,
            borderRadius: 36,
            background: isArrived
              ? "#0F766E"
              : guidance.isFloorChange
                ? "#B45309"
                : "#0F172A",
            border: `3px solid ${
              isArrived ? "#5EEAD4" : guidance.isFloorChange ? "#FCD34D" : "#2DD4BF"
            }`,
            display: "grid",
            placeItems: "center",
          }}
        >
          {isArrived ? (
            <Check size={82} strokeWidth={2.8} color="#FFFFFF" />
          ) : guidance.isFloorChange ? (
            guidance.floorChangeDirection === "down" ? (
              <TrendingDown size={80} strokeWidth={2.5} color="#FFFFFF" />
            ) : (
              <TrendingUp size={80} strokeWidth={2.5} color="#FFFFFF" />
            )
          ) : (
            <div
              style={{
                transform: `rotate(${guidance.relativeArrowDeg}deg)`,
                transition: "transform 200ms cubic-bezier(0.23, 1, 0.32, 1)",
                display: "grid",
                placeItems: "center",
              }}
            >
              <ArrowUp size={84} strokeWidth={2.8} color="#FFFFFF" />
            </div>
          )}
        </div>

        <div>
          <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: "-0.025em", lineHeight: 1.1 }}>
            {isArrived ? "Arrived" : guidance.turnLabel}
          </div>
          {!isArrived && (
            <div
              style={{
                fontSize: 22,
                fontWeight: 700,
                color: "#5EEAD4",
                marginTop: 4,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {remainingM.toFixed(0)} m
            </div>
          )}
        </div>

        <p
          style={{
            margin: 0,
            maxWidth: 340,
            fontSize: 15,
            lineHeight: 1.45,
            color: "rgba(255,255,255,0.92)",
          }}
        >
          {isArrived ? `You have reached ${destinationLabel}.` : guidance.instruction}
        </p>

        {sceneAnalysis?.status === "OBSTACLE_CAUTION" && (
          <div
            role="alert"
            style={{
              padding: "8px 14px",
              borderRadius: 10,
              background: "#991B1B",
              color: "#FFFFFF",
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            Watch ahead — obstacle nearby
          </div>
        )}
      </main>

      {/* Clean Bottom Action Dock (1 primary action + Show to Staff + Prev) */}
      <footer
        style={{
          position: "relative",
          zIndex: 2,
          padding: "12px 16px 24px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          maxWidth: 480,
          width: "100%",
          margin: "0 auto",
        }}
      >
        <button
          type="button"
          onClick={() => setShowStaffCard(true)}
          style={{
            minHeight: 44,
            borderRadius: 12,
            border: "1px solid rgba(255,255,255,0.22)",
            background: "rgba(255,255,255,0.1)",
            color: "#FFFFFF",
            fontSize: 14,
            fontWeight: 600,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            cursor: "pointer",
          }}
        >
          <Hand size={17} /> Show Destination to Staff
        </button>

        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 10 }}>
          <button
            type="button"
            disabled={stepIndex <= 0}
            onClick={handlePrev}
            aria-label="Previous step"
            style={{
              minHeight: 50,
              minWidth: 50,
              borderRadius: 14,
              border: "1px solid rgba(255,255,255,0.22)",
              background: "rgba(255,255,255,0.08)",
              color: "#FFFFFF",
              opacity: stepIndex <= 0 ? 0.35 : 1,
              display: "grid",
              placeItems: "center",
              cursor: stepIndex <= 0 ? "default" : "pointer",
            }}
          >
            <ChevronLeft size={22} />
          </button>

          <button
            type="button"
            onClick={isArrived ? onClose : handleNext}
            style={{
              minHeight: 50,
              borderRadius: 14,
              border: "none",
              background: "#14B8A6",
              color: "#042F2E",
              fontSize: 16,
              fontWeight: 800,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              cursor: "pointer",
            }}
          >
            {isArrived
              ? "Done"
              : guidance.isFloorChange
                ? `Reached Floor (${guidance.floorChangeDirection === "down" ? "Down" : "Up"})`
                : "Next Step"}
            {!isArrived && <ChevronRight size={20} />}
          </button>
        </div>
      </footer>
    </div>
  );
}
