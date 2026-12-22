import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Compass,
  ExternalLink,
  Footprints,
  LocateFixed,
  MapPin,
  Maximize2,
  Minimize2,
  Navigation,
  QrCode,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  trueHeadingToFacility,
  type FacilityModel,
  type NavigationGraph,
  type QrAnchor,
  type QrAnchorCollection,
} from "../../../../contracts/ts/index.ts";
import {
  facilityMetersToGps,
  gpsToFacilityMeters,
} from "../lib/pipelines/coordinateTransform.ts";
import { computeRoute } from "../lib/router.ts";
import { resolvePortalQrAnchor } from "../lib/pipelines/positioningBridge.ts";
import { CameraNavOverlay } from "./CameraNavOverlay.tsx";

const HospitalViewer25D = lazy(() =>
  import("./HospitalViewer25D.tsx").then((m) => ({ default: m.HospitalViewer25D }))
);

interface Props {
  facility: FacilityModel;
  navGraph: NavigationGraph;
  qrAnchors: QrAnchorCollection;
  initialAnchorCode?: string | null;
  isStudioPreview?: boolean;
  onExit?: () => void;
}

export function VisitorTrackingView({
  facility,
  navGraph,
  qrAnchors,
  initialAnchorCode,
  isStudioPreview = false,
  onExit,
}: Props) {
  const viewerRef = useRef<HTMLDivElement>(null);
  // Fail-closed QR resolution when an anchor code is explicitly scanned;
  // visitors can also switch starting QR anchors interactively without authentication.
  const [selectedAnchorCode, setSelectedAnchorCode] = useState<string | null>(
    () => initialAnchorCode?.trim() || qrAnchors.anchors[0]?.short_code || null
  );
  const qrResolution = useMemo(() => {
    return resolvePortalQrAnchor({
      facilityId: facility.facility_id,
      bundleVersionId: facility.version_id,
      qrAnchors,
      scannedCode: selectedAnchorCode,
      allowUnverifiedInStudio: isStudioPreview,
    });
  }, [facility.facility_id, facility.version_id, qrAnchors, selectedAnchorCode, isStudioPreview]);
  const anchor: QrAnchor | undefined = qrResolution.anchor ?? undefined;

  const allFloors = useMemo(
    () => facility.buildings.flatMap((b) => b.floors),
    [facility.buildings]
  );

  const startNodeId = anchor?.nav_node_id ?? navGraph.nodes[0]?.id ?? "";
  const defaultGoal = useMemo(() => {
    return (
      navGraph.nodes.find((n) => n.id !== startNodeId && n.kind === "room_centroid")?.id ??
      navGraph.nodes.find((n) => n.id !== startNodeId)?.id ??
      ""
    );
  }, [navGraph.nodes, startNodeId]);

  const [goalNodeId, setGoalNodeId] = useState<string>(defaultGoal);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [stepFreeOnly, setStepFreeOnly] = useState<boolean>(
    facility.vertical_connectors.some((vc) => vc.wheelchair_accessible)
  );
  const hasAnyVerifiedEdge = useMemo(
    () => navGraph.edges.some((e) => e.verified),
    [navGraph.edges]
  );
  const [allowUnverifiedPreview, setAllowUnverifiedPreview] = useState<boolean>(
    () => isStudioPreview || !hasAnyVerifiedEdge
  );
  const [activeFloorId, setActiveFloorId] = useState<string>(
    anchor?.floor_id ?? allFloors[0]?.id ?? "all"
  );
  const [headingDeg, setHeadingDeg] = useState<number>(anchor?.facing_heading_deg ?? 0);
  const [sensorStatus, setSensorStatus] = useState<string>("Preview heading");
  const [sensorsActive, setSensorsActive] = useState<boolean>(false);
  const [stepCount, setStepCount] = useState<number>(0);
  const [cameraOpen, setCameraOpen] = useState<boolean>(false);
  const [fullscreen, setFullscreen] = useState<boolean>(false);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);

  const primaryBuilding = facility.buildings[0];
  const buildingNorth = primaryBuilding?.true_north_offset_deg ?? 0;
  const northVerified = primaryBuilding?.north_offset_verified ?? false;
  const geoRef = primaryBuilding?.geo_reference ?? null;

  const anchorGps = useMemo(() => {
    if (!geoRef) return null;
    if (anchor) {
      return facilityMetersToGps(anchor.position.x, anchor.position.y, geoRef, buildingNorth);
    }
    return { lat: geoRef.origin_lat, lng: geoRef.origin_lng };
  }, [geoRef, anchor, buildingNorth]);

  const checkLiveGps = () => {
    if (!geoRef) {
      setGpsStatus("No GPS geo_reference configured on this building.");
      return;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("Geolocation unavailable in this browser.");
      return;
    }
    setGpsStatus("Checking GPS…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const local = gpsToFacilityMeters(
          pos.coords.latitude,
          pos.coords.longitude,
          geoRef,
          buildingNorth
        );
        if (local.distanceFromOriginM <= 220) {
          setGpsStatus(
            `On campus (~${Math.round(local.distanceFromOriginM)} m from origin · local x=${local.x.toFixed(1)} m, y=${local.y.toFixed(1)} m ±${Math.round(pos.coords.accuracy)} m)`
          );
        } else {
          const km = (local.distanceFromOriginM / 1000).toFixed(2);
          setGpsStatus(
            `${km} km from campus (±${Math.round(pos.coords.accuracy)} m) — use Outdoor Maps to reach entrance, then scan QR inside.`
          );
        }
      },
      (err) => {
        setGpsStatus(`GPS unavailable (${err.message || "permission denied"}).`);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  useEffect(() => {
    if (!goalNodeId && defaultGoal) setGoalNodeId(defaultGoal);
  }, [goalNodeId, defaultGoal]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!sensorsActive) return;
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
      setHeadingDeg(Math.round(trueHeadingToFacility(trueHeading, buildingNorth)));
      setSensorStatus("Compass live");
    };
    window.addEventListener("deviceorientation", onOrient);
    return () => window.removeEventListener("deviceorientation", onOrient);
  }, [sensorsActive, buildingNorth]);

  const enableSensors = async () => {
    try {
      const doe = window.DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<"granted" | "denied">;
      };
      if (typeof doe?.requestPermission === "function") {
        const res = await doe.requestPermission();
        if (res !== "granted") {
          setSensorStatus("Motion denied — use slider");
          return;
        }
      }
      setSensorsActive(true);
      setSensorStatus("Listening…");
    } catch {
      setSensorStatus("Sensor unavailable");
    }
  };

  const filteredDestinations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return navGraph.nodes.filter((n) => {
      if (n.id === startNodeId) return false;
      if (!q) return true;
      return `${n.label ?? ""} ${n.id} ${n.floor_id}`.toLowerCase().includes(q);
    });
  }, [navGraph.nodes, startNodeId, searchQuery]);

  const route = useMemo(() => {
    if (!startNodeId || !goalNodeId || startNodeId === goalNodeId) return null;
    return computeRoute(navGraph, startNodeId, goalNodeId, {
      stepFreeOnly,
      allowUnverified: allowUnverifiedPreview,
    });
  }, [navGraph, startNodeId, goalNodeId, stepFreeOnly, allowUnverifiedPreview]);

  const floorLabel =
    allFloors.find((f) => f.id === anchor?.floor_id)?.floor_label ?? anchor?.floor_id ?? "G";

  const remainingDist = route?.found
    ? Math.max(0, route.totalDistanceM - stepCount * 0.72)
    : 0;

  // Fail-closed error screen when a QR code is missing, unknown, stale, mismatched, or unverified.
  if (initialAnchorCode && !qrResolution.ok) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "#EDF2F7" }}>
        <div className="card" style={{ maxWidth: 460, width: "100%", textAlign: "center", padding: 28, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ width: 52, height: 52, borderRadius: 18, background: "rgba(220,38,38,0.12)", color: "#b91c1c", display: "grid", placeItems: "center", margin: "0 auto" }}>
            <AlertTriangle size={26} />
          </div>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Invalid or Unverified QR Anchor</h1>
          <div style={{ fontSize: 13.5, color: "var(--text-subtle)" }}>
            The scanned anchor <strong className="mono">{initialAnchorCode}</strong> could not be trusted for{" "}
            <strong>{facility.name}</strong> ({facility.version_id}).
          </div>
          <div className="notice notice-danger" style={{ fontSize: 12 }}>
            Reason: <strong className="mono">{qrResolution.estimate.reason}</strong>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--text-subtle)" }}>
            For your safety, CarePath will never substitute a different starting location. Please scan a current verified QR sticker posted inside the building.
          </div>
          {onExit && (
            <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: "center" }} onClick={onExit}>
              <ArrowLeft size={14} /> Return to Studio
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", padding: 16, position: "relative", overflowX: "hidden" }}>
      {/* Soft animated ambient orbs matching portal design system */}
      <div className="auth-ambient" aria-hidden="true">
        <div className="auth-orb orb-mint" />
        <div className="auth-orb orb-peach" />
        <div className="auth-torus" />
      </div>

      <div style={{ maxWidth: 1200, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14, position: "relative", zIndex: 1 }}>
        {/* Header Bar */}
        <header
          className="card"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            padding: "14px 20px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {onExit && (
              <button type="button" className="btn btn-sm" onClick={onExit}>
                <ArrowLeft size={14} /> Studio
              </button>
            )}
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 14,
                background: "linear-gradient(145deg, #88E5DC 0%, #28B5A8 100%)",
                boxShadow: "0 10px 20px -6px rgba(40,181,168,0.4)",
                display: "grid",
                placeItems: "center",
                color: "#fff",
                flexShrink: 0,
              }}
            >
              <Navigation size={19} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", color: "var(--text)" }}>
                {facility.name}
              </h1>
              <div style={{ fontSize: 12, color: "var(--text-subtle)", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span>Visitor Wayfinding</span>
                {anchor && (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: anchor.verified ? "#0f766e" : "#b45309", fontWeight: 600 }}>
                    <QrCode size={13} /> {anchor.short_code} · Floor {floorLabel}
                  </span>
                )}
                {northVerified && (
                  <span style={{ fontSize: 11, opacity: 0.85 }}>North {buildingNorth.toFixed(1)}°</span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {route?.found && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setCameraOpen(true)}
              >
                <Camera size={14} /> Camera Arrow Nav
              </button>
            )}
            <button
              type="button"
              className={`btn btn-sm ${sensorsActive ? "btn-primary" : ""}`}
              onClick={() => void enableSensors()}
            >
              <Compass size={14} /> {sensorsActive ? "Compass Live" : "Compass"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setStepCount((s) => s + 1)}
              title="Simulate one walking step (~0.72 m)"
            >
              <Footprints size={14} /> +1 Step ({stepCount})
            </button>
          </div>
        </header>

        {/* Quick Mobile-First Destination & GPS Bar */}
        <section
          className="card"
          style={{
            padding: "12px 16px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            {qrAnchors.anchors.length > 1 && (
              <div style={{ flex: "0 1 175px", minWidth: 150 }}>
                <select
                  className="select"
                  style={{ height: 36, fontSize: 12.5 }}
                  aria-label="Starting QR anchor"
                  value={anchor?.short_code ?? selectedAnchorCode ?? ""}
                  onChange={(e) => {
                    const code = e.target.value;
                    setSelectedAnchorCode(code);
                    const nextAnchor = qrAnchors.anchors.find((a) => a.short_code === code);
                    if (nextAnchor) {
                      setActiveFloorId(nextAnchor.floor_id);
                      setHeadingDeg(nextAnchor.facing_heading_deg);
                    }
                    setStepCount(0);
                  }}
                >
                  {qrAnchors.anchors.map((a) => (
                    <option key={a.id} value={a.short_code}>
                      From: {a.short_code}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div style={{ position: "relative", flex: "1 1 180px", minWidth: 160 }}>
              <Search size={14} style={{ position: "absolute", left: 11, top: 11, color: "var(--text-subtle)" }} />
              <input
                className="input"
                style={{ height: 36, paddingLeft: 32, fontSize: 13 }}
                placeholder="Search room, cabin, lab (e.g. 604, 610, Principal)…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div style={{ flex: "1 1 220px", minWidth: 180 }}>
              <select
                className="select"
                style={{ height: 36, fontSize: 13 }}
                aria-label="Destination room"
                value={goalNodeId}
                onChange={(e) => {
                  setGoalNodeId(e.target.value);
                  setStepCount(0);
                }}
              >
                {filteredDestinations.length === 0 ? (
                  <option value="">No matching rooms</option>
                ) : (
                  filteredDestinations.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label ?? n.id}
                    </option>
                  ))
                )}
              </select>
            </div>
            {route?.found && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ height: 36 }}
                onClick={() => setCameraOpen(true)}
              >
                <Camera size={14} /> AR Arrow
              </button>
            )}
          </div>

          {anchorGps && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingTop: 6,
                borderTop: "1px solid rgba(30,39,56,0.07)",
                fontSize: 11.5,
                color: "var(--text-subtle)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <MapPin size={13} color="#28B5A8" />
                <span>
                  GPS Anchor:{" "}
                  <strong className="mono">
                    {anchorGps.lat.toFixed(5)}° N, {anchorGps.lng.toFixed(5)}° E
                  </strong>
                </span>
                {gpsStatus && (
                  <span style={{ color: "#0f766e", fontWeight: 600 }}>· {gpsStatus}</span>
                )}
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button type="button" className="btn btn-sm" style={{ padding: "3px 10px", fontSize: 11.5 }} onClick={checkLiveGps}>
                  <LocateFixed size={12} /> Check My GPS
                </button>
                <a
                  className="btn btn-sm"
                  style={{ padding: "3px 10px", fontSize: 11.5, textDecoration: "none" }}
                  href={`https://www.google.com/maps/dir/?api=1&destination=${anchorGps.lat},${anchorGps.lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink size={12} /> Outdoor Maps
                </a>
              </div>
            </div>
          )}
        </section>

        {/* Main 2-column Responsive Workspace */}
        <div className="workspace-split visitor-split">
          {/* 2.5D Live View */}
          <div
            ref={viewerRef}
            className={`canvas-frame visitor-canvas ${fullscreen ? "viewer-fullscreen" : ""}`}
          >
            <div className="canvas-toolbar">
              <div className="toolbar-group">
                <button
                  type="button"
                  className={`btn btn-sm ${activeFloorId === "all" ? "btn-primary" : ""}`}
                  onClick={() => setActiveFloorId("all")}
                >
                  All Floors
                </button>
                {allFloors.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`btn btn-sm ${activeFloorId === f.id ? "btn-primary" : ""}`}
                    onClick={() => setActiveFloorId(f.id)}
                  >
                    Floor {f.floor_label}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>
                  <strong className="mono">{headingDeg}°</strong> · {sensorStatus}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const next = !fullscreen;
                    setFullscreen(next);
                    if (next && viewerRef.current?.requestFullscreen) {
                      void viewerRef.current.requestFullscreen().catch(() => {});
                    } else if (!next && document.fullscreenElement) {
                      void document.exitFullscreen().catch(() => {});
                    }
                  }}
                  title={fullscreen ? "Exit fullscreen (Esc)" : "Fullscreen view"}
                >
                  {fullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                </button>
              </div>
            </div>

            <div className="canvas-stage">
              <Suspense
                fallback={
                  <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", color: "var(--text-subtle)" }}>
                    Loading 2.5D map…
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
          </div>

          {/* Visitor Info & Turn-by-Turn Panel */}
          <aside className="inspector" style={{ gap: 12 }}>
            {anchor && (
              <div
                className={`notice ${anchor.verified ? "notice-success" : "notice-warning"}`}
                style={{ fontSize: 12, borderRadius: 18 }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, marginBottom: 4 }}>
                  {anchor.verified ? <ShieldCheck size={14} /> : <AlertTriangle size={14} />}
                  {anchor.verified ? "QR Anchor Verified" : "Draft QR Anchor — Unverified"}
                </div>
                <div>Code: <strong className="mono">{anchor.short_code}</strong> · Floor <strong>{floorLabel}</strong></div>
                <div className="mono" style={{ fontSize: 11, opacity: 0.9, marginTop: 2 }}>
                  ({anchor.position.x.toFixed(1)}, {anchor.position.y.toFixed(1)}, z={anchor.position.z_m.toFixed(1)} m) · facing {anchor.facing_heading_deg}°
                </div>
              </div>
            )}

            {/* Searchable Destination Picker */}
            <div className="field" style={{ marginBottom: 0 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 5, fontWeight: 700 }}>
                <MapPin size={13} color="#28B5A8" /> Destination
              </label>
              <div style={{ position: "relative", marginBottom: 6 }}>
                <Search size={13} style={{ position: "absolute", left: 10, top: 10, color: "var(--text-subtle)" }} />
                <input
                  className="input"
                  style={{ height: 34, paddingLeft: 30, fontSize: 12.5 }}
                  placeholder="Search room, cabin, lab…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <select
                className="select"
                value={goalNodeId}
                onChange={(e) => {
                  setGoalNodeId(e.target.value);
                  setStepCount(0);
                }}
              >
                {filteredDestinations.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label ?? n.id}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={stepFreeOnly}
                  onChange={(e) => setStepFreeOnly(e.target.checked)}
                />
                Wheelchair / step-free route only
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, cursor: "pointer", color: "var(--text-subtle)" }}>
                <input
                  type="checkbox"
                  checked={allowUnverifiedPreview}
                  onChange={(e) => setAllowUnverifiedPreview(e.target.checked)}
                />
                Preview unverified draft routes
              </label>
            </div>

            {route?.found ? (
              <>
                <div
                  className={`notice ${route.allVerified ? "notice-success" : "notice-warning"}`}
                  style={{ fontSize: 12.5, borderRadius: 18 }}
                >
                  {!route.allVerified && (
                    <div style={{ fontWeight: 700, fontSize: 11, marginBottom: 2 }}>
                      PREVIEW — NOT PHYSICALLY VERIFIED
                    </div>
                  )}
                  <strong>{remainingDist.toFixed(1)} m remaining</strong>
                  {" · "}~{Math.max(1, Math.round(remainingDist / 1.1))} s
                  {" · "}{route.floorChanges} floor change(s)
                  {" · "}{route.stepFree ? "Step-free" : "Uses stairs"}
                </div>

                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: "100%", justifyContent: "center" }}
                  onClick={() => setCameraOpen(true)}
                >
                  <Camera size={16} /> Start Camera Arrow Navigation
                </button>

                <div style={{ display: "flex", flexDirection: "column", gap: 6, overflowY: "auto", maxHeight: 260 }}>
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
              <div className="notice notice-danger" style={{ fontSize: 12.5, borderRadius: 18, display: "flex", flexDirection: "column", gap: 8 }}>
                <div>No route found with current filters.</div>
                {(stepFreeOnly || !allowUnverifiedPreview) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ alignSelf: "flex-start" }}
                    onClick={() => {
                      setStepFreeOnly(false);
                      setAllowUnverifiedPreview(true);
                    }}
                  >
                    Show Unverified Draft Route
                  </button>
                )}
              </div>
            )}

            <div style={{ fontSize: 11, color: "var(--text-subtle)", marginTop: "auto", paddingTop: 10, borderTop: "1px solid rgba(15,23,42,0.08)" }}>
              Heading adjust (desktop preview):
              <input
                type="range"
                min={0}
                max={359}
                value={headingDeg}
                onChange={(e) => {
                  setSensorsActive(false);
                  setHeadingDeg(Number(e.target.value));
                  setSensorStatus("Manual heading");
                }}
                style={{ width: "100%", accentColor: "#28B5A8", marginTop: 4 }}
              />
            </div>
          </aside>
        </div>
      </div>

      {cameraOpen && route?.found && (
        <CameraNavOverlay
          route={route}
          trueNorthOffsetDeg={buildingNorth}
          northOffsetVerified={northVerified}
          onClose={() => setCameraOpen(false)}
        />
      )}
    </div>
  );
}
