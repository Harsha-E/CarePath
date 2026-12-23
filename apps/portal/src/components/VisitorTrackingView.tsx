/**
 * Simplified, Accessible Visitor Wayfinding Screen
 *
 * Flow:
 * 1. QR scan or campus link auto-locks starting anchor + GPS proximity in one unified bar.
 * 2. Visitor picks a destination from large, icon-driven category cards or instant search
 *    (reduces reading load & language barriers for visitors, deaf/non-verbal users).
 * 3. One primary action ("Start Guidance") launches automatic camera + compass + PDR + haptics.
 */

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  Camera,
  ChevronRight,
  DoorOpen,
  ExternalLink,
  FlaskConical,
  MapPin,
  Maximize2,
  Minimize2,
  Search,
  Toilet,
  Users,
} from "lucide-react";
import type {
  FacilityModel,
  NavigationGraph,
  QrAnchor,
  QrAnchorCollection,
} from "../../../../contracts/ts/index.ts";
import {
  facilityMetersToGps,
  gpsToFacilityMeters,
} from "../lib/pipelines/coordinateTransform.ts";
import { resolvePortalQrAnchor } from "../lib/pipelines/positioningBridge.ts";
import { NativeObservationGate, PositioningSession } from "../lib/positioning/index.ts";
import { computeRoute } from "../lib/router.ts";
import { GVP_CALIBRATION } from "../lib/collegeBuilding.ts";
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

interface QuickTile {
  key: string;
  label: string;
  icon: typeof Building2;
  match: RegExp;
}

const QUICK_TILES: QuickTile[] = [
  { key: "auditorium", label: "Auditorium", icon: Users, match: /auditorium|seminar|conference/i },
  { key: "office", label: "Office", icon: Building2, match: /office|principal|director|dean|hod/i },
  { key: "lab", label: "Labs", icon: FlaskConical, match: /\blab\b|laboratory|surveying|physics|chemistry/i },
  { key: "restroom", label: "Restroom", icon: Toilet, match: /toilet|wash\s*room|restroom/i },
  { key: "entrance", label: "Exit", icon: DoorOpen, match: /main entrance|entrance/i },
];

export function VisitorTrackingView({
  facility,
  navGraph,
  qrAnchors,
  initialAnchorCode,
  isStudioPreview = false,
  onExit,
}: Props) {
  const viewerRef = useRef<HTMLDivElement>(null);

  const [selectedAnchorOverride, setSelectedAnchorOverride] = useState<string | null>(null);
  // NEVER silently fall back to qrAnchors.anchors[0] — only accept an explicitly scanned/supplied anchor.
  const selectedAnchorCode = selectedAnchorOverride ?? (initialAnchorCode?.trim() || null);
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

  // Single authoritative PositioningSession owned by VisitorTrackingView per active facility/anchor
  const positioningSession = useMemo(() => {
    const s = new PositioningSession({
      facility,
      qrAnchors,
      allowUnverifiedQrInStudio: isStudioPreview,
    });
    s.start();
    if (selectedAnchorCode) {
      s.applyQrScan(selectedAnchorCode);
    }
    return s;
  }, [facility, qrAnchors, selectedAnchorCode, isStudioPreview]);

  useEffect(() => {
    const sessionId = positioningSession.getEstimate().sessionId;
    const gate = new NativeObservationGate({
      facilityId: facility.facility_id,
      bundleVersionId: facility.version_id,
      sessionId,
    });

    // Send validated portal-to-native session handshake when hosted in Android WebView
    const nativeChannel = (
      window as unknown as { __carepathNativeChannel?: { postMessage: (msg: string) => void } }
    ).__carepathNativeChannel;
    nativeChannel?.postMessage(
      `session:${JSON.stringify({
        facilityId: facility.facility_id,
        bundleVersionId: facility.version_id,
        sessionId,
      })}`
    );

    const onNativeQr = (ev: Event) => {
      const d = (
        ev as CustomEvent<{
          rawValue?: string;
          facilityId?: string;
          bundleVersionId?: string;
          sessionId?: string;
          timestampMs?: number;
          seq?: number;
        }>
      ).detail;
      if (!d || typeof d.rawValue !== "string" || typeof d.timestampMs !== "number") return;
      if (typeof d.facilityId !== "string" || typeof d.bundleVersionId !== "string" || typeof d.sessionId !== "string") return;
      const check = gate.accept({
        eventType: "qr",
        facilityId: d.facilityId,
        bundleVersionId: d.bundleVersionId,
        sessionId: d.sessionId,
        timestampMs: d.timestampMs,
        seq: d.seq,
        valid: d.rawValue.trim().length > 0,
        payload: d,
      });
      if (!check.accepted) return;
      const raw = d.rawValue.trim();
      let code = raw;
      try {
        if (/^https?:\/\//i.test(raw)) {
          const parsed = new URL(raw);
          code = parsed.searchParams.get("anchor") ?? parsed.searchParams.get("qra") ?? raw;
        }
      } catch {
        code = raw;
      }
      const res = positioningSession.applyQrScan(code, d.timestampMs);
      if (res.ok) {
        setArrivedStartNodeId(null);
        setSelectedAnchorOverride(code);
      }
    };

    const onNativeBaro = (ev: Event) => {
      const d = (
        ev as CustomEvent<{
          pressureHpa?: number;
          facilityId?: string;
          bundleVersionId?: string;
          sessionId?: string;
          timestampMs?: number;
          seq?: number;
        }>
      ).detail;
      if (!d || typeof d.pressureHpa !== "number" || typeof d.timestampMs !== "number") return;
      if (typeof d.facilityId !== "string" || typeof d.bundleVersionId !== "string" || typeof d.sessionId !== "string") return;
      const check = gate.accept({
        eventType: "barometer",
        facilityId: d.facilityId,
        bundleVersionId: d.bundleVersionId,
        sessionId: d.sessionId,
        timestampMs: d.timestampMs,
        seq: d.seq,
        valid: Number.isFinite(d.pressureHpa),
        payload: d,
      });
      if (check.accepted) {
        positioningSession.applyBarometerSample(d.pressureHpa, d.timestampMs);
      }
    };

    const onNativeArCore = (ev: Event) => {
      const d = (
        ev as CustomEvent<{
          trackingState?: string;
          deltaZM?: number;
          facilityId?: string;
          bundleVersionId?: string;
          sessionId?: string;
          timestampMs?: number;
          seq?: number;
        }>
      ).detail;
      if (!d || typeof d.trackingState !== "string" || typeof d.timestampMs !== "number") return;
      if (typeof d.facilityId !== "string" || typeof d.bundleVersionId !== "string" || typeof d.sessionId !== "string") return;
      const check = gate.accept({
        eventType: "arcore",
        facilityId: d.facilityId,
        bundleVersionId: d.bundleVersionId,
        sessionId: d.sessionId,
        timestampMs: d.timestampMs,
        seq: d.seq,
        valid: true,
        payload: d,
      });
      if (check.accepted) {
        positioningSession.applyArCoreVerticalDelta({
          trackingState: d.trackingState as "tracking" | "limited_motion" | "limited_light" | "paused" | "lost" | "unavailable",
          deltaZM: typeof d.deltaZM === "number" ? d.deltaZM : 0,
          timestampMs: d.timestampMs,
        });
      }
    };

    const onNativeOcr = (ev: Event) => {
      const d = (
        ev as CustomEvent<{
          rawText?: string;
          confidence?: number;
          hasValidCameraPose?: boolean;
          facilityId?: string;
          bundleVersionId?: string;
          sessionId?: string;
          timestampMs?: number;
          seq?: number;
        }>
      ).detail;
      if (!d || typeof d.rawText !== "string" || typeof d.timestampMs !== "number") return;
      if (typeof d.facilityId !== "string" || typeof d.bundleVersionId !== "string" || typeof d.sessionId !== "string") return;
      const check = gate.accept({
        eventType: "ocr",
        facilityId: d.facilityId,
        bundleVersionId: d.bundleVersionId,
        sessionId: d.sessionId,
        timestampMs: d.timestampMs,
        seq: d.seq,
        valid: d.rawText.trim().length > 0,
        payload: d,
      });
      if (check.accepted) {
        positioningSession.applyRoomSignOcr(
          d.rawText,
          typeof d.confidence === "number" ? d.confidence : 0.72,
          d.timestampMs,
          Boolean(d.hasValidCameraPose)
        );
      }
    };

    window.addEventListener("carepath:qr", onNativeQr);
    window.addEventListener("carepath:barometer", onNativeBaro);
    window.addEventListener("carepath:arcore", onNativeArCore);
    window.addEventListener("carepath:ocr", onNativeOcr);
    return () => {
      nativeChannel?.postMessage("session:clear");
      window.removeEventListener("carepath:qr", onNativeQr);
      window.removeEventListener("carepath:barometer", onNativeBaro);
      window.removeEventListener("carepath:arcore", onNativeArCore);
      window.removeEventListener("carepath:ocr", onNativeOcr);
      gate.dispose();
      positioningSession.dispose();
    };
  }, [positioningSession, facility.facility_id, facility.version_id]);

  const allFloors = useMemo(
    () => facility.buildings.flatMap((b) => b.floors),
    [facility.buildings]
  );

  const [activeFloorId, setActiveFloorId] = useState<string>(
    anchor?.floor_id ?? allFloors[0]?.id ?? "all"
  );

  const [arrivedStartNodeId, setArrivedStartNodeId] = useState<string | null>(null);

  // Sync the displayed floor map whenever a QR anchor is resolved or scanned.
  useEffect(() => {
    if (anchor?.floor_id && !arrivedStartNodeId) {
      setActiveFloorId(anchor.floor_id);
    }
  }, [anchor?.floor_id, arrivedStartNodeId]);

  // Distinct start node priority:
  // 1. Last reached destination (`arrivedStartNodeId`) so onward trips NEVER reset to Main Entrance!
  // 2. Locked QR anchor (e.g. BSR-2-QR -> GVP-2-STE on Floor 2).
  // 3. Anchor/node on the currently viewed floor — NEVER silently fall back to Ground Floor!
  const startNodeId = useMemo(() => {
    if (arrivedStartNodeId && navGraph.nodes.some((n) => n.id === arrivedStartNodeId)) {
      return arrivedStartNodeId;
    }
    if (anchor?.nav_node_id) return anchor.nav_node_id;
    const floorAnchor = qrAnchors.anchors.find((a) => a.floor_id === activeFloorId);
    if (floorAnchor) return floorAnchor.nav_node_id;
    const floorNode =
      navGraph.nodes.find((n) => n.floor_id === activeFloorId && (n.kind === "entrance" || n.kind === "stair_landing")) ??
      navGraph.nodes.find((n) => n.floor_id === activeFloorId);
    return floorNode?.id ?? navGraph.nodes[0]?.id ?? "";
  }, [arrivedStartNodeId, anchor, qrAnchors.anchors, activeFloorId, navGraph.nodes]);

  const roomNodes = useMemo(
    () =>
      navGraph.nodes.filter(
        (n) => n.id !== startNodeId && (n.kind === "room_centroid" || n.kind === "entrance" || n.kind === "stair_landing")
      ),
    [navGraph.nodes, startNodeId]
  );

  const [goalNodeId, setGoalNodeId] = useState<string>(roomNodes[0]?.id ?? "");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [activeTileKey, setActiveTileKey] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState<boolean>(false);
  const [fullscreen, setFullscreen] = useState<boolean>(false);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [offCampusDistanceKm, setOffCampusDistanceKm] = useState<number | null>(null);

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

  // Unified automatic GPS + QR proximity check on load (no manual "Check My GPS" button).
  useEffect(() => {
    if (!geoRef || typeof navigator === "undefined" || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const local = gpsToFacilityMeters(
          pos.coords.latitude,
          pos.coords.longitude,
          geoRef,
          buildingNorth
        );
        if (local.distanceFromOriginM <= 250) {
          setOffCampusDistanceKm(null);
          setLocationNote(`On site (${Math.round(local.distanceFromOriginM)} m)`);
        } else {
          const km = Number((local.distanceFromOriginM / 1000).toFixed(1));
          setOffCampusDistanceKm(km);
          setLocationNote(`${km} km away`);
        }
      },
      () => {
        // Silently stay on QR anchor location if GPS is denied/unavailable.
      },
      { enableHighAccuracy: true, timeout: 7000 }
    );
  }, [geoRef, buildingNorth]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hasVerifiedEdges = useMemo(
    () => navGraph.edges.some((e) => e.verified),
    [navGraph.edges]
  );

  const visibleDestinations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const activeTile = QUICK_TILES.find((t) => t.key === activeTileKey);
    return roomNodes.filter((n) => {
      const label = (n.label ?? n.id).toLowerCase();
      if (activeTile && !activeTile.match.test(label)) return false;
      if (q && !label.includes(q)) return false;
      return true;
    });
  }, [roomNodes, searchQuery, activeTileKey]);

  const route = useMemo(() => {
    if (!startNodeId || !goalNodeId || startNodeId === goalNodeId) return null;
    // Automatically choose best step-free route if available, otherwise standard route.
    const stepFree = computeRoute(navGraph, startNodeId, goalNodeId, {
      stepFreeOnly: true,
      allowUnverified: !hasVerifiedEdges || isStudioPreview,
    });
    if (stepFree.found) return stepFree;
    return computeRoute(navGraph, startNodeId, goalNodeId, {
      stepFreeOnly: false,
      allowUnverified: !hasVerifiedEdges || isStudioPreview,
    });
  }, [navGraph, startNodeId, goalNodeId, hasVerifiedEdges, isStudioPreview]);

  const goalNode = useMemo(
    () => navGraph.nodes.find((n) => n.id === goalNodeId) ?? null,
    [navGraph.nodes, goalNodeId]
  );
  const goalFloorLabel =
    allFloors.find((f) => f.id === goalNode?.floor_id)?.floor_label ?? undefined;
  const startFloorLabel =
    allFloors.find((f) => f.id === anchor?.floor_id)?.floor_label ?? "G";

  // Fail-closed error if an explicitly scanned QR code is invalid/unknown.
  if (initialAnchorCode && !selectedAnchorOverride && !qrResolution.ok) {
    const fallbackAnchor = qrAnchors.anchors[0] ?? null;
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "#F8FAFC" }}>
        <div
          style={{
            maxWidth: 400,
            width: "100%",
            background: "#FFFFFF",
            border: "1px solid #E2E8F0",
            borderRadius: 16,
            padding: 28,
            textAlign: "center",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <div style={{ width: 48, height: 48, borderRadius: 14, background: "#FEF2F2", color: "#B91C1C", display: "grid", placeItems: "center", margin: "0 auto" }}>
            <AlertTriangle size={24} />
          </div>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#0F172A" }}>
            QR code not recognized
          </h1>
          <p style={{ margin: 0, fontSize: 14, color: "#475569", lineHeight: 1.5 }}>
            Please scan a current QR sign posted inside {facility.name}.
          </p>
          <div style={{ fontSize: 11.5, color: "#64748B", fontFamily: "var(--font-mono)" }}>
            {selectedAnchorCode} ({qrResolution.estimate.reason})
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
            {fallbackAnchor && (
              <button
                type="button"
                onClick={() => setSelectedAnchorOverride(fallbackAnchor.short_code)}
                style={{
                  minHeight: 44,
                  borderRadius: 10,
                  border: "none",
                  background: "#0F766E",
                  color: "#FFFFFF",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Start at {fallbackAnchor.short_code}
              </button>
            )}
            {onExit && (
              <button
                type="button"
                onClick={onExit}
                style={{
                  minHeight: 44,
                  borderRadius: 10,
                  border: "1px solid #CBD5E1",
                  background: "#FFFFFF",
                  color: "#0F172A",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Back
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", background: "#F4F7FA", color: "#0F172A" }}>
      <div style={{ maxWidth: 1080, margin: "0 auto", padding: "14px 16px 28px", display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Clean, single-purpose header */}
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            {onExit && (
              <button
                type="button"
                onClick={onExit}
                aria-label="Back to studio"
                style={{
                  minHeight: 44,
                  minWidth: 44,
                  borderRadius: 10,
                  border: "1px solid #CBD5E1",
                  background: "#FFFFFF",
                  color: "#0F172A",
                  display: "grid",
                  placeItems: "center",
                  cursor: "pointer",
                  flexShrink: 0,
                }}
              >
                <ArrowLeft size={18} />
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: "-0.02em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {facility.name}
              </h1>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "#475569", marginTop: 1 }}>
                <MapPin size={13} color="#0F766E" />
                <span>Floor {startFloorLabel}</span>
                {locationNote && <span style={{ color: "#64748B" }}>({locationNote})</span>}
              </div>
            </div>
          </div>

          {offCampusDistanceKm !== null && anchorGps && (
            <a
              href={`https://www.google.com/maps/dir/?api=1&destination=${anchorGps.lat},${anchorGps.lng}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                minHeight: 40,
                padding: "0 12px",
                borderRadius: 10,
                border: "1px solid #CBD5E1",
                background: "#FFFFFF",
                color: "#0F172A",
                fontSize: 13,
                fontWeight: 600,
                textDecoration: "none",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                flexShrink: 0,
              }}
            >
              <ExternalLink size={14} /> Directions
            </a>
          )}
        </header>

        {/* Destination Picker Card (Visual icon menu + instant search) */}
        <section
          style={{
            background: "#FFFFFF",
            border: "1px solid #E2E8F0",
            borderRadius: 16,
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {/* Universal icon shortcuts (language-barrier friendly) */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(84px, 1fr))", gap: 8 }}>
            {QUICK_TILES.map((tile) => {
              const Icon = tile.icon;
              const active = activeTileKey === tile.key;
              return (
                <button
                  key={tile.key}
                  type="button"
                  onClick={() => {
                    const next = active ? null : tile.key;
                    setActiveTileKey(next);
                    if (next) {
                      const firstMatch = roomNodes.find((n) => tile.match.test(n.label ?? n.id));
                      if (firstMatch) {
                        setGoalNodeId(firstMatch.id);
                        setActiveFloorId(firstMatch.floor_id);
                      }
                    }
                  }}
                  style={{
                    minHeight: 62,
                    borderRadius: 12,
                    border: active ? "2px solid #0F766E" : "1px solid #E2E8F0",
                    background: active ? "#F0FDFA" : "#F8FAFC",
                    color: active ? "#0F766E" : "#334155",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 4,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  <Icon size={20} strokeWidth={2} />
                  <span>{tile.label}</span>
                </button>
              );
            })}
          </div>

          {/* Search + Dropdown */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <div style={{ position: "relative", flex: "1 1 180px" }}>
              <Search size={15} style={{ position: "absolute", left: 12, top: 14, color: "#64748B" }} />
              <input
                aria-label="Search destination"
                placeholder="Search room or number…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: "100%",
                  height: 44,
                  paddingLeft: 36,
                  paddingRight: 12,
                  borderRadius: 10,
                  border: "1px solid #CBD5E1",
                  background: "#FFFFFF",
                  fontSize: 14,
                  color: "#0F172A",
                }}
              />
            </div>

            <select
              aria-label="Select destination"
              value={goalNodeId}
              onChange={(e) => {
                const id = e.target.value;
                setGoalNodeId(id);
                const node = navGraph.nodes.find((n) => n.id === id);
                if (node) setActiveFloorId(node.floor_id);
              }}
              style={{
                flex: "1 1 200px",
                height: 44,
                padding: "0 12px",
                borderRadius: 10,
                border: "1px solid #CBD5E1",
                background: "#FFFFFF",
                fontSize: 14,
                color: "#0F172A",
              }}
            >
              {visibleDestinations.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.label ?? n.id}
                </option>
              ))}
            </select>
          </div>

          {/* Single Primary Action */}
          {route?.found && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, paddingTop: 4 }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 10, fontSize: 13.5, color: "#334155", fontVariantNumeric: "tabular-nums" }}>
                <strong style={{ color: "#0F172A", fontSize: 16 }}>{Math.round(route.totalDistanceM)} m</strong>
                <span>{Math.max(1, Math.round(route.totalTimeS))} s walk</span>
                <span style={{ color: "#64748B" }}>
                  {route.floorChanges > 0 ? `${route.floorChanges} floor change` : "Same floor"}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setCameraOpen(true)}
                style={{
                  minHeight: 46,
                  padding: "0 20px",
                  borderRadius: 12,
                  border: "none",
                  background: "#0F766E",
                  color: "#FFFFFF",
                  fontSize: 15,
                  fontWeight: 700,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  cursor: "pointer",
                }}
              >
                <Camera size={18} /> Start Guidance <ChevronRight size={17} />
              </button>
            </div>
          )}
        </section>

        {/* Clean 2.5D Map Preview */}
        <section
          ref={viewerRef}
          className={fullscreen ? "viewer-fullscreen" : ""}
          style={{
            background: "#FFFFFF",
            border: "1px solid #E2E8F0",
            borderRadius: 16,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
            minHeight: 360,
            height: 440,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              padding: "10px 12px",
              borderBottom: "1px solid #E2E8F0",
            }}
          >
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {allFloors.map((f) => {
                const active = activeFloorId === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setActiveFloorId(f.id)}
                    style={{
                      minHeight: 34,
                      padding: "0 12px",
                      borderRadius: 8,
                      border: active ? "1px solid #0F766E" : "1px solid #CBD5E1",
                      background: active ? "#0F766E" : "#FFFFFF",
                      color: active ? "#FFFFFF" : "#334155",
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Floor {f.floor_label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                const next = !fullscreen;
                setFullscreen(next);
                if (next && viewerRef.current?.requestFullscreen) {
                  void viewerRef.current.requestFullscreen().catch(() => {});
                } else if (!next && document.fullscreenElement) {
                  void document.exitFullscreen().catch(() => {});
                }
              }}
              aria-label={fullscreen ? "Exit fullscreen" : "Expand map"}
              style={{
                minHeight: 36,
                minWidth: 36,
                borderRadius: 8,
                border: "1px solid #CBD5E1",
                background: "#FFFFFF",
                color: "#334155",
                display: "grid",
                placeItems: "center",
                cursor: "pointer",
              }}
            >
              {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          </div>

          <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
            <Suspense
              fallback={
                <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", color: "#64748B", fontSize: 14 }}>
                  Loading map…
                </div>
              }
            >
              <HospitalViewer25D
                facility={facility}
                navGraph={navGraph}
                activeFloorId={activeFloorId}
                viewMode="isometric"
                presentationMode="single_floor"
                route={route}
                selectedSpaceId={goalNode?.space_id ?? null}
              />
            </Suspense>
          </div>
        </section>
      </div>

      {cameraOpen && route?.found && (
        <CameraNavOverlay
          route={route}
          positioningSession={positioningSession}
          destinationLabel={goalNode?.label ?? "Destination"}
          destinationFloorLabel={goalFloorLabel}
          buildingName={primaryBuilding?.name}
          geoRef={geoRef}
          groundAltitudeM={
            facility.facility_id === "fac_bsr_block" || facility.facility_id === "proj_bsr_block"
              ? GVP_CALIBRATION.groundAltitudeM
              : null
          }
          floors={allFloors}
          trueNorthOffsetDeg={buildingNorth}
          northOffsetVerified={northVerified}
          onClose={() => setCameraOpen(false)}
          onArrivedContinue={(arrivedNodeId) => {
            const arrivedNode = navGraph.nodes.find((n) => n.id === arrivedNodeId);
            setArrivedStartNodeId(arrivedNodeId);
            if (arrivedNode) {
              setActiveFloorId(arrivedNode.floor_id);
              positioningSession.confirmUserFloor(arrivedNode.floor_id);
            }
            const nextDefault = navGraph.nodes.find(
              (n) => n.id !== arrivedNodeId && n.kind === "room_centroid" && n.floor_id === arrivedNode?.floor_id
            );
            if (nextDefault) setGoalNodeId(nextDefault.id);
            setSearchQuery("");
            setCameraOpen(false);
          }}
        />
      )}
    </div>
  );
}
