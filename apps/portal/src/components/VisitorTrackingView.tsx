import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Compass,
  Footprints,
  MapPin,
  Navigation,
  QrCode,
  ShieldCheck,
} from "lucide-react";
import type {
  FacilityModel,
  NavigationGraph,
  QrAnchor,
  QrAnchorCollection,
} from "../../../../contracts/ts/index.ts";
import { computeRoute } from "../lib/router.ts";

const HospitalViewer25D = lazy(() =>
  import("./HospitalViewer25D.tsx").then((m) => ({ default: m.HospitalViewer25D }))
);

interface Props {
  facility: FacilityModel;
  navGraph: NavigationGraph;
  qrAnchors: QrAnchorCollection;
  initialAnchorCode?: string | null;
  onExit?: () => void;
}

export function VisitorTrackingView({
  facility,
  navGraph,
  qrAnchors,
  initialAnchorCode,
  onExit,
}: Props) {
  const anchor: QrAnchor | undefined = useMemo(() => {
    if (initialAnchorCode) {
      const exact = qrAnchors.anchors.find(
        (a) =>
          a.short_code.toLowerCase() === initialAnchorCode.toLowerCase() ||
          a.id.toLowerCase() === initialAnchorCode.toLowerCase()
      );
      if (exact) return exact;
    }
    return qrAnchors.anchors[0];
  }, [qrAnchors.anchors, initialAnchorCode]);

  const startNodeId = anchor?.nav_node_id ?? navGraph.nodes[0]?.id ?? "";
  const defaultGoal = useMemo(() => {
    return (
      navGraph.nodes.find((n) => n.id !== startNodeId && n.kind === "room_centroid")?.id ??
      navGraph.nodes.find((n) => n.id !== startNodeId)?.id ??
      ""
    );
  }, [navGraph.nodes, startNodeId]);

  const [goalNodeId, setGoalNodeId] = useState<string>(defaultGoal);
  const [stepFreeOnly, setStepFreeOnly] = useState<boolean>(true);
  const [activeFloorId, setActiveFloorId] = useState<string>(
    anchor?.floor_id ?? facility.buildings[0]?.floors[0]?.id ?? "all"
  );
  const [headingDeg, setHeadingDeg] = useState<number>(anchor?.facing_heading_deg ?? 0);
  const [sensorStatus, setSensorStatus] = useState<string>("Interactive Preview (click Enable Sensors on mobile)");
  const [sensorsActive, setSensorsActive] = useState<boolean>(false);
  const [stepCount, setStepCount] = useState<number>(0);

  useEffect(() => {
    if (!goalNodeId && defaultGoal) setGoalNodeId(defaultGoal);
  }, [goalNodeId, defaultGoal]);

  // Real browser compass/orientation tracking when the visitor grants permission on mobile.
  useEffect(() => {
    if (!sensorsActive) return;
    const onOrient = (ev: DeviceOrientationEvent) => {
      const alpha = typeof ev.alpha === "number" ? ev.alpha : null;
      if (alpha === null) return;
      const facilityNorth = facility.buildings[0]?.true_north_offset_deg ?? 0;
      const normalized = (((360 - alpha) - facilityNorth) % 360 + 360) % 360;
      setHeadingDeg(Math.round(normalized));
      setSensorStatus("Live Device Heading Active");
    };
    window.addEventListener("deviceorientation", onOrient);
    return () => window.removeEventListener("deviceorientation", onOrient);
  }, [sensorsActive, facility.buildings]);

  const enableSensors = async () => {
    try {
      const doe = window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<"granted" | "denied">;
      };
      if (typeof doe?.requestPermission === "function") {
        const res = await doe.requestPermission();
        if (res !== "granted") {
          setSensorStatus("Motion permission denied — using manual heading.");
          return;
        }
      }
      setSensorsActive(true);
      setSensorStatus("Listening for compass / gyroscope…");
    } catch {
      setSensorStatus("Orientation sensors unavailable on this device.");
    }
  };

  const route = useMemo(() => {
    if (!startNodeId || !goalNodeId || startNodeId === goalNodeId) return null;
    return computeRoute(navGraph, startNodeId, goalNodeId, { stepFreeOnly });
  }, [navGraph, startNodeId, goalNodeId, stepFreeOnly]);

  const floorLabel =
    facility.buildings
      .flatMap((b) => b.floors)
      .find((f) => f.id === anchor?.floor_id)?.floor_label ?? anchor?.floor_id ?? "G";

  const remainingDist = route?.found
    ? Math.max(0, route.totalDistanceM - stepCount * 0.72)
    : 0;

  return (
    <div style={{ minHeight: "100vh", padding: 18, background: "linear-gradient(155deg, #f3f7fb 0%, #e7f1f4 100%)" }}>
      <div style={{ maxWidth: 1180, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Header */}
        <div
          className="card"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            padding: "14px 18px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {onExit && (
              <button className="btn btn-sm" onClick={onExit}>
                <ArrowLeft size={14} /> Studio
              </button>
            )}
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 800, fontSize: 17 }}>
                <Navigation size={18} color="#0f766e" />
                {facility.name}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-subtle)", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span>Visitor Wayfinding · Bundle {facility.version_id}</span>
                {anchor && (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "#0f766e", fontWeight: 600 }}>
                    <QrCode size={13} /> Relocalized at {anchor.short_code} (Floor {floorLabel})
                  </span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button
              className={`btn btn-sm ${sensorsActive ? "btn-primary" : ""}`}
              onClick={enableSensors}
            >
              <Compass size={14} /> {sensorsActive ? "Sensors Live" : "Enable AR Compass"}
            </button>
            <button
              className="btn btn-sm"
              onClick={() => setStepCount((s) => s + 1)}
              title="Simulate one PDR step forward"
            >
              <Footprints size={14} /> +1 Step ({stepCount})
            </button>
            {stepCount > 0 && (
              <button className="btn btn-sm" onClick={() => setStepCount(0)}>
                Reset
              </button>
            )}
          </div>
        </div>

        {/* Main visitor layout */}
        <div className="workspace-split" style={{ minHeight: 540 }}>
          {/* 2.5D Live View */}
          <div className="canvas-frame" style={{ minHeight: 520 }}>
            <div className="canvas-toolbar">
              <div className="toolbar-group">
                <button
                  className={`btn btn-sm ${activeFloorId === "all" ? "btn-primary" : ""}`}
                  onClick={() => setActiveFloorId("all")}
                >
                  All Floors
                </button>
                {facility.buildings
                  .flatMap((b) => b.floors)
                  .map((f) => (
                    <button
                      key={f.id}
                      className={`btn btn-sm ${activeFloorId === f.id ? "btn-primary" : ""}`}
                      onClick={() => setActiveFloorId(f.id)}
                    >
                      Floor {f.floor_label}
                    </button>
                  ))}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-subtle)", display: "flex", alignItems: "center", gap: 8 }}>
                <span>Heading: <strong>{headingDeg}°</strong></span>
                <span>·</span>
                <span>{sensorStatus}</span>
              </div>
            </div>

            <Suspense
              fallback={
                <div style={{ flex: 1, display: "grid", placeItems: "center", color: "var(--text-subtle)" }}>
                  Loading 2.5D visitor map…
                </div>
              }
            >
              <HospitalViewer25D
                facility={facility}
                navGraph={navGraph}
                activeFloorId={activeFloorId}
                viewMode="isometric"
                presentationMode={activeFloorId === "all" ? "cutaway_multi" : "single_floor"}
                route={route}
                selectedSpaceId={null}
              />
            </Suspense>
          </div>

          {/* Visitor Info & Turn-by-Turn Panel */}
          <aside className="inspector" style={{ gap: 12 }}>
            {anchor && (
              <div className="notice notice-success" style={{ fontSize: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, marginBottom: 4 }}>
                  <ShieldCheck size={14} /> QR Anchor Verified
                </div>
                <div>Code: <strong className="mono">{anchor.short_code}</strong></div>
                <div>Position: <span className="mono">({anchor.position.x.toFixed(1)} m, {anchor.position.y.toFixed(1)} m, z={anchor.position.z_m.toFixed(1)} m)</span></div>
                <div>Facing: <span className="mono">{anchor.facing_heading_deg}° from Facility North</span></div>
                <div>Mount height: <span className="mono">{anchor.mount_height_m} m</span></div>
              </div>
            )}

            <div className="field" style={{ marginBottom: 0 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 5 }}>
                <MapPin size={13} /> Where would you like to go?
              </label>
              <select
                className="select"
                value={goalNodeId}
                onChange={(e) => {
                  setGoalNodeId(e.target.value);
                  setStepCount(0);
                }}
              >
                {navGraph.nodes
                  .filter((n) => n.id !== startNodeId)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label ?? n.id}
                    </option>
                  ))}
              </select>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={stepFreeOnly}
                onChange={(e) => setStepFreeOnly(e.target.checked)}
              />
              Wheelchair / step-free route only
            </label>

            {route?.found ? (
              <>
                <div className="notice notice-info" style={{ fontSize: 12.5 }}>
                  <strong>{remainingDist.toFixed(1)} m remaining</strong>
                  {" · "}~{Math.max(1, Math.round(remainingDist / 1.1))} s
                  {" · "}{route.floorChanges} floor change(s)
                  {" · "}{route.stepFree ? "Step-free" : "Uses stairs"}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 6, overflowY: "auto", maxHeight: 280 }}>
                  {route.steps.map((st, idx) => (
                    <div key={st.edgeId} className="step-item">
                      <span className="step-num">{idx + 1}</span>
                      <div>
                        <div style={{ fontSize: 12.5 }}>{st.instruction}</div>
                        <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>
                          {st.mode} · {st.distanceM.toFixed(1)} m
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <div className="notice notice-danger" style={{ fontSize: 12.5 }}>
                No accessible route found to the selected destination.
              </div>
            )}

            <div style={{ fontSize: 11, color: "var(--text-subtle)", marginTop: "auto", paddingTop: 8, borderTop: "1px solid rgba(15,23,42,0.08)" }}>
              Manual heading adjust (desktop preview):
              <input
                type="range"
                min={0}
                max={359}
                value={headingDeg}
                onChange={(e) => {
                  setSensorsActive(false);
                  setHeadingDeg(Number(e.target.value));
                }}
                style={{ width: "100%", accentColor: "#0f766e", marginTop: 4 }}
              />
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
