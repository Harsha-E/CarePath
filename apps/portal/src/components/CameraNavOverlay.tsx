/**
 * Real-Time Glossy Claymorphic Wayfinding Overlay
 * (Rear Camera + Live GPS/Altitude + Compass + PDR + Obstacle Caution)
 *
 * - Matches CarePath's signature Soft 3D Clay & Frosted Glass UI.
 * - Tracks live WGS-84 GPS coordinates, GPS altitude (when reported by device),
 *   building origin coordinates, relative floor height (+m above ground), and
 *   continuous segment progress via accelerometer PDR.
 * - Never fabricates missing altitude or GPS values — clearly labels unavailable
 *   hardware sensors.
 * - Built-in "Show Destination to Staff" full-screen card for deaf / non-verbal
 *   visitors or language barriers.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Hand,
  LocateFixed,
  MapPin,
  Mountain,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import { trueHeadingToFacility, type GeoReference } from "../../../../contracts/ts/index.ts";
import type { ComputedRoute } from "../lib/router.ts";
import { bearingToCardinal, buildCameraGuidanceStep } from "../lib/pipelines/cameraGuidance.ts";
import {
  AdaptivePdrEngine,
  createPlatformVioAdapter,
  DynamicObstacleTracker,
  type PositioningSession,
} from "../lib/positioning/index.ts";
import {
  analyzeVideoElementFrame,
  type SceneAnalysisResult,
} from "../lib/pipelines/cameraSceneAnalyzer.ts";
import { fuseNavigationDistance } from "../lib/pipelines/depthEstimator.ts";
import { gpsToFacilityMeters } from "../lib/pipelines/coordinateTransform.ts";
import { matchFloorByAltitude } from "../lib/collegeBuilding.ts";

export interface NavFloorMeta {
  id: string;
  floor_label: string;
  elevation_m: number;
}

interface Props {
  route: ComputedRoute;
  positioningSession?: PositioningSession;
  destinationLabel?: string;
  destinationFloorLabel?: string;
  buildingName?: string;
  geoRef?: GeoReference | null;
  groundAltitudeM?: number | null;
  floors?: NavFloorMeta[];
  trueNorthOffsetDeg: number;
  northOffsetVerified: boolean;
  onClose: () => void;
  /** Called when the visitor arrives and chooses to navigate somewhere else from here. */
  onArrivedContinue?: (arrivedNodeId: string) => void;
}

interface LiveGpsState {
  lat: number;
  lng: number;
  accuracyM: number;
  altitudeM: number | null;
  altitudeAccuracyM: number | null;
  headingDeg: number | null;
  localX: number | null;
  localY: number | null;
  distanceFromOriginM: number | null;
  source: "gps";
  timestampMs: number;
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
  positioningSession,
  destinationLabel = route.nodes[route.nodes.length - 1]?.label ?? "Destination",
  destinationFloorLabel,
  buildingName,
  geoRef = null,
  groundAltitudeM = null,
  floors = [],
  trueNorthOffsetDeg,
  northOffsetVerified,
  onClose,
  onArrivedContinue,
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hasAbsoluteRef = useRef(false);
  const pdrRef = useRef<AdaptivePdrEngine>(new AdaptivePdrEngine({ defaultStrideM: 0.72 }));
  const vioRef = useRef(createPlatformVioAdapter());
  const obstacleTrackerRef = useRef<DynamicObstacleTracker>(
    new DynamicObstacleTracker({ minHitsToConfirm: 3, ttlMs: 4500 })
  );

  const [cameraActive, setCameraActive] = useState(false);
  const [sensorLive, setSensorLive] = useState(false);
  const [pdrDistM, setPdrDistM] = useState(0);
  const [pdrSteps, setPdrSteps] = useState(0);
  const [sceneAnalysis, setSceneAnalysis] = useState<SceneAnalysisResult | null>(null);
  const [deviceHeadingDeg, setDeviceHeadingDeg] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [showStaffCard, setShowStaffCard] = useState(false);
  const [liveGps, setLiveGps] = useState<LiveGpsState | null>(null);
  const [gpsStatus, setGpsStatus] = useState<"locating" | "locked" | "unavailable">("locating");
  const [showTelemetry, setShowTelemetry] = useState(false);

  const floorMap = useMemo(() => new Map(floors.map((f) => [f.id, f])), [floors]);
  const guidance = buildCameraGuidanceStep(route, stepIndex, deviceHeadingDeg);
  const currentStep = route.steps[stepIndex] ?? null;
  const fromNode = currentStep?.fromNode ?? route.nodes[stepIndex] ?? route.nodes[0];
  const toNode = currentStep?.toNode ?? route.nodes[stepIndex + 1];

  const activeFloorMeta =
    (fromNode?.floor_id ? floorMap.get(fromNode.floor_id) : undefined) ??
    (currentStep?.floorId ? floorMap.get(currentStep.floorId) : undefined) ??
    null;

  const isArrived =
    stepIndex >= route.steps.length - 1 &&
    Boolean(guidance && guidance.distanceM - pdrDistM <= 1.2);

  const fusedDist = guidance
    ? fuseNavigationDistance({
        blueprintRemainingM: guidance.distanceM,
        pdrWalkedSinceStepM: pdrDistM,
        doorSpanRatio: sceneAnalysis?.estimatedDoorSpanRatio ?? null,
      })
    : null;

  const remainingM = Math.max(0, fusedDist?.remainingM ?? guidance?.distanceM ?? 0);
  const segLenM = Math.max(0.1, guidance?.distanceM ?? 1);
  const segmentPct = Math.min(100, Math.round((Math.min(segLenM, pdrDistM) / segLenM) * 100));

  // Smooth interpolated local coordinates along the active segment (x, y, z)
  const interpolatedPos = useMemo(() => {
    const t = Math.max(0, Math.min(1, pdrDistM / segLenM));
    const ax = fromNode?.x ?? 0;
    const ay = fromNode?.y ?? 0;
    const bx = toNode?.x ?? ax;
    const by = toNode?.y ?? ay;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    const zM = activeFloorMeta?.elevation_m ?? 0;
    return { x, y, zM };
  }, [fromNode, toNode, pdrDistM, segLenM, activeFloorMeta]);

  const useGpsLocal =
    liveGps !== null &&
    liveGps.localX !== null &&
    liveGps.localY !== null &&
    liveGps.distanceFromOriginM !== null &&
    liveGps.distanceFromOriginM <= 250 &&
    liveGps.accuracyM <= 18;

  const displayLocalX = useGpsLocal && liveGps?.localX !== null ? liveGps.localX : interpolatedPos.x;
  const displayLocalY = useGpsLocal && liveGps?.localY !== null ? liveGps.localY : interpolatedPos.y;
  const sessionFloorId = positioningSession?.getEstimate().floorId ?? null;
  const authoritativeFloorMeta = positioningSession
    ? (sessionFloorId ? floorMap.get(sessionFloorId) : undefined)
    : activeFloorMeta;
  const displayFloorLabel = authoritativeFloorMeta?.floor_label ?? "Locating…";
  const displayFloorRelM = activeFloorMeta?.elevation_m ?? 0;
  const altitudeFloorMatch =
    liveGps?.altitudeM !== null &&
    liveGps?.altitudeM !== undefined &&
    groundAltitudeM !== null &&
    groundAltitudeM !== undefined
      ? matchFloorByAltitude(liveGps.altitudeM, groundAltitudeM, floors)
      : null;

  // Haptic alert on turn / floor change / arrival.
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

  // Auto-start rear camera, compass, PDR accelerometer, and high-accuracy GPS watch.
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
        // Fallback to glossy soft-3D studio backdrop when camera unavailable.
      }
    };

    const handleOrient = (ev: DeviceOrientationEvent, isAbsolute: boolean) => {
      const rawWebkit = (ev as DeviceOrientationEvent & { webkitCompassHeading?: number })
        .webkitCompassHeading;
      const trueHeading =
        typeof rawWebkit === "number"
          ? rawWebkit
          : typeof ev.alpha === "number"
            ? (360 - ev.alpha) % 360
            : null;
      if (trueHeading === null) return;
      // Prefer true-North absolute orientation on Android Chrome; only fall back if no absolute stream.
      if (!isAbsolute && hasAbsoluteRef.current) return;
      if (isAbsolute) hasAbsoluteRef.current = true;
      const facilityHeading = Math.round(trueHeadingToFacility(trueHeading, trueNorthOffsetDeg));
      setDeviceHeadingDeg(facilityHeading);
      setSensorLive(true);
      if (positioningSession) {
        positioningSession.updateHeading(
          facilityHeading,
          isAbsolute && northOffsetVerified ? 12 : 28,
          isAbsolute && northOffsetVerified ? "facility" : "relative",
          ev.timeStamp || Date.now()
        );
      }
    };
    const onOrientAbs = (ev: Event) => handleOrient(ev as DeviceOrientationEvent, true);
    const onOrientRel = (ev: DeviceOrientationEvent) => handleOrient(ev, false);

    const onMotion = (ev: DeviceMotionEvent) => {
      const acc = ev.accelerationIncludingGravity ?? ev.acceleration;
      if (!acc) return;
      const ts = ev.timeStamp || Date.now();
      if (positioningSession) {
        const stepped = positioningSession.processAccelSample(acc.x ?? 0, acc.y ?? 0, acc.z ?? 0, ts);
        if (stepped) {
          const st = positioningSession.getPdrSummary();
          setPdrDistM(st.totalDistanceM);
          setPdrSteps(st.steps);
        }
      } else {
        const stepEv = pdrRef.current.processSample(acc.x ?? 0, acc.y ?? 0, acc.z ?? 0, ts);
        if (stepEv) {
          const st = pdrRef.current.getSummary();
          setPdrDistM(st.totalDistanceM);
          setPdrSteps(st.steps);
        }
      }
    };

    let watchId: number | null = null;
    if (typeof navigator !== "undefined" && navigator.geolocation) {
      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (cancelled) return;
          const { latitude, longitude, accuracy, altitude, altitudeAccuracy, heading } = pos.coords;
          const local = geoRef
            ? gpsToFacilityMeters(latitude, longitude, geoRef, trueNorthOffsetDeg)
            : null;
          setLiveGps({
            lat: latitude,
            lng: longitude,
            accuracyM: accuracy,
            altitudeM: typeof altitude === "number" && Number.isFinite(altitude) ? altitude : null,
            altitudeAccuracyM:
              typeof altitudeAccuracy === "number" && Number.isFinite(altitudeAccuracy)
                ? altitudeAccuracy
                : null,
            headingDeg: typeof heading === "number" && Number.isFinite(heading) ? heading : null,
            localX: local?.x ?? null,
            localY: local?.y ?? null,
            distanceFromOriginM: local?.distanceFromOriginM ?? null,
            source: "gps",
            timestampMs: pos.timestamp,
          });
          setGpsStatus("locked");
        },
        () => {
          if (!cancelled) setGpsStatus("unavailable");
        },
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
      );
    } else {
      setGpsStatus("unavailable");
    }

    void bootCamera();
    window.addEventListener("deviceorientationabsolute", onOrientAbs);
    window.addEventListener("deviceorientation", onOrientRel);
    window.addEventListener("devicemotion", onMotion);

    return () => {
      cancelled = true;
      window.removeEventListener("deviceorientationabsolute", onOrientAbs);
      window.removeEventListener("deviceorientation", onOrientRel);
      window.removeEventListener("devicemotion", onMotion);
      if (watchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
      }
      const stream = videoRef.current?.srcObject as MediaStream | null;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [geoRef, trueNorthOffsetDeg]);

  // Real-time auto-advance: only advance flat same-floor segments when PDR distance
  // reaches the end OR high-accuracy GPS confirms arrival within 3.5 m of the next node.
  useEffect(() => {
    if (!guidance || guidance.isFloorChange) return;
    if (stepIndex >= guidance.totalSteps - 1) return;

    const pdrArrived = pdrDistM >= Math.max(1.8, guidance.distanceM - 0.6);
    let gpsArrived = false;
    if (useGpsLocal && toNode && liveGps?.localX !== null && liveGps?.localY !== null) {
      const distToNext = Math.hypot(liveGps.localX - toNode.x, liveGps.localY - toNode.y);
      gpsArrived = distToNext <= Math.min(4.0, Math.max(2.2, liveGps.accuracyM * 0.4));
    }

    if (pdrArrived || gpsArrived) {
      pdrRef.current.reset();
      setPdrDistM(0);
      setStepIndex((i) => i + 1);
    }
  }, [pdrDistM, useGpsLocal, liveGps, toNode, guidance, stepIndex]);

  // Silent on-device obstacle caution scan (~2.5 Hz).
  useEffect(() => {
    if (!cameraActive) return;
    if (!scratchCanvasRef.current) scratchCanvasRef.current = document.createElement("canvas");
    const timer = window.setInterval(() => {
      if (!videoRef.current || !scratchCanvasRef.current) return;
      const res = analyzeVideoElementFrame(videoRef.current, scratchCanvasRef.current);
      if (res) {
        setSceneAnalysis(res);
        // Feed live optical caution signals through temporal confirmation (never blocks from 1 frame)
        if (res.status === "OBSTACLE_CAUTION") {
          const vio = vioRef.current.getLatestPose();
          const obs = {
            id: `cam_clutter_${Date.now()}`,
            kind: "uncertain" as const,
            floorId: activeFloorMeta?.id ?? "unknown",
            x: interpolatedPos.x,
            y: interpolatedPos.y,
            confidence: res.confidence,
            poseValid: vio.valid,
            depthConfidence: 0.3,
            timestampMs: Date.now(),
          };
          if (positioningSession) positioningSession.ingestObstacle(obs);
          else obstacleTrackerRef.current.ingest(obs);
        }
      }
    }, 400);
    return () => window.clearInterval(timer);
  }, [cameraActive]);

  if (!guidance) return null;

  const progressPct = Math.round(((guidance.stepIndex + 1) / Math.max(1, guidance.totalSteps)) * 100);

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

  const glassCardStyle = {
    background: cameraActive ? "rgba(255, 255, 255, 0.78)" : "rgba(255, 255, 255, 0.72)",
    backdropFilter: "blur(18px) saturate(1.25)",
    WebkitBackdropFilter: "blur(18px) saturate(1.25)",
    border: "1px solid rgba(255, 255, 255, 0.85)",
    boxShadow: "var(--glass-shadow)",
    color: "var(--text)",
  } as const;

  // Language-free "Show to Staff" full-screen glossy clay card.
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
          background:
            "radial-gradient(circle at 18% 15%, rgba(168,230,207,0.55), transparent 46%), radial-gradient(circle at 82% 85%, rgba(255,211,165,0.5), transparent 46%), #edf2f7",
          color: "var(--text)",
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
              ...glassCardStyle,
              minHeight: 44,
              borderRadius: 9999,
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              padding: "0 18px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            <X size={18} /> Back
          </button>
        </div>

        <div
          style={{
            ...glassCardStyle,
            borderRadius: 32,
            padding: "40px 28px",
            maxWidth: 440,
            width: "100%",
            margin: "0 auto",
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 18,
          }}
        >
          <div
            style={{
              width: 92,
              height: 92,
              borderRadius: 28,
              background: "linear-gradient(145deg, #5eead4 0%, #28b5a8 58%, #188b81 100%)",
              boxShadow: "var(--clay-mint-shadow)",
              color: "#FFFFFF",
              display: "grid",
              placeItems: "center",
            }}
          >
            <MapPin size={46} strokeWidth={2.3} />
          </div>
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--text-subtle)" }}>
            Please point me to
          </div>
          <div
            style={{
              fontFamily: "var(--font-display)",
              fontSize: 34,
              fontWeight: 800,
              lineHeight: 1.12,
              letterSpacing: "-0.025em",
            }}
          >
            {destinationLabel}
          </div>
          {destinationFloorLabel && (
            <div
              style={{
                padding: "8px 20px",
                borderRadius: 9999,
                background: "rgba(40,181,168,0.14)",
                color: "var(--success)",
                fontSize: 18,
                fontWeight: 700,
              }}
            >
              Floor {destinationFloorLabel}
            </div>
          )}
        </div>

        <div style={{ textAlign: "center", fontSize: 13, color: "var(--text-subtle)", fontWeight: 600 }}>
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
        background:
          "radial-gradient(circle at 15% 18%, rgba(168, 230, 207, 0.58) 0%, transparent 45%), radial-gradient(circle at 86% 24%, rgba(255, 211, 165, 0.55) 0%, transparent 44%), radial-gradient(circle at 52% 92%, rgba(136, 229, 220, 0.42) 0%, transparent 48%), #edf2f7",
        color: "var(--text)",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        fontFamily: "var(--font-sans)",
      }}
    >
      {/* Rear camera background when available */}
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
          transition: "opacity 240ms var(--ease-soft)",
        }}
      />

      {/* Soft frosted atmospheric wash for contrast over bright/dark camera scenes */}
      {cameraActive && (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            background:
              "linear-gradient(180deg, rgba(237,242,247,0.42) 0%, rgba(237,242,247,0.08) 42%, rgba(237,242,247,0.16) 68%, rgba(237,242,247,0.58) 100%)",
            pointerEvents: "none",
          }}
        />
      )}

      {/* Glossy Glass Top Header */}
      <header
        style={{
          position: "relative",
          zIndex: 2,
          padding: "14px 16px 8px",
          display: "flex",
          justifyContent: "center",
        }}
      >
        <div
          style={{
            ...glassCardStyle,
            width: "100%",
            maxWidth: 680,
            borderRadius: 24,
            padding: "12px 14px 12px 18px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, fontWeight: 700, color: "var(--text-subtle)" }}>
              <span
                style={{
                  width: 9,
                  height: 9,
                  borderRadius: 9999,
                  background: sensorLive || gpsStatus === "locked" ? "var(--primary)" : "var(--amber-base)",
                  boxShadow: sensorLive || gpsStatus === "locked" ? "0 0 0 3px rgba(40,181,168,0.2)" : "0 0 0 3px rgba(243,152,26,0.2)",
                  flexShrink: 0,
                }}
              />
              <span>
                Floor {displayFloorLabel}
              </span>
            </div>
            <div
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 17,
                fontWeight: 800,
                letterSpacing: "-0.02em",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {destinationLabel}
            </div>
            <div style={{ height: 5, borderRadius: 9999, background: "rgba(90,104,130,0.14)", marginTop: 4, overflow: "hidden", boxShadow: "var(--well-inset)" }}>
              <div
                style={{
                  height: "100%",
                  width: `${progressPct}%`,
                  borderRadius: 9999,
                  background: "linear-gradient(90deg, #5eead4, #28b5a8)",
                  transition: "width 240ms var(--ease-soft)",
                }}
              />
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            style={{
              width: 44,
              height: 44,
              borderRadius: 16,
              border: "1px solid rgba(255,255,255,0.85)",
              background: "rgba(255,255,255,0.86)",
              boxShadow: "0 8px 18px -6px rgba(30,39,56,0.18), inset 0 1px 2px rgba(255,255,255,0.95)",
              color: "var(--text)",
              display: "grid",
              placeItems: "center",
              cursor: "pointer",
              flexShrink: 0,
            }}
          >
            <X size={20} strokeWidth={2.4} />
          </button>
        </div>
      </header>

      {/* Center Glossy Clay Direction Puck */}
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
          padding: "8px 18px",
          textAlign: "center",
          gap: 14,
          overflowY: "auto",
        }}
      >
        <div
          style={{
            ...glassCardStyle,
            borderRadius: 34,
            padding: "26px 30px",
            width: "100%",
            maxWidth: 380,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 14,
          }}
        >
          {/* 3D Claymorphic Arrow Puck */}
          <div
            style={{
              width: 136,
              height: 136,
              borderRadius: 38,
              background: isArrived
                ? "linear-gradient(145deg, #5eead4 0%, #1f9b8f 60%, #126b62 100%)"
                : guidance.isFloorChange
                  ? "linear-gradient(145deg, #ffd38c 0%, #f3981a 60%, #c7710a 100%)"
                  : "linear-gradient(145deg, #6ef0e2 0%, #28b5a8 58%, #188b81 100%)",
              boxShadow: guidance.isFloorChange ? "var(--clay-amber-shadow)" : "var(--clay-mint-shadow)",
              border: "2px solid rgba(255,255,255,0.68)",
              display: "grid",
              placeItems: "center",
              position: "relative",
            }}
          >
            {/* Glossy top specular sheen */}
            <div
              aria-hidden="true"
              style={{
                position: "absolute",
                top: 8,
                left: 16,
                right: 16,
                height: 36,
                borderRadius: "50%",
                background: "linear-gradient(180deg, rgba(255,255,255,0.48), rgba(255,255,255,0))",
                pointerEvents: "none",
              }}
            />
            {isArrived ? (
              <Check size={72} strokeWidth={3} color="#FFFFFF" />
            ) : guidance.isFloorChange ? (
              guidance.floorChangeDirection === "down" ? (
                <TrendingDown size={70} strokeWidth={2.7} color="#FFFFFF" />
              ) : (
                <TrendingUp size={70} strokeWidth={2.7} color="#FFFFFF" />
              )
            ) : (
              <div
                style={{
                  transform: `rotate(${guidance.relativeArrowDeg}deg)`,
                  transition: "transform 200ms var(--ease-soft)",
                  display: "grid",
                  placeItems: "center",
                }}
              >
                <ArrowUp size={74} strokeWidth={3} color="#FFFFFF" />
              </div>
            )}
          </div>

          <div>
            <div
              style={{
                fontFamily: "var(--font-display)",
                fontSize: 30,
                fontWeight: 800,
                letterSpacing: "-0.025em",
                lineHeight: 1.1,
                color: "var(--text)",
              }}
            >
              {isArrived ? "Arrived" : guidance.turnLabel}
            </div>
            {!isArrived && (
              <div
                style={{
                  fontSize: 21,
                  fontWeight: 800,
                  color: "var(--success)",
                  marginTop: 4,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {remainingM.toFixed(1)} m
                {showTelemetry && !guidance.isFloorChange && (() => {
                  const trueTarget = ((guidance.targetBearingDeg + trueNorthOffsetDeg) % 360 + 360) % 360;
                  return (
                    <span style={{ fontSize: 13.5, fontWeight: 700, color: "var(--text-subtle)", marginLeft: 8 }}>
                      · Head {bearingToCardinal(trueTarget)} ({Math.round(trueTarget)}°)
                    </span>
                  );
                })()}
              </div>
            )}
          </div>

          <p
            style={{
              margin: 0,
              maxWidth: 300,
              fontSize: 14.5,
              lineHeight: 1.45,
              color: "var(--text-muted)",
              fontWeight: 500,
            }}
          >
            {isArrived ? `You have reached ${destinationLabel}.` : guidance.instruction}
          </p>

          {/* Corridor segment live progress well */}
          {!isArrived && !guidance.isFloorChange && (
            <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 4 }}>
              <div
                style={{
                  height: 8,
                  borderRadius: 9999,
                  background: "rgba(90,104,130,0.12)",
                  boxShadow: "var(--well-inset)",
                  overflow: "hidden",
                }}
              >
                <div
                  style={{
                    height: "100%",
                    width: `${segmentPct}%`,
                    borderRadius: 9999,
                    background: "linear-gradient(90deg, #5eead4, #28b5a8)",
                    transition: "width 220ms var(--ease-soft)",
                  }}
                />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--text-subtle)", fontWeight: 600 }}>
                <span>{pdrSteps > 0 ? `${pdrSteps} steps tracked` : "Follow corridor ahead"}</span>
                <span className="mono">{segmentPct}%</span>
              </div>
            </div>
          )}

          {sceneAnalysis?.status === "OBSTACLE_CAUTION" && (
            <div
              role="alert"
              style={{
                padding: "8px 14px",
                borderRadius: 14,
                background: "linear-gradient(145deg, #fb7185, #e11d48)",
                color: "#FFFFFF",
                fontSize: 12.5,
                fontWeight: 700,
                boxShadow: "0 10px 20px -6px rgba(225,29,72,0.4)",
              }}
            >
              Watch ahead — obstacle nearby
            </div>
          )}
        </div>

        {/* Real-Time Coordinates & Altitude Card */}
        {showTelemetry && (
          <div
            style={{
              ...glassCardStyle,
              borderRadius: 22,
              padding: "12px 14px",
              width: "100%",
              maxWidth: 420,
              textAlign: "left",
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 8,
              fontSize: 11.5,
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 700, color: "var(--text-subtle)" }}>
                <LocateFixed size={12} color="var(--primary)" /> Your GPS
              </span>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11 }}>
                {liveGps
                  ? `${liveGps.lat.toFixed(6)}, ${liveGps.lng.toFixed(6)}`
                  : gpsStatus === "locating"
                    ? "Locating…"
                    : "Unavailable"}
              </span>
              <span style={{ color: "var(--text-subtle)", fontSize: 10.5 }}>
                {liveGps ? `±${liveGps.accuracyM.toFixed(0)} m accuracy` : "Allow location for live lock"}
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 700, color: "var(--text-subtle)" }}>
                <Mountain size={12} color="var(--amber-base)" /> Altitude
              </span>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11 }}>
                {liveGps?.altitudeM !== null && liveGps?.altitudeM !== undefined
                  ? `${liveGps.altitudeM.toFixed(1)} m ASL`
                  : "No alt sensor"}
              </span>
              <span style={{ color: "var(--text-subtle)", fontSize: 10.5 }}>
                {altitudeFloorMatch
                  ? `Est. Floor ${altitudeFloorMatch.floor.floor_label} (${altitudeFloorMatch.heightAboveGroundM >= 0 ? "+" : ""}${altitudeFloorMatch.heightAboveGroundM.toFixed(1)} m) · Bldg ${groundAltitudeM?.toFixed(1)} m`
                  : groundAltitudeM !== null
                    ? `Bldg ${groundAltitudeM.toFixed(1)} m ASL · Floor ${displayFloorLabel} (+${displayFloorRelM.toFixed(1)} m)`
                    : `Floor ${displayFloorLabel} · +${displayFloorRelM.toFixed(1)} m rel (ground alt unset)`}
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 700, color: "var(--text-subtle)" }}>
                <MapPin size={12} color="var(--primary)" /> {buildingName ? buildingName.slice(0, 18) : "Building"}
              </span>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11 }}>
                {geoRef ? `${geoRef.origin_lat.toFixed(6)}, ${geoRef.origin_lng.toFixed(6)}` : "Unpaired"}
              </span>
              <span style={{ color: "var(--text-subtle)", fontSize: 10.5 }}>
                Local: ({displayLocalX.toFixed(1)} m, {displayLocalY.toFixed(1)} m)
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontWeight: 700, color: "var(--text-subtle)" }}>
                <Compass size={12} color="var(--primary)" /> Heading
              </span>
              <span className="mono" style={{ fontWeight: 600, fontSize: 11 }}>
                {deviceHeadingDeg}° · Target {guidance.targetBearingDeg}°
              </span>
              <span style={{ color: "var(--text-subtle)", fontSize: 10.5 }}>
                {sensorLive
                  ? northOffsetVerified
                    ? `Compass live · North +${trueNorthOffsetDeg}°`
                    : "Compass live (relative)"
                  : "Preview heading · turn phone for live compass"}
              </span>
            </div>
          </div>
        )}
      </main>

      {/* Glossy Bottom Action Dock */}
      <footer
        style={{
          position: "relative",
          zIndex: 2,
          padding: "8px 16px 20px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          maxWidth: 460,
          width: "100%",
          margin: "0 auto",
        }}
      >
        <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8 }}>
          <button
            type="button"
            onClick={() => setShowStaffCard(true)}
            style={{
              ...glassCardStyle,
              minHeight: 44,
              borderRadius: 16,
              fontSize: 13.5,
              fontWeight: 700,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              cursor: "pointer",
            }}
          >
            <Hand size={16} color="var(--primary)" /> Show Destination to Staff
          </button>

          <button
            type="button"
            onClick={() => setShowTelemetry((v) => !v)}
            style={{
              ...glassCardStyle,
              minHeight: 44,
              borderRadius: 16,
              padding: "0 14px",
              fontSize: 12,
              fontWeight: 700,
              color: showTelemetry ? "var(--success)" : "var(--text-subtle)",
              cursor: "pointer",
            }}
          >
            {showTelemetry ? "Hide GPS" : "GPS"}
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 10 }}>
          <button
            type="button"
            disabled={stepIndex <= 0}
            onClick={handlePrev}
            aria-label="Previous step"
            style={{
              ...glassCardStyle,
              minHeight: 50,
              minWidth: 50,
              borderRadius: 18,
              opacity: stepIndex <= 0 ? 0.42 : 1,
              display: "grid",
              placeItems: "center",
              cursor: stepIndex <= 0 ? "default" : "pointer",
            }}
          >
            <ChevronLeft size={22} />
          </button>

          <button
            type="button"
            onClick={
              isArrived
                ? () => {
                    const lastNode = route.nodes[route.nodes.length - 1];
                    if (onArrivedContinue && lastNode) {
                      onArrivedContinue(lastNode.id);
                    } else {
                      onClose();
                    }
                  }
                : handleNext
            }
            style={{
              minHeight: 50,
              borderRadius: 18,
              border: "1px solid rgba(255,255,255,0.6)",
              background: "linear-gradient(145deg, #5eead4 0%, #28b5a8 60%, #188b81 100%)",
              boxShadow: "var(--clay-mint-shadow)",
              color: "#FFFFFF",
              fontSize: 15.5,
              fontWeight: 800,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              cursor: "pointer",
            }}
          >
            {isArrived
              ? onArrivedContinue
                ? "Navigate from Here"
                : "Done"
              : guidance.isFloorChange
                ? `Reached Floor (${guidance.floorChangeDirection === "down" ? "Down" : "Up"})`
                : `Step ${stepIndex + 1} / ${guidance.totalSteps} · Next`}
            {!isArrived && <ChevronRight size={20} />}
          </button>
        </div>
      </footer>
    </div>
  );
}
