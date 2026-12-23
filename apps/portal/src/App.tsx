import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Box,
  Camera,
  CheckCircle2,
  ChevronDown,
  Compass,
  FileUp,
  Layers,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  RotateCw,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  COLLEGE_BLUEPRINT_INSPECTION,
  createCollegeBuildingProject,
  GVP_CALIBRATION,
  getProvenanceTier,
} from "./lib/collegeBuilding.ts";
import {
  GVP_NORTH_CALIBRATION,
  applyNorthOrientationToProject,
  calibrateFloorScale,
  upgradeLegacyGvpProject,
} from "./lib/pipelines/orientationCalibration.ts";
import { computeStairCoreAlignment } from "./lib/pipelines/stairAlignment.ts";
import {
  getMissingGvpFloors,
  restoreGvpFloorFromVault,
} from "./lib/pipelines/floorAssetVault.ts";
import { CameraNavOverlay } from "./components/CameraNavOverlay.tsx";
import {
  callServerPublishBundle,
  loadTenantProjectsFromFirestore,
  resolveAuthenticatedProfile,
  saveProjectToFirestore,
  signOutFirebase,
  subscribeAuthState,
} from "./lib/firebase.ts";
import { AuthScreen } from "./components/AuthScreen.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { FloorEditor2D } from "./components/FloorEditor2D.tsx";
import { QrCard } from "./components/QrCard.tsx";
import { VisitorTrackingView } from "./components/VisitorTrackingView.tsx";
import { useLenis } from "./lib/useLenis.ts";
import {
  ADAPTER_BY_FORMAT,
  canTransition,
  isTerminalState,
  MAX_UPLOAD_BYTES,
  sha256HexBrowser,
  STATE_TO_STAGE,
  validateUploadedFileMeta,
} from "./lib/jobStateMachine.ts";
import { computeRoute } from "./lib/router.ts";
import {
  createDemoHospitalProject,
  createEmptyProject,
  getPublishBlockers,
  loadStoredProjects,
  publishProjectSnapshot,
  saveStoredProjects,
  saveStoredUser,
} from "./lib/store.ts";

const HospitalViewer25D = lazy(() =>
  import("./components/HospitalViewer25D.tsx").then((m) => ({ default: m.HospitalViewer25D }))
);

const WORKER_API_URL =
  (import.meta.env.VITE_WORKER_API_URL as string | undefined)?.trim().replace(/\/$/, "") ||
  (import.meta.env.DEV ? "http://127.0.0.1:8000" : "");
import type {
  AuthUser,
  HospitalProject,
  JobState,
  PortalRoute,
  ProcessingJob,
} from "./lib/types.ts";
import { FURNITURE_CATALOG_LIST } from "./lib/arch3d/catalogMeta.ts";
import type {
  FurnitureAssetId,
  LayerVisibility,
  PlacedAsset,
  PresentationMode,
  QualityPreset,
  SceneAssetOverrides,
  SceneValidationIssue,
  SelectableEntity,
} from "./lib/arch3d/types.ts";

export function App() {
  // Restore session strictly from Firebase Auth state (never trust localStorage user object).
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [projects, setProjects] = useState<HospitalProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [route, setRoute] = useState<PortalRoute>("dashboard");

  // Shared floor / editor / viewer state
  const [activeFloorId, setActiveFloorId] = useState<string>("all");
  const [viewMode, setViewMode] = useState<"isometric" | "topdown">("isometric");
  const [autoRotate, setAutoRotate] = useState<boolean>(false);
  const [resetSignal, setResetSignal] = useState<number>(0);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [presentationMode, setPresentationMode] = useState<PresentationMode>("cutaway_multi");
  const [explodeFactor, setExplodeFactor] = useState<number>(0.65);
  const [quality, setQuality] = useState<QualityPreset>("balanced");
  const [viewerFullscreen, setViewerFullscreen] = useState<boolean>(false);
  const [layersMenuOpen, setLayersMenuOpen] = useState<boolean>(false);
  const [cameraNavOpen, setCameraNavOpen] = useState<boolean>(false);
  const [calibFloorId, setCalibFloorId] = useState<string>("");
  const [calibMeasuredM, setCalibMeasuredM] = useState<string>("3.0");
  const [calibBlueprintUnits, setCalibBlueprintUnits] = useState<string>("2.0");
  const [siteSignOffConfirmed, setSiteSignOffConfirmed] = useState<boolean>(false);
  const viewerFrameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setViewerFullscreen(false);
        setLayersMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const [layers, setLayers] = useState<LayerVisibility>({
    walls: true,
    windows: true,
    furniture: true,
    labels: true,
    navOverlay: true,
    openings: true,
  });
  const [selectedEntity, setSelectedEntity] = useState<SelectableEntity | null>(null);
  const [assetOverrides, setAssetOverrides] = useState<SceneAssetOverrides>({
    moved: {},
    removedIds: [],
    added: [],
  });
  const [sceneReport, setSceneReport] = useState<{
    assets: PlacedAsset[];
    issues: SceneValidationIssue[];
  }>({ assets: [], issues: [] });

  // Navigation state
  const [startNodeId, setStartNodeId] = useState<string>("");
  const [goalNodeId, setGoalNodeId] = useState<string>("");
  const [stepFreeOnly, setStepFreeOnly] = useState<boolean>(true);
  const [allowUnverifiedPreview, setAllowUnverifiedPreview] = useState<boolean>(false);
  const [destSearch, setDestSearch] = useState<string>("");

  // Upload & project modal state
  const [newProjName, setNewProjName] = useState("");
  const [newProjAddr, setNewProjAddr] = useState("");
  const [showNewProj, setShowNewProj] = useState(false);
  const [uploadTargetFloor, setUploadTargetFloor] = useState<string>("");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [jobPendingDelete, setJobPendingDelete] = useState<ProcessingJob | null>(null);
  const [publishMessage, setPublishMessage] = useState<string | null>(null);
  const [visitorTarget, setVisitorTarget] = useState<{
    facilityId: string;
    anchorCode: string | null;
  } | null>(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get("visit") === "1" || params.get("view")) {
      return {
        facilityId: params.get("fac") ?? params.get("view") ?? "",
        anchorCode: params.get("anchor"),
      };
    }
    return null;
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const contentScrollRef = useRef<HTMLElement>(null);
  const contentInnerRef = useRef<HTMLDivElement>(null);
  useLenis(contentScrollRef, contentInnerRef, route);

  useEffect(() => {
    const unsub = subscribeAuthState((fbUser) => {
      if (!fbUser) {
        setUser(null);
        setAuthReady(true);
        return;
      }
      void resolveAuthenticatedProfile(fbUser).then((profile) => {
        setUser(profile);
        setAuthReady(true);
      });
    });
    return unsub;
  }, []);

  const lastSyncedProjectsRef = useRef<Map<string, HospitalProject>>(new Map());
  const skipNextPersistRef = useRef(false);

  const isGvpAccount = (u: AuthUser | null) =>
    Boolean(u && u.email.trim().toLowerCase() === "gvp@gmail.com");

  // Load tenant projects on login (Firestore first, localStorage fallback — NO mock/demo auto-seeding).
  useEffect(() => {
    if (!user) return;
    let active = true;
    const allowGvp = isGvpAccount(user);
    const localRaw = loadStoredProjects(user.tenant_id).filter(
      (p) => allowGvp || (p.id !== "fac_bsr_block" && p.id !== "proj_bsr_block")
    );
    const localStored = localRaw.map((p) => upgradeLegacyGvpProject(p).project);
    skipNextPersistRef.current = true;
    lastSyncedProjectsRef.current = new Map(localStored.map((p) => [p.id, p]));
    setProjects(localStored);
    setActiveProjectId((prev) => prev ?? localStored[0]?.id ?? null);

    void loadTenantProjectsFromFirestore(user.tenant_id).then((res) => {
      if (!active) return;
      if (!res.ok) {
        setSyncError(`Cloud sync unavailable: ${res.error}`);
        return;
      }
      setSyncError(null);
      let anyUpgraded = false;
      const scoped = res.projects.filter(
        (p) => allowGvp || (p.id !== "fac_bsr_block" && p.id !== "proj_bsr_block")
      );
      const upgraded = scoped.map((p) => {
        const u = upgradeLegacyGvpProject(p);
        if (u.changed) anyUpgraded = true;
        return u.project;
      });
      skipNextPersistRef.current = !anyUpgraded;
      lastSyncedProjectsRef.current = new Map(
        scoped.map((p) => [p.id, p])
      );
      setProjects(upgraded);
      setActiveProjectId((prev) =>
        prev && upgraded.some((p) => p.id === prev) ? prev : upgraded[0]?.id ?? null
      );
      saveStoredProjects(user.tenant_id, upgraded);
    });

    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user || projects.length === 0) return;
    if (skipNextPersistRef.current) {
      skipNextPersistRef.current = false;
      return;
    }
    const prevMap = lastSyncedProjectsRef.current;
    const changedProjects = projects.filter((p) => prevMap.get(p.id) !== p);
    if (changedProjects.length === 0) return;

    const timer = window.setTimeout(() => {
      saveStoredProjects(user.tenant_id, projects);
      for (const proj of changedProjects) {
        void saveProjectToFirestore(proj).then((res) => {
          if (!res.ok) setSyncError(`Cloud sync warning: ${res.error}`);
          else {
            setSyncError(null);
            lastSyncedProjectsRef.current.set(proj.id, proj);
          }
        });
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [user, projects]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId]
  );

  const allFloors = useMemo(
    () => activeProject?.draft.buildings.flatMap((b) => b.floors) ?? [],
    [activeProject]
  );

  useEffect(() => {
    if (!activeProject) return;
    const floors = activeProject.draft.buildings.flatMap((b) => b.floors);
    if (floors.length > 0 && !uploadTargetFloor) {
      setUploadTargetFloor(floors[0].id);
    }
    const nodes = activeProject.nav_graph_draft.nodes;
    if (nodes.length > 0) {
      const hasAccessibleElevator = activeProject.draft.vertical_connectors.some(
        (vc) => vc.wheelchair_accessible
      );
      if (!startNodeId || !nodes.some((n) => n.id === startNodeId)) {
        const ent =
          nodes.find((n) => n.id === "nd_sp_6_ent") ??
          nodes.find((n) => n.kind === "entrance") ??
          nodes[0];
        setStartNodeId(ent.id);
      }
      if (!goalNodeId || !nodes.some((n) => n.id === goalNodeId)) {
        const multiFloorTarget =
          nodes.find((n) => n.id === "nd_sp_716") ??
          nodes.find((n) => n.floor_id !== nodes[0]?.floor_id && n.kind === "room_centroid") ??
          nodes.find((n) => n.kind === "room_centroid") ??
          nodes.find((n) => n.kind === "poi") ??
          nodes[nodes.length - 1];
        setGoalNodeId(multiFloorTarget.id);
        // On buildings without an elevator (e.g., GVP), default to stair draft preview (still labeled unverified).
        if (!hasAccessibleElevator) {
          setStepFreeOnly(false);
          setAllowUnverifiedPreview(true);
        }
      }
    }
  }, [activeProject, startNodeId, goalNodeId, uploadTargetFloor]);

  const computedRoute = useMemo(() => {
    if (!activeProject || !startNodeId || !goalNodeId || startNodeId === goalNodeId) return null;
    return computeRoute(activeProject.nav_graph_draft, startNodeId, goalNodeId, {
      stepFreeOnly,
      allowUnverified: allowUnverifiedPreview,
    });
  }, [activeProject, startNodeId, goalNodeId, stepFreeOnly, allowUnverifiedPreview]);

  const navDestinationNodes = useMemo(() => {
    if (!activeProject) return [];
    const floorOrder = new Map(
      activeProject.draft.buildings
        .flatMap((b) => b.floors)
        .map((f, i) => [f.id, i])
    );
    return activeProject.nav_graph_draft.nodes
      .filter(
        (n) =>
          Boolean(n.label) &&
          !/^nd_/i.test(n.label ?? "") &&
          n.kind !== "corridor_waypoint" &&
          n.kind !== "doorway"
      )
      .sort((a, b) => {
        const fa = floorOrder.get(a.floor_id) ?? 99;
        const fb = floorOrder.get(b.floor_id) ?? 99;
        if (fa !== fb) return fa - fb;
        return (a.label ?? a.id).localeCompare(b.label ?? b.id);
      });
  }, [activeProject]);

  const searchableDestinations = useMemo(() => {
    if (!activeProject) return [];
    const q = destSearch.trim().toLowerCase();
    const out: Array<{
      spaceId: string;
      floorId: string;
      floorLabel: string;
      name: string;
      code: string | null;
      type: string;
      tier: ReturnType<typeof getProvenanceTier>;
      navNodeId: string | null;
    }> = [];
    for (const b of activeProject.draft.buildings) {
      for (const f of b.floors) {
        for (const s of f.spaces) {
          if (s.type === "corridor" || s.type === "outdoor") continue;
          const node = activeProject.nav_graph_draft.nodes.find((n) => n.space_id === s.id);
          const hay = `${s.room_code ?? ""} ${s.name} ${s.type} ${f.floor_label}`.toLowerCase();
          if (q && !hay.includes(q)) continue;
          out.push({
            spaceId: s.id,
            floorId: f.id,
            floorLabel: f.floor_label,
            name: s.name,
            code: s.room_code ?? null,
            type: s.type,
            tier: getProvenanceTier(s.provenance),
            navNodeId: node?.id ?? null,
          });
        }
      }
    }
    return out.slice(0, 12);
  }, [activeProject, destSearch]);

  const publishBlockers = useMemo(
    () => (activeProject ? getPublishBlockers(activeProject) : []),
    [activeProject]
  );

  const updateActiveProject = (updater: (p: HospitalProject) => HospitalProject) => {
    if (!activeProject) return;
    setProjects((prev) => prev.map((p) => (p.id === activeProject.id ? updater(p) : p)));
  };

  const handleLogin = (u: AuthUser) => {
    saveStoredUser(u);
    setUser(u);
  };

  const handleLogout = () => {
    void signOutFirebase().catch(() => {});
    saveStoredUser(null);
    setUser(null);
    setProjects([]);
    setActiveProjectId(null);
  };

  const handleCreateProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !newProjName.trim()) return;
    const proj = createEmptyProject(
      user.tenant_id,
      newProjName.trim(),
      newProjAddr.trim() || "Hospital Campus",
      user.name
    );
    setProjects((prev) => [proj, ...prev]);
    setActiveProjectId(proj.id);
    setUploadTargetFloor(proj.draft.buildings[0].floors[0].id);
    setNewProjName("");
    setNewProjAddr("");
    setShowNewProj(false);
    setRoute("upload");
  };

  const handleAddFloor = () => {
    if (!activeProject || !user) return;
    updateActiveProject((p) => {
      const bld = p.draft.buildings[0];
      const sortedFloors = [...bld.floors].sort((a, b) => a.elevation_m - b.elevation_m);
      const topFloor = sortedFloors[sortedFloors.length - 1];
      const nextIdx = bld.floors.reduce((m, f) => Math.max(m, f.floor_index), -1) + 1;
      const defaultStep = topFloor?.floor_to_floor_height_m || 3.6;
      const nextElevation = topFloor ? Number((topFloor.elevation_m + defaultStep).toFixed(2)) : 0;
      const label = nextIdx === 0 ? "G" : String(nextIdx);
      const flrId = `flr_${p.id.slice(4)}_${String(nextIdx).padStart(2, "0")}`;
      const newFloor = {
        id: flrId,
        floor_index: nextIdx,
        floor_label: label,
        elevation_m: nextElevation,
        floor_to_floor_height_m: defaultStep,
        bounds_m: topFloor
          ? { ...topFloor.bounds_m }
          : { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
        transform: {
          source_units: "unknown" as const,
          scale_x: 1,
          scale_y: 1,
          rotation_deg: bld.true_north_offset_deg || 0,
          translate_x: 0,
          translate_y: 0,
          calibration_method: "uncalibrated" as const,
          calibration_verified: false,
        },
        walls: [],
        spaces: [],
        openings: [],
        pois: [],
      };
      return {
        ...p,
        updated_at: new Date().toISOString(),
        draft: {
          ...p.draft,
          buildings: [{ ...bld, floors: [...bld.floors, newFloor] }, ...p.draft.buildings.slice(1)],
        },
        history: [
          {
            id: `h_${Date.now()}`,
            timestamp: new Date().toISOString(),
            actor: user.name,
            summary: `Added Floor ${newFloor.floor_label} at auto-calculated elevation ${nextElevation.toFixed(1)} m.`,
          },
          ...p.history,
        ],
      };
    });
  };

  const handleUpdateFloorElevation = (floorId: string, elevationM: number) => {
    if (!activeProject || Number.isNaN(elevationM)) return;
    updateActiveProject((p) => {
      const bld = p.draft.buildings[0];
      const floors = bld.floors.map((f) =>
        f.id === floorId ? { ...f, elevation_m: Number(elevationM.toFixed(2)) } : f
      );
      const navNodes = p.nav_graph_draft.nodes.map((n) =>
        n.floor_id === floorId ? { ...n, z_m: Number(elevationM.toFixed(2)) } : n
      );
      const qrAnchors = p.qr_anchors_draft.anchors.map((a) =>
        a.floor_id === floorId
          ? { ...a, position: { ...a.position, z_m: Number(elevationM.toFixed(2)) } }
          : a
      );
      return {
        ...p,
        updated_at: new Date().toISOString(),
        draft: {
          ...p.draft,
          buildings: [{ ...bld, floors }, ...p.draft.buildings.slice(1)],
        },
        nav_graph_draft: { ...p.nav_graph_draft, nodes: navNodes },
        qr_anchors_draft: { ...p.qr_anchors_draft, anchors: qrAnchors },
      };
    });
  };

  const handleVerifyFloorOnSite = (floorId: string) => {
    if (!activeProject || !user || !siteSignOffConfirmed) return;
    updateActiveProject((p) => {
      const bld = p.draft.buildings[0];
      const floor = bld.floors.find((f) => f.id === floorId);
      if (!floor) return p;

      const floors = bld.floors.map((f) =>
        f.id === floorId
          ? {
              ...f,
              spaces: f.spaces.map((s) => ({
                ...s,
                accessibility: { ...s.accessibility, verified: true },
                provenance: { ...s.provenance, status: "verified" as const },
              })),
              openings: f.openings.map((o) => ({
                ...o,
                accessibility: { ...o.accessibility, verified: true },
                provenance: { ...o.provenance, status: "verified" as const },
              })),
            }
          : f
      );

      const floorNodeIds = new Set(
        p.nav_graph_draft.nodes.filter((n) => n.floor_id === floorId).map((n) => n.id)
      );
      const navNodes = p.nav_graph_draft.nodes.map((n) =>
        n.floor_id === floorId ? { ...n, verified: true } : n
      );
      const verifiedNodeIds = new Set(navNodes.filter((n) => n.verified).map((n) => n.id));
      const navEdges = p.nav_graph_draft.edges.map((e) => {
        const bothThisFloor = floorNodeIds.has(e.from_node_id) && floorNodeIds.has(e.to_node_id);
        const bothVerified = verifiedNodeIds.has(e.from_node_id) && verifiedNodeIds.has(e.to_node_id);
        return bothThisFloor || bothVerified
          ? { ...e, verified: true, accessibility: { ...e.accessibility, verified: true } }
          : e;
      });

      const verticalConnectors = p.draft.vertical_connectors.map((vc) => {
        const allStopsVerified = vc.stops.every((s) => verifiedNodeIds.has(s.nav_node_id));
        return allStopsVerified ? { ...vc, verified: true } : vc;
      });

      return {
        ...p,
        updated_at: new Date().toISOString(),
        draft: {
          ...p.draft,
          buildings: [{ ...bld, floors }, ...p.draft.buildings.slice(1)],
          vertical_connectors: verticalConnectors,
        },
        nav_graph_draft: { ...p.nav_graph_draft, nodes: navNodes, edges: navEdges },
        history: [
          {
            id: `h_${Date.now()}`,
            timestamp: new Date().toISOString(),
            actor: user.name,
            summary: `Operator confirmed physical on-site verification for Floor ${floor.floor_label} (${floor.spaces.length} spaces, ${floor.openings.length} openings).`,
          },
          ...p.history,
        ],
      };
    });
  };

  const handleVerifyAllQrAnchors = () => {
    if (!activeProject || !user) return;
    const now = new Date().toISOString();
    updateActiveProject((p) => ({
      ...p,
      updated_at: now,
      qr_anchors_draft: {
        ...p.qr_anchors_draft,
        facility_id: p.draft.facility_id,
        version_id: p.draft.version_id,
        anchors: p.qr_anchors_draft.anchors.map((a) => ({
          ...a,
          verified: true,
          last_verified_at: now,
          qr_payload: {
            ...a.qr_payload,
            fac: p.draft.facility_id,
            ver: p.draft.version_id,
            qra: a.id,
          },
        })),
      },
      history: [
        {
          id: `h_${Date.now()}`,
          timestamp: now,
          actor: user.name,
          summary: `Verified all ${p.qr_anchors_draft.anchors.length} QR anchors.`,
        },
        ...p.history,
      ],
    }));
  };

  const handleToggleQrVerified = (anchorId: string) => {
    if (!activeProject || !user) return;
    const now = new Date().toISOString();
    updateActiveProject((p) => ({
      ...p,
      updated_at: now,
      qr_anchors_draft: {
        ...p.qr_anchors_draft,
        anchors: p.qr_anchors_draft.anchors.map((a) =>
          a.id === anchorId
            ? { ...a, verified: !a.verified, last_verified_at: !a.verified ? now : null }
            : a
        ),
      },
      history: [
        {
          id: `h_${Date.now()}`,
          timestamp: now,
          actor: user.name,
          summary: `Toggled physical verification status for QR anchor ${anchorId}.`,
        },
        ...p.history,
      ],
    }));
  };

  const handleRegenerateQrAnchors = () => {
    if (!activeProject || !user) return;
    updateActiveProject((p) => {
      const bld = p.draft.buildings[0];
      const existingByFloor = new Map(p.qr_anchors_draft.anchors.map((a) => [a.floor_id, a]));
      const anchors = bld.floors.map((f, idx) => {
        const existing = existingByFloor.get(f.id);
        const floorNode =
          (existing ? p.nav_graph_draft.nodes.find((n) => n.id === existing.nav_node_id) : undefined) ??
          p.nav_graph_draft.nodes.find((n) => n.floor_id === f.id && n.kind === "entrance") ??
          p.nav_graph_draft.nodes.find((n) => n.floor_id === f.id);
        const cx = floorNode?.x ?? Number(((f.bounds_m.min_x + f.bounds_m.max_x) / 2).toFixed(2));
        const cy = floorNode?.y ?? Number(((f.bounds_m.min_y + f.bounds_m.max_y) / 2).toFixed(2));
        const tag = f.floor_label.replace(/[^a-zA-Z0-9]/g, "").toUpperCase() || String(idx);
        // Preserve canonical anchor IDs/short codes across regenerations so printed stickers never break.
        const shortCode = existing?.short_code ?? `${p.id.slice(4, 7).toUpperCase()}-${tag}-QR`;
        const qraId = existing?.id ?? `qra_${p.id.slice(4)}_${tag.toLowerCase()}`;
        return {
          id: qraId,
          short_code: shortCode,
          building_id: bld.id,
          floor_id: f.id,
          nav_node_id: floorNode?.id ?? `nd_${f.id}_spine`,
          position: { x: cx, y: cy, z_m: f.elevation_m },
          mount_height_m: existing?.mount_height_m ?? 1.4,
          facing_heading_deg: existing?.facing_heading_deg ?? 0,
          qr_url: `${window.location.origin}/?visit=1&fac=${encodeURIComponent(p.id)}&anchor=${encodeURIComponent(shortCode)}`,
          qr_payload: { v: 1 as const, fac: p.id, ver: p.draft.version_id, qra: qraId },
          verified: existing?.verified ?? false,
          last_verified_at: existing?.last_verified_at ?? null,
        };
      });
      return {
        ...p,
        updated_at: new Date().toISOString(),
        qr_anchors_draft: {
          schema_version: p.qr_anchors_draft.schema_version,
          facility_id: p.id,
          version_id: p.draft.version_id,
          anchors,
        },
        history: [
          {
            id: `h_${Date.now()}`,
            timestamp: new Date().toISOString(),
            actor: user.name,
            summary: `Regenerated ${anchors.length} project-linked QR anchor(s) for ${p.name} (draft, pending physical scan).`,
          },
          ...p.history,
        ],
      };
    });
  };

  const handleRemoveFloor = (floorId: string) => {
    if (!activeProject || !user) return;
    const bld = activeProject.draft.buildings[0];
    if (!bld || bld.floors.length <= 1) return;
    const target = bld.floors.find((f) => f.id === floorId);
    if (!target) return;

    const remaining = bld.floors.filter((f) => f.id !== floorId);
    updateActiveProject((p) => {
      const removedNodeIds = new Set(
        p.nav_graph_draft.nodes.filter((n) => n.floor_id === floorId).map((n) => n.id)
      );
      return {
        ...p,
        updated_at: new Date().toISOString(),
        draft: {
          ...p.draft,
          buildings: [
            { ...p.draft.buildings[0], floors: p.draft.buildings[0].floors.filter((f) => f.id !== floorId) },
            ...p.draft.buildings.slice(1),
          ],
          verification_issues: p.draft.verification_issues.filter((i) => i.floor_id !== floorId),
          vertical_connectors: p.draft.vertical_connectors
            .map((vc) => ({ ...vc, stops: vc.stops.filter((s) => s.floor_id !== floorId) }))
            .filter((vc) => vc.stops.length >= 2),
        },
        nav_graph_draft: {
          ...p.nav_graph_draft,
          nodes: p.nav_graph_draft.nodes.filter((n) => n.floor_id !== floorId),
          edges: p.nav_graph_draft.edges.filter(
            (e) => !removedNodeIds.has(e.from_node_id) && !removedNodeIds.has(e.to_node_id)
          ),
        },
        qr_anchors_draft: {
          ...p.qr_anchors_draft,
          anchors: p.qr_anchors_draft.anchors.filter((a) => a.floor_id !== floorId),
        },
        jobs: p.jobs.filter((j) => j.floor_id !== floorId),
        history: [
          { id: `h_${Date.now()}`, timestamp: new Date().toISOString(), actor: user.name, summary: `Removed floor ${target.floor_label}.` },
          ...p.history,
        ],
      };
    });

    if (uploadTargetFloor === floorId) setUploadTargetFloor(remaining[0]?.id ?? "");
    if (activeFloorId === floorId) setActiveFloorId("all");
  };

  const handleDeleteJob = (jobId: string) => {
    if (!activeProject || !user) return;
    const target = activeProject.jobs.find((j) => j.job_id === jobId);
    updateActiveProject((p) => ({
      ...p,
      updated_at: new Date().toISOString(),
      jobs: p.jobs.filter((j) => j.job_id !== jobId),
      history: target
        ? [
            {
              id: `h_${Date.now()}`,
              timestamp: new Date().toISOString(),
              actor: user.name,
              summary: `Deleted processing job for ${target.filename}.`,
            },
            ...p.history,
          ]
        : p.history,
    }));
    setJobPendingDelete(null);
  };

  const appendJobTransition = (
    jobId: string,
    toState: JobState,
    progressPct: number,
    message: string,
    patch: Partial<ProcessingJob> = {}
  ) => {
    const now = new Date().toISOString();
    updateActiveProject((p) => ({
      ...p,
      jobs: p.jobs.map((j) => {
        if (j.job_id !== jobId) return j;
        if (!canTransition(j.state, toState) && j.state !== toState) return j;
        return {
          ...j,
          ...patch,
          state: toState,
          stage: STATE_TO_STAGE[toState],
          progress_pct: progressPct,
          updated_at: now,
          completed_at: toState === "completed" ? now : j.completed_at,
          logs: [...j.logs, { timestamp: now, message }],
        };
      }),
    }));
  };

  const handleFileUpload = async (file: File) => {
    if (!activeProject || !user) return;
    setUploadError(null);
    const targetFloor =
      allFloors.find((f) => f.id === uploadTargetFloor) ?? allFloors[0];
    if (!targetFloor) return;

    // Enforce size limit BEFORE reading the full file into memory.
    if (file.size <= 0) {
      setUploadError("Uploaded file is empty (0 bytes).");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError(`File exceeds the ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB portal limit.`);
      return;
    }

    const now = new Date().toISOString();
    const buf = await file.arrayBuffer();
    const sha = await sha256HexBrowser(buf);
    const previewText =
      file.name.toLowerCase().endsWith(".svg")
        ? new TextDecoder().decode(buf)
        : undefined;

    const validation = validateUploadedFileMeta(file.name, file.size, previewText);
    const jobId = `job_${Date.now().toString(36)}`;
    const sourceId = `src_${Date.now().toString(36)}`;

    const initialJob: ProcessingJob = {
      job_id: jobId,
      tenant_id: activeProject.tenant_id,
      facility_id: activeProject.id,
      floor_id: targetFloor.id,
      source_id: sourceId,
      filename: file.name,
      size_bytes: file.size,
      sha256: sha,
      detected_format: validation.detectedFormat,
      adapter_id: validation.detectedFormat ? ADAPTER_BY_FORMAT[validation.detectedFormat] : null,
      state: "uploaded",
      stage: "upload",
      progress_pct: 0,
      attempt: 1,
      max_attempts: 3,
      created_at: now,
      updated_at: now,
      completed_at: null,
      error: null,
      logs: [{ timestamp: now, message: `Uploaded ${file.name} (${file.size} bytes), sha256=${sha.slice(0, 12)}...` }],
    };

    updateActiveProject((p) => ({
      ...p,
      jobs: [initialJob, ...p.jobs],
      history: [
        { id: `h_${Date.now()}`, timestamp: now, actor: user.name, summary: `Uploaded ${file.name} for Floor ${targetFloor.floor_label}.` },
        ...p.history,
      ],
    }));
    setRoute("jobs");

    appendJobTransition(jobId, "validating", 10, "Running file validation and SHA-256 checksum.");
    if (!validation.ok || !validation.detectedFormat) {
      setUploadError(validation.error?.message ?? "File validation failed.");
      appendJobTransition(
        jobId,
        "validation_failed",
        10,
        validation.error?.message ?? "Validation failed.",
        { error: validation.error }
      );
      return;
    }

    appendJobTransition(
      jobId,
      "queued",
      20,
      WORKER_API_URL
        ? `Submitting to configured worker (${WORKER_API_URL}).`
        : "Checking geometry worker configuration."
    );

    if (!WORKER_API_URL) {
      const msg =
        "Geometry worker URL (VITE_WORKER_API_URL) is not configured. Source preserved; no authoritative model was generated.";
      setUploadError(msg);
      appendJobTransition(jobId, "failed_retryable", 20, msg, {
        error: { code: "WORKER_UNAVAILABLE", message: msg, retryable: true, stage: "queue" },
      });
      return;
    }

    try {
      const form = new FormData();
      form.append("file", file);
      form.append("facility_id", activeProject.id);
      form.append("building_id", activeProject.draft.buildings[0].id);
      form.append("floor_id", targetFloor.id);
      form.append("floor_index", String(targetFloor.floor_index));
      form.append("floor_label", targetFloor.floor_label);
      form.append("source_id", sourceId);

      appendJobTransition(jobId, "parsing", 45, "Worker parsing and validating geometry.");
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
      const resp = await fetch(`${WORKER_API_URL}/api/v1/process-floorplan`, {
        method: "POST",
        body: form,
        signal: controller.signal,
      }).finally(() => window.clearTimeout(timeoutId));

      if (!resp.ok) {
        const retryable = resp.status >= 500 || resp.status === 429;
        let detail = `Worker rejected upload (HTTP ${resp.status}).`;
        try {
          const errBody = await resp.json();
          if (errBody?.detail?.message) detail = String(errBody.detail.message);
          else if (typeof errBody?.detail === "string") detail = errBody.detail;
        } catch {
          // Keep HTTP status message.
        }
        appendJobTransition(jobId, retryable ? "failed_retryable" : "failed_terminal", 45, detail, {
          error: { code: `HTTP_${resp.status}`, message: detail, retryable, stage: "parse" },
        });
        return;
      }

      const data = await resp.json();
      if (!data?.floor_draft || !data?.nav_graph_draft || data.sha256 !== sha) {
        const msg = data?.sha256 !== sha
          ? "Checksum mismatch between uploaded file and worker response."
          : "Worker returned an incomplete processing result.";
        appendJobTransition(jobId, "failed_terminal", 45, msg, {
          error: { code: "INVALID_WORKER_RESPONSE", message: msg, retryable: false, stage: "model" },
        });
        return;
      }

      appendJobTransition(jobId, "extracting_geometry", 75, "Applying verified draft geometry.");
      appendJobTransition(jobId, "generating_model", 90, "Updating draft facility model (published bundles untouched).");

      const floorDraft = data.floor_draft as typeof targetFloor;
      const navGraphDraft = data.nav_graph_draft as typeof activeProject.nav_graph_draft;
      const issuesDraft = (data.verification_issues ?? []) as typeof activeProject.draft.verification_issues;

      updateActiveProject((p) => {
        const updatedFloors = p.draft.buildings[0].floors.map((f) =>
          f.id === targetFloor.id ? floorDraft : f
        );
        const remainingIssues = p.draft.verification_issues.filter(
          (iss) => iss.floor_id !== targetFloor.id
        );
        return {
          ...p,
          updated_at: new Date().toISOString(),
          draft: {
            ...p.draft,
            provenance_sources: [
              ...p.draft.provenance_sources,
              {
                source_id: sourceId,
                filename: file.name,
                format: validation.detectedFormat!,
                sha256: sha,
                uploaded_at: now,
              },
            ],
            buildings: [
              { ...p.draft.buildings[0], floors: updatedFloors },
              ...p.draft.buildings.slice(1),
            ],
            verification_issues: [...remainingIssues, ...issuesDraft],
          },
          nav_graph_draft: {
            ...p.nav_graph_draft,
            nodes: [
              ...p.nav_graph_draft.nodes.filter((n) => n.floor_id !== targetFloor.id),
              ...navGraphDraft.nodes,
            ],
            edges: [
              ...p.nav_graph_draft.edges.filter(
                (e) =>
                  !p.nav_graph_draft.nodes.some(
                    (n) => (n.id === e.from_node_id || n.id === e.to_node_id) && n.floor_id === targetFloor.id
                  )
              ),
              ...navGraphDraft.edges,
            ],
          },
        };
      });

      appendJobTransition(
        jobId,
        "completed",
        100,
        `Worker (${data.adapter_id}): ${floorDraft.walls.length} walls, ${floorDraft.spaces.length} spaces, ${issuesDraft.length} issue(s) flagged.`,
        { adapter_id: String(data.adapter_id ?? "") }
      );
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "AbortError"
          ? "Worker request timed out after 35s."
          : err instanceof Error
            ? `Worker unreachable: ${err.message}`
            : "Worker request failed.";
      appendJobTransition(jobId, "failed_retryable", 20, msg, {
        error: { code: "WORKER_ERROR", message: msg, retryable: true, stage: "parse" },
      });
      setUploadError(`${msg} (Worker: ${WORKER_API_URL})`);
    }
  };

  const handleUpdateSpace = (
    floorId: string,
    spaceId: string,
    patch: {
      name?: string;
      wheelchair_accessible?: boolean;
      stretcher_accessible?: boolean;
      verified?: boolean;
    }
  ) => {
    if (!activeProject || !user) return;
    updateActiveProject((p) => {
      const floors = p.draft.buildings[0].floors.map((f) => {
        if (f.id !== floorId) return f;
        const targetSpace = f.spaces.find((s) => s.id === spaceId);
        const openings =
          patch.wheelchair_accessible !== undefined ||
          patch.stretcher_accessible !== undefined ||
          patch.verified !== undefined
            ? f.openings.map((opn) =>
                opn.connects_space_ids.includes(spaceId) || (targetSpace && opn.id.includes(spaceId))
                  ? {
                      ...opn,
                      accessibility: {
                        wheelchair_accessible:
                          patch.wheelchair_accessible ?? opn.accessibility.wheelchair_accessible,
                        stretcher_accessible:
                          patch.stretcher_accessible ?? opn.accessibility.stretcher_accessible,
                        verified: patch.verified ?? opn.accessibility.verified,
                      },
                    }
                  : opn
              )
            : f.openings;
        return {
          ...f,
          openings,
          spaces: f.spaces.map((s) =>
            s.id === spaceId
              ? {
                  ...s,
                  name: patch.name !== undefined ? patch.name : s.name,
                  accessibility: {
                    wheelchair_accessible:
                      patch.wheelchair_accessible ?? s.accessibility.wheelchair_accessible,
                    stretcher_accessible:
                      patch.stretcher_accessible ?? s.accessibility.stretcher_accessible,
                    verified: patch.verified ?? s.accessibility.verified,
                  },
                  provenance:
                    patch.verified !== undefined
                      ? { ...s.provenance, status: patch.verified ? ("verified" as const) : ("unverified" as const) }
                      : s.provenance,
                }
              : s
          ),
        };
      });
      const updatedNodes =
        patch.verified !== undefined
          ? p.nav_graph_draft.nodes.map((n) =>
              n.space_id === spaceId ? { ...n, verified: patch.verified! } : n
            )
          : p.nav_graph_draft.nodes;
      const remaining =
        patch.verified === true
          ? p.draft.verification_issues.filter(
              (i) => !(i.entity_ref.kind === "space" && i.entity_ref.id === spaceId)
            )
          : p.draft.verification_issues;
      return {
        ...p,
        updated_at: new Date().toISOString(),
        draft: {
          ...p.draft,
          buildings: [{ ...p.draft.buildings[0], floors }, ...p.draft.buildings.slice(1)],
          verification_issues: remaining,
        },
        nav_graph_draft: { ...p.nav_graph_draft, nodes: updatedNodes },
      };
    });
  };

  const handleToggleSpaceVerified = (floorId: string, spaceId: string) => {
    if (!activeProject) return;
    const sp = activeProject.draft.buildings[0].floors
      .find((f) => f.id === floorId)
      ?.spaces.find((s) => s.id === spaceId);
    if (!sp) return;
    const nextVerified = !sp.accessibility.verified;
    handleUpdateSpace(floorId, spaceId, {
      verified: nextVerified,
      wheelchair_accessible: nextVerified ? true : sp.accessibility.wheelchair_accessible,
      stretcher_accessible: nextVerified ? true : sp.accessibility.stretcher_accessible,
    });
  };

  // Issues may NEVER be silently dismissed — only re-validated against real underlying state.
  const handleResolveIssue = (issueId: string) => {
    if (!activeProject || !user) return;
    const iss = activeProject.draft.verification_issues.find((i) => i.id === issueId);
    if (!iss) return;
    if (iss.severity === "blocking") {
      setPublishMessage(
        `Cannot dismiss blocking issue [${iss.code}]: fix the underlying geometry, scale, doorway, or accessibility defect first.`
      );
      return;
    }
    updateActiveProject((p) => ({
      ...p,
      history: [
        { id: `h_${Date.now()}`, timestamp: new Date().toISOString(), actor: user.name, summary: `Acknowledged warning ${issueId} (condition preserved).` },
        ...p.history,
      ],
    }));
  };

  const handlePublish = async () => {
    if (!activeProject || !user) return;
    setPublishMessage(null);
    const nextVersionId = `ver_${String(activeProject.published.length + 1).padStart(4, "0")}`;
    try {
      const res = await callServerPublishBundle({
        tenantId: user.tenant_id,
        projectId: activeProject.id,
        versionId: nextVersionId,
      });
      updateActiveProject((p) => ({
        ...p,
        history: [
          {
            id: `h_${Date.now()}`,
            timestamp: res.publishedAt,
            actor: user.name,
            summary: `Server published immutable bundle ${res.versionId} (sha256: ${res.facilitySha256.slice(0, 12)}…).`,
          },
          ...p.history,
        ],
      }));
      setPublishMessage(`Published ${res.versionId} via server (sha256: ${res.facilitySha256.slice(0, 16)}…).`);
    } catch {
      // Cloud Function not deployed yet — fall back to validated local studio snapshot
      try {
        const snap = await publishProjectSnapshot(activeProject, user.name);
        updateActiveProject((p) => ({
          ...p,
          published: [...p.published, snap],
          history: [
            {
              id: `h_${Date.now()}`,
              timestamp: snap.published_at,
              actor: user.name,
              summary: `Published local studio snapshot ${snap.version_id} (sha256: ${snap.manifest.files.facility.sha256.slice(0, 12)}…).`,
            },
            ...p.history,
          ],
        }));
        setPublishMessage(
          `Published studio snapshot ${snap.version_id} locally (deploy Cloud Function for server sync).`
        );
      } catch (localErr) {
        setPublishMessage(
          localErr instanceof Error ? localErr.message : "Publish failed."
        );
      }
    }
  };

  if (visitorTarget) {
    const exitVisitor = () => {
      setVisitorTarget(null);
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.search = "";
        window.history.replaceState({}, "", url.toString());
      }
    };

    // Resolve requested facility from:
    // 1) signed-in tenant state, 2) local browser storage, or 3) built-in GVP / CityGen campus bundles
    // so mobile QR scans on unauthenticated visitor phones load the real 3-floor building instead of failing or showing an empty slab.
    const requestedFac = visitorTarget.facilityId.trim();
    const anchorUpper = (visitorTarget.anchorCode ?? "").trim().toUpperCase();
    const findInLocalStorage = (facId: string): HospitalProject | null => {
      if (!facId || typeof window === "undefined") return null;
      try {
        const raw = localStorage.getItem("carepath_portal_projects_v1");
        const all = raw ? (JSON.parse(raw) as HospitalProject[]) : [];
        const hit = all.find((p) => p.id === facId);
        return hit ? upgradeLegacyGvpProject(hit).project : null;
      } catch {
        return null;
      }
    };

    let matched: HospitalProject | null =
      (requestedFac ? projects.find((p) => p.id === requestedFac) ?? findInLocalStorage(requestedFac) : null) ??
      null;
    let isPublicCampusBundle = false;

    if (!matched) {
      if (
        requestedFac === "fac_bsr_block" ||
        requestedFac === "proj_bsr_block" ||
        (!requestedFac && (anchorUpper.startsWith("GVP-") || anchorUpper.startsWith("BSR-") || !anchorUpper))
      ) {
        matched = upgradeLegacyGvpProject(
          createCollegeBuildingProject("public_visitor", "Visitor")
        ).project;
        isPublicCampusBundle = true;
      } else if (
        requestedFac === "fac_citygen_01" ||
        (!requestedFac && anchorUpper.startsWith("MB-"))
      ) {
        matched = createDemoHospitalProject("public_visitor", "Visitor");
        isPublicCampusBundle = true;
      }
    }

    const latestSnap = matched ? matched.published[matched.published.length - 1] ?? null : null;
    const canPreviewDraft =
      Boolean(user && matched && user.tenant_id === matched.tenant_id) || isPublicCampusBundle;

    if (!matched || (!latestSnap && !canPreviewDraft)) {
      return (
        <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "#EDF2F7" }}>
          <div className="card" style={{ maxWidth: 460, width: "100%", textAlign: "center", padding: 28, display: "flex", flexDirection: "column", gap: 12 }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>
              {!matched ? "Facility Not Found" : "Facility Not Published"}
            </h1>
            <div style={{ fontSize: 13.5, color: "var(--text-subtle)" }}>
              {!matched
                ? `No approved facility matches ID '${visitorTarget.facilityId}'. CarePath will never substitute another building.`
                : `'${matched.name}' does not have an approved published bundle yet. Internal drafts are strictly hidden from public visitors.`}
            </div>
            {user && (
              <button type="button" className="btn btn-primary btn-sm" style={{ alignSelf: "center" }} onClick={exitVisitor}>
                Return to Studio
              </button>
            )}
          </div>
        </div>
      );
    }

    const isStudioOwner = Boolean(user && matched && user.tenant_id === matched.tenant_id);
    const anchorNeedle = visitorTarget.anchorCode?.trim().toLowerCase() ?? "";
    const inPublished =
      !anchorNeedle ||
      Boolean(
        latestSnap?.qr_anchors.anchors.some(
          (a) => a.short_code.toLowerCase() === anchorNeedle || a.id.toLowerCase() === anchorNeedle
        )
      );
    const inDraft =
      Boolean(anchorNeedle) &&
      Boolean(
        matched?.qr_anchors_draft.anchors.some(
          (a) => a.short_code.toLowerCase() === anchorNeedle || a.id.toLowerCase() === anchorNeedle
        )
      );
    const usingDraftForOwnerAnchor = Boolean(isStudioOwner && latestSnap && !inPublished && inDraft);
    const activeSnap = usingDraftForOwnerAnchor ? null : latestSnap;
    const usingDraftPreview = !activeSnap && canPreviewDraft;
    return (
      <>
        {usingDraftPreview && (
          <div
            style={{
              background: "#b45309",
              color: "#fff",
              textAlign: "center",
              padding: "6px 12px",
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: "0.02em",
            }}
          >
            {usingDraftForOwnerAnchor
              ? "DRAFT QR PREVIEW — Publish a new version to activate these regenerated QR codes for public visitors"
              : isPublicCampusBundle
                ? "CAMPUS DIGITAL TWIN PREVIEW — Physical Door & Scale Sign-Off Pending"
                : "INTERNAL DRAFT — NOT PUBLISHED (Authenticated Studio Preview Only)"}
          </div>
        )}
        <ErrorBoundary fallbackTitle="Visitor Map Unavailable" fallbackMessage="The 2.5D visitor map failed to render on this device.">
          <VisitorTrackingView
            facility={activeSnap ? activeSnap.facility : matched.draft}
            navGraph={activeSnap ? activeSnap.nav_graph : matched.nav_graph_draft}
            qrAnchors={activeSnap ? activeSnap.qr_anchors : matched.qr_anchors_draft}
            initialAnchorCode={visitorTarget.anchorCode}
            isStudioPreview={usingDraftPreview || isStudioOwner}
            onExit={user ? exitVisitor : undefined}
          />
        </ErrorBoundary>
      </>
    );
  }

  if (!authReady) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--text-subtle)" }}>
        Verifying session…
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onAuthenticate={handleLogin}
        onOpenVisitor={() => {
          setVisitorTarget({ facilityId: "fac_bsr_block", anchorCode: "GVP-G-ENT" });
          if (typeof window !== "undefined") {
            const url = new URL(window.location.href);
            url.searchParams.set("visit", "1");
            url.searchParams.set("fac", "fac_bsr_block");
            url.searchParams.set("anchor", "GVP-G-ENT");
            window.history.pushState({}, "", url.toString());
          }
        }}
      />
    );
  }

  const editorFloor =
    allFloors.find((f) => f.id === activeFloorId) ?? allFloors[0] ?? null;
  const selectedSpace =
    editorFloor?.spaces.find((s) => s.id === selectedSpaceId) ?? null;

  const blockingCount =
    activeProject?.draft.verification_issues.filter((i) => i.severity === "blocking").length ?? 0;

  return (
    <div className="app-shell">
      <div className="auth-ambient" aria-hidden="true">
        <div className="auth-orb orb-mint" />
        <div className="auth-orb orb-peach" />
        <div className="auth-torus" />
      </div>
      {/* Sidebar */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">C</div>
          <div>
            <div className="brand-title">CarePath Portal</div>
            <div className="brand-sub">{user.hospital_name}</div>
          </div>
        </div>

        <div>
          <div className="nav-section-label">Workflow</div>
          <nav className="nav-list">
            <button className={`nav-btn ${route === "dashboard" ? "active" : ""}`} onClick={() => setRoute("dashboard")}>
              <LayoutDashboard size={16} /> Dashboard
            </button>
            <button className={`nav-btn ${route === "upload" ? "active" : ""}`} onClick={() => setRoute("upload")} disabled={!activeProject}>
              <FileUp size={16} /> Floors &amp; Upload
            </button>
            <button className={`nav-btn ${route === "jobs" ? "active" : ""}`} onClick={() => setRoute("jobs")} disabled={!activeProject}>
              <Activity size={16} /> Processing Jobs
              {activeProject && activeProject.jobs.length > 0 && (
                <span className="nav-badge pill-neutral">{activeProject.jobs.length}</span>
              )}
            </button>
            <button className={`nav-btn ${route === "editor" ? "active" : ""}`} onClick={() => setRoute("editor")} disabled={!activeProject}>
              <MapIcon size={16} /> 2D Editor &amp; QA
              {blockingCount > 0 && (
                <span className="nav-badge pill-danger">{blockingCount}</span>
              )}
            </button>
            <button className={`nav-btn ${route === "viewer" ? "active" : ""}`} onClick={() => setRoute("viewer")} disabled={!activeProject}>
              <Box size={16} /> 2.5D Viewer
            </button>
            <button className={`nav-btn ${route === "publish" ? "active" : ""}`} onClick={() => setRoute("publish")} disabled={!activeProject}>
              <Rocket size={16} /> Review &amp; Publish
            </button>
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="user-chip">
            <div style={{ fontWeight: 600 }}>{user.name}</div>
            <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>{user.tenant_id}</div>
          </div>
          <button className="btn btn-sm" onClick={handleLogout} style={{ width: "100%" }}>
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="main-area">
        <header className="topbar">
          <div>
            <div className="topbar-title">
              {route === "dashboard" && "Hospital Projects"}
              {route === "upload" && "Floors & Floor-Plan Upload"}
              {route === "jobs" && "Processing Pipeline Jobs"}
              {route === "editor" && "2D Geometry Validation & Correction"}
              {route === "viewer" && "Interactive 2.5D Hospital Viewer"}
              {route === "publish" && "Review, QR Anchors & Publish"}
            </div>
            <div className="topbar-sub">
              {activeProject ? `${activeProject.name} · ${activeProject.draft.version_id} (${activeProject.draft.status})` : "Select or create a hospital project"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {activeProject && (
              <span className={`pill ${blockingCount > 0 ? "pill-danger" : "pill-success"}`}>
                {blockingCount > 0 ? `${blockingCount} blocking issue(s)` : "Publish gate ready"}
              </span>
            )}
            {isGvpAccount(user) && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                if (!user) return;
                const existing = projects.find((p) => p.id === "fac_bsr_block");
                if (existing) {
                  setActiveProjectId(existing.id);
                  setActiveFloorId("all");
                  setStartNodeId("nd_sp_6_ent");
                  setGoalNodeId("nd_sp_716");
                  setStepFreeOnly(false);
                  setAllowUnverifiedPreview(true);
                  setRoute("viewer");
                  return;
                }
                const college = createCollegeBuildingProject(user.tenant_id, user.name);
                setProjects((prev) => [college, ...prev]);
                setActiveProjectId(college.id);
                setUploadTargetFloor(college.draft.buildings[0].floors[0].id);
                setActiveFloorId("all");
                setStartNodeId("nd_sp_6_ent");
                setGoalNodeId("nd_sp_716");
                setStepFreeOnly(false);
                setAllowUnverifiedPreview(true);
                setRoute("viewer");
              }}
              title="Open Prof B. Sarwasware Rao Block (Floors 6, 7 & 8 from photographed signboards)"
            >
              <Layers size={14} /> College Building (3 Floors)
            </button>
            )}
            <button className="btn btn-primary btn-sm" onClick={() => setShowNewProj(true)}>
              <Plus size={14} /> New Project
            </button>
          </div>
        </header>

        <main className="content" ref={contentScrollRef}>
          <div ref={contentInnerRef}>
          {syncError && (
            <div className="notice notice-warning" style={{ marginBottom: 14 }}>
              {syncError}
            </div>
          )}
          {/* New Project Form */}
          {showNewProj && (
            <form className="card" onSubmit={handleCreateProject} style={{ marginBottom: 20, maxWidth: 560 }}>
              <h3 style={{ margin: "0 0 12px" }}>Create Hospital Project</h3>
              <div className="grid-2">
                <div className="field">
                  <label>Hospital Name</label>
                  <input className="input" value={newProjName} onChange={(e) => setNewProjName(e.target.value)} placeholder="Metro Heart Institute" required />
                </div>
                <div className="field">
                  <label>Address / Campus</label>
                  <input className="input" value={newProjAddr} onChange={(e) => setNewProjAddr(e.target.value)} placeholder="Main Campus" />
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button type="submit" className="btn btn-primary btn-sm">Create Project</button>
                <button type="button" className="btn btn-sm" onClick={() => setShowNewProj(false)}>Cancel</button>
              </div>
            </form>
          )}

          {/* DASHBOARD */}
          {route === "dashboard" && activeProject && (
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              <div className="grid-4">
                <div className="card kpi">
                  <div className="kpi-label">Floors</div>
                  <div className="kpi-value">{allFloors.length}</div>
                </div>
                <div className="card kpi">
                  <div className="kpi-label">Rooms &amp; Spaces</div>
                  <div className="kpi-value">{allFloors.reduce((s, f) => s + f.spaces.length, 0)}</div>
                </div>
                <div className="card kpi">
                  <div className="kpi-label">Verified QR Anchors</div>
                  <div className="kpi-value">{activeProject.qr_anchors_draft.anchors.filter((a) => a.verified).length}</div>
                </div>
                <div className="card kpi">
                  <div className="kpi-label">Published Versions</div>
                  <div className="kpi-value">{activeProject.published.length}</div>
                </div>
              </div>

              <div className="card">
                <h3 style={{ margin: "0 0 12px" }}>Your Projects</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Hospital</th>
                      <th>Floors</th>
                      <th>Jobs</th>
                      <th>Status</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <strong>{p.name}</strong>
                          <div style={{ fontSize: 12, color: "var(--text-subtle)" }}>{p.address}</div>
                        </td>
                        <td>{p.draft.buildings.flatMap((b) => b.floors).length}</td>
                        <td>{p.jobs.length}</td>
                        <td>
                          <span className={`pill ${p.published.length > 0 ? "pill-success" : "pill-warning"}`}>
                            {p.published.length > 0 ? `Published (${p.published[0].version_id})` : "Draft"}
                          </span>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button className="btn btn-sm" onClick={() => { setActiveProjectId(p.id); setRoute("viewer"); }}>
                            Open 2.5D
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {getMissingGvpFloors(activeProject).length > 0 && (
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 12, color: "var(--text-subtle)", fontWeight: 600 }}>
                      Saved Blueprint Vault:
                    </span>
                    {getMissingGvpFloors(activeProject).map((asset) => (
                      <button
                        key={asset.floorId}
                        type="button"
                        className="btn btn-sm"
                        title={asset.assetPath}
                        onClick={() =>
                          updateActiveProject((p) => restoreGvpFloorFromVault(p, asset.floorId, user.name))
                        }
                      >
                        <RotateCcw size={13} /> Restore Floor {asset.floorLabel} ({asset.series})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="card">
                <h3 style={{ margin: "0 0 12px" }}>Recent Project History</h3>
                {activeProject.history.slice(0, 6).map((h) => (
                  <div key={h.id} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid var(--border)", fontSize: 13 }}>
                    <span><strong>{h.actor}</strong> · {h.summary}</span>
                    <span className="mono" style={{ color: "var(--text-subtle)" }}>{new Date(h.timestamp).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* UPLOAD & FLOORS */}
          {route === "upload" && activeProject && (
            <div className="grid-2">
              <div className="card">
                <h3 style={{ margin: "0 0 12px" }}>Upload Floor Plan</h3>
                <div className="field">
                  <label>Target Floor</label>
                  <select className="select" value={uploadTargetFloor} onChange={(e) => setUploadTargetFloor(e.target.value)}>
                    {allFloors.map((f) => (
                      <option key={f.id} value={f.id}>Floor {f.floor_label} ({f.id})</option>
                    ))}
                  </select>
                </div>

                <div
                  className={`dropzone ${dragOver ? "dragover" : ""}`}
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    const file = e.dataTransfer.files[0];
                    if (file) void handleFileUpload(file);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileUp size={32} color="#0f766e" style={{ marginBottom: 8 }} />
                  <div style={{ fontWeight: 600 }}>Drop DXF, SVG, PDF, PNG, or JPG here</div>
                  <div style={{ fontSize: 12, color: "var(--text-subtle)", marginTop: 4 }}>
                    Max 50 MB · Client-side SVG &amp; ASCII DXF parsing built in · .dwg rejected in v1
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".dxf,.svg,.pdf,.png,.jpg,.jpeg,.dwg"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleFileUpload(f);
                    }}
                  />
                </div>
                {uploadError && <div className="notice notice-danger" style={{ marginTop: 12 }}>{uploadError}</div>}
              </div>

              <div className="card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
                  <h3 style={{ margin: 0 }}>Managed Floors</h3>
                  <button className="btn btn-sm" onClick={handleAddFloor}><Plus size={14} /> Add Floor</button>
                </div>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Label</th>
                      <th>Elevation</th>
                      <th>Walls</th>
                      <th>Spaces</th>
                      <th style={{ textAlign: "right" }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allFloors.map((f) => (
                      <tr key={f.id}>
                        <td><strong>Floor {f.floor_label}</strong><div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>{f.id}</div></td>
                        <td>
                          <input
                            type="number"
                            step="0.1"
                            className="input mono"
                            style={{ width: 88, height: 30, padding: "2px 8px", fontSize: 12 }}
                            value={f.elevation_m}
                            onChange={(e) => handleUpdateFloorElevation(f.id, Number(e.target.value))}
                            title="Editable floor elevation in meters (auto-calculated when adding floors)"
                          />{" "}
                          <span style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>m</span>
                        </td>
                        <td>{f.walls.length}</td>
                        <td>{f.spaces.length}</td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={allFloors.length <= 1}
                            title={allFloors.length <= 1 ? "At least one floor is required" : `Remove Floor ${f.floor_label}`}
                            onClick={() => handleRemoveFloor(f.id)}
                          >
                            <Trash2 size={13} /> Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {getMissingGvpFloors(activeProject).length > 0 && (
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                    <span style={{ fontSize: 12, color: "var(--text-subtle)", fontWeight: 600 }}>
                      Saved Blueprint Vault:
                    </span>
                    {getMissingGvpFloors(activeProject).map((asset) => (
                      <button
                        key={asset.floorId}
                        type="button"
                        className="btn btn-sm"
                        title={asset.assetPath}
                        onClick={() =>
                          updateActiveProject((p) => restoreGvpFloorFromVault(p, asset.floorId, user.name))
                        }
                      >
                        <RotateCcw size={13} /> Restore Floor {asset.floorLabel} ({asset.series})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* PROCESSING JOBS */}
          {route === "jobs" && activeProject && (
            <div className="card">
              <h3 style={{ margin: "0 0 12px" }}>Ingestion &amp; Processing Jobs</h3>
              <table className="table">
                <thead>
                  <tr>
                    <th>File</th>
                    <th>Adapter</th>
                    <th>State</th>
                    <th>Progress</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {activeProject.jobs.map((job) => (
                    <tr key={job.job_id}>
                      <td>
                        <strong>{job.filename}</strong>
                        <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>
                          sha256:{job.sha256.slice(0, 12)}… · Floor {job.floor_id}
                        </div>
                      </td>
                      <td className="mono">{job.adapter_id ?? "—"}</td>
                      <td>
                        <span className={`pill ${
                          job.state === "completed" ? "pill-success" :
                          job.state === "validation_failed" || job.state === "failed_terminal" ? "pill-danger" :
                          job.state === "failed_retryable" ? "pill-warning" :
                          job.state === "cancelled" ? "pill-neutral" : "pill-accent"
                        }`}>
                          {job.state}
                        </span>
                        {job.error && <div style={{ fontSize: 11.5, color: "var(--danger)", marginTop: 4 }}>{job.error.message}</div>}
                      </td>
                      <td style={{ width: 170 }}>
                        <div className="progress-track"><div className="progress-fill" style={{ width: `${job.progress_pct}%` }} /></div>
                        <div style={{ fontSize: 11, color: "var(--text-subtle)", marginTop: 3 }}>{job.stage} · {job.progress_pct}%</div>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                          {!isTerminalState(job.state) && (
                            <button className="btn btn-sm btn-danger" onClick={() => appendJobTransition(job.job_id, "cancelled", job.progress_pct, "Cancelled by user.")}>
                              <XCircle size={13} /> Cancel
                            </button>
                          )}
                          {(job.state === "failed_retryable" || job.state === "failed_terminal") && (
                            <button className="btn btn-sm" onClick={() => appendJobTransition(job.job_id, "queued", 15, "Manual retry queued.", { attempt: job.attempt + 1, error: null })}>
                              <RefreshCw size={13} /> Retry
                            </button>
                          )}
                          {job.state === "completed" && (
                            <button className="btn btn-sm" onClick={() => { setActiveFloorId(job.floor_id); setRoute("editor"); }}>
                              Inspect 2D
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            title={`Remove job ${job.filename}`}
                            onClick={() => setJobPendingDelete(job)}
                          >
                            <Trash2 size={13} /> Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* 2D EDITOR & QA */}
          {route === "editor" && activeProject && editorFloor && (
            <div className="workspace-split">
              <div
                ref={viewerFrameRef}
                className={`canvas-frame ${viewerFullscreen ? "viewer-fullscreen" : ""}`}
              >
                <div className="canvas-toolbar">
                  <div className="toolbar-group">
                    <Layers size={14} color="#475569" />
                    {allFloors.map((f) => (
                      <button
                        key={f.id}
                        className={`btn btn-sm ${editorFloor.id === f.id ? "btn-primary" : ""}`}
                        onClick={() => setActiveFloorId(f.id)}
                      >
                        Floor {f.floor_label}
                      </button>
                    ))}
                  </div>
                  <div className="toolbar-group">
                    <span className="mono">2D Authoritative (meters, +Y North)</span>
                  </div>
                </div>
                <FloorEditor2D
                  floor={editorFloor}
                  issues={activeProject.draft.verification_issues}
                  selectedSpaceId={selectedSpaceId}
                  onSelectSpace={setSelectedSpaceId}
                />
              </div>

              <aside className="inspector">
                <div>
                  <h4 style={{ margin: "0 0 8px" }}>Selected Space</h4>
                  {selectedSpace ? (
                    <div style={{ fontSize: 12.5, display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span className="mono" style={{ fontSize: 11, color: "var(--text-subtle)" }}>
                          {selectedSpace.id} · {selectedSpace.type}
                        </span>
                        <span className={`pill ${selectedSpace.accessibility.verified ? "pill-success" : "pill-warning"}`} style={{ fontSize: 10 }}>
                          {getProvenanceTier(selectedSpace.provenance)}
                        </span>
                      </div>
                      <label className="field" style={{ margin: 0 }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: "var(--text-subtle)" }}>Space Name</span>
                        <input
                          className="input"
                          style={{ height: 32, fontSize: 12.5 }}
                          value={selectedSpace.name}
                          onChange={(e) => handleUpdateSpace(editorFloor.id, selectedSpace.id, { name: e.target.value })}
                        />
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={selectedSpace.accessibility.wheelchair_accessible}
                          onChange={(e) =>
                            handleUpdateSpace(editorFloor.id, selectedSpace.id, {
                              wheelchair_accessible: e.target.checked,
                            })
                          }
                        />
                        <span>Wheelchair accessible</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={selectedSpace.accessibility.stretcher_accessible}
                          onChange={(e) =>
                            handleUpdateSpace(editorFloor.id, selectedSpace.id, {
                              stretcher_accessible: e.target.checked,
                            })
                          }
                        />
                        <span>Stretcher accessible</span>
                      </label>
                      <div style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>
                        Wheelchair: <strong>{selectedSpace.accessibility.wheelchair_accessible ? "Yes" : "No"}</strong> · Verified: <strong>{selectedSpace.accessibility.verified ? "Yes" : "No"}</strong>
                      </div>
                      <button
                        className={`btn btn-sm ${selectedSpace.accessibility.verified ? "" : "btn-primary"}`}
                        onClick={() => handleToggleSpaceVerified(editorFloor.id, selectedSpace.id)}
                      >
                        <CheckCircle2 size={14} />{" "}
                        {selectedSpace.accessibility.verified ? "Mark Unverified" : "Mark Accessible & Verified"}
                      </button>
                    </div>
                  ) : (
                    <div style={{ fontSize: 12.5, color: "var(--text-subtle)" }}>Click any room on the 2D floor plan to inspect or verify accessibility.</div>
                  )}
                </div>

                <hr style={{ border: "none", borderTop: "1px solid var(--border)", margin: 0 }} />

                <div>
                  <h4 style={{ margin: "0 0 8px" }}>Verification Issues ({activeProject.draft.verification_issues.length})</h4>
                  {activeProject.draft.verification_issues.length === 0 ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div className="notice notice-success">Zero flagged issues. Ready to preview &amp; publish.</div>
                      <button className="btn btn-primary btn-sm" onClick={() => setRoute("viewer")}>
                        Open 2.5D Viewer →
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      {activeProject.draft.verification_issues.map((iss) => (
                        <div key={iss.id} className={`notice ${iss.severity === "blocking" ? "notice-danger" : "notice-warning"}`}>
                          <div style={{ fontWeight: 700, fontSize: 11 }}>{iss.severity.toUpperCase()} · {iss.code}</div>
                          <div style={{ margin: "3px 0 6px" }}>{iss.message}</div>
                          <button className="btn btn-sm" onClick={() => handleResolveIssue(iss.id)}>Resolve Issue</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </aside>
            </div>
          )}

          {/* 2.5D VIEWER */}
          {route === "viewer" && activeProject && (
            <div className="workspace-split">
              <div
                ref={viewerFrameRef}
                className={`canvas-frame ${viewerFullscreen ? "viewer-fullscreen" : ""}`}
              >
                <div className="canvas-toolbar">
                  <div className="toolbar-group">
                    <button className={`btn btn-sm ${activeFloorId === "all" ? "btn-primary" : ""}`} onClick={() => setActiveFloorId("all")}>
                      All Floors
                    </button>
                    {allFloors.map((f) => (
                      <button
                        key={f.id}
                        className={`btn btn-sm ${activeFloorId === f.id ? "btn-primary" : ""}`}
                        onClick={() => setActiveFloorId(f.id)}
                      >
                        Floor {f.floor_label}
                      </button>
                    ))}
                  </div>
                  <div className="toolbar-group">
                    <button
                      className={`btn btn-sm ${presentationMode === "single_floor" ? "btn-primary" : ""}`}
                      onClick={() => {
                        setPresentationMode("single_floor");
                        if (activeFloorId === "all" && allFloors[0]) setActiveFloorId(allFloors[0].id);
                      }}
                    >
                      Single
                    </button>
                    <button
                      className={`btn btn-sm ${presentationMode === "cutaway_multi" ? "btn-primary" : ""}`}
                      onClick={() => {
                        setPresentationMode("cutaway_multi");
                        setActiveFloorId("all");
                      }}
                    >
                      Cutaway
                    </button>
                    <button
                      className={`btn btn-sm ${presentationMode === "exploded" ? "btn-primary" : ""}`}
                      onClick={() => {
                        setPresentationMode("exploded");
                        setActiveFloorId("all");
                      }}
                    >
                      Exploded
                    </button>
                    {presentationMode === "exploded" && (
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={explodeFactor}
                        onChange={(e) => setExplodeFactor(Number(e.target.value))}
                        style={{ width: 72, accentColor: "#0f766e" }}
                        title="Exploded floor separation"
                      />
                    )}
                    <button className={`btn btn-sm ${viewMode === "isometric" ? "btn-primary" : ""}`} onClick={() => setViewMode("isometric")}>
                      Iso
                    </button>
                    <button className={`btn btn-sm ${viewMode === "topdown" ? "btn-primary" : ""}`} onClick={() => { setAutoRotate(false); setViewMode("topdown"); }}>
                      Top
                    </button>
                    <button
                      className={`btn btn-sm ${autoRotate ? "btn-primary" : ""}`}
                      onClick={() => { setViewMode("isometric"); setAutoRotate((v) => !v); }}
                      title="Toggle 360° interactive turnaround view"
                    >
                      <RotateCw size={13} /> {autoRotate ? "Stop" : "Spin"}
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => { setAutoRotate(false); setResetSignal((n) => n + 1); }}
                      title="Reset camera angle"
                    >
                      <RotateCcw size={13} />
                    </button>
                    <select
                      className="select"
                      value={quality}
                      onChange={(e) => setQuality(e.target.value as QualityPreset)}
                      style={{ height: 28, fontSize: 11.5, padding: "0 6px", width: 92 }}
                      title="Rendering quality preset"
                    >
                      <option value="high">High</option>
                      <option value="balanced">Balanced</option>
                      <option value="performance">Perf</option>
                    </select>
                  </div>
                </div>
                <div className="canvas-layer-bar">
                  <div className="layer-dropdown">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setLayersMenuOpen((v) => !v)}
                    >
                      <Layers size={13} />
                      Layers ({Object.values(layers).filter(Boolean).length}/6)
                      <ChevronDown size={13} />
                    </button>
                    {layersMenuOpen && (
                      <div className="layer-dropdown-menu" onMouseLeave={() => setLayersMenuOpen(false)}>
                        {(
                          [
                            ["walls", "Walls"],
                            ["windows", "Windows"],
                            ["openings", "Doors"],
                            ["furniture", "Furniture"],
                            ["labels", "Labels"],
                            ["navOverlay", "Nav"],
                          ] as const
                        ).map(([key, label]) => (
                          <label key={key} className="layer-check-item">
                            <input
                              type="checkbox"
                              checked={layers[key]}
                              onChange={() => setLayers((prev) => ({ ...prev, [key]: !prev[key] }))}
                            />
                            <span>{label}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      const next = !viewerFullscreen;
                      setViewerFullscreen(next);
                      if (next && viewerFrameRef.current?.requestFullscreen) {
                        void viewerFrameRef.current.requestFullscreen().catch(() => {});
                      } else if (!next && document.fullscreenElement) {
                        void document.exitFullscreen().catch(() => {});
                      }
                    }}
                    title={viewerFullscreen ? "Exit fullscreen (Esc)" : "Fullscreen 2.5D view"}
                  >
                    {viewerFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                    {viewerFullscreen ? "Exit" : "Fullscreen"}
                  </button>
                  <span style={{ fontSize: 11, color: "var(--text-subtle)", whiteSpace: "nowrap" }}>
                    Hold mid-wheel to pan
                  </span>
                  <span style={{ marginLeft: "auto", color: "var(--text-subtle)", whiteSpace: "nowrap" }}>
                    {sceneReport.assets.length} asset(s) · {sceneReport.issues.filter((i) => i.severity === "error").length} err · {sceneReport.issues.filter((i) => i.severity === "warning").length} warn · {sceneReport.issues.filter((i) => i.kind === "review").length} review
                  </span>
                </div>
                <div className="canvas-stage">
                <ErrorBoundary fallbackTitle="2.5D Viewer Crashed" fallbackMessage="WebGL encountered an error or ran out of GPU memory. Switch to 2D Editor & QA or click Retry.">
                <Suspense
                  fallback={
                    <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", color: "var(--text-subtle)" }}>
                      Loading 2.5D renderer…
                    </div>
                  }
                >
                  <HospitalViewer25D
                    facility={activeProject.draft}
                    navGraph={activeProject.nav_graph_draft}
                    activeFloorId={activeFloorId}
                    viewMode={viewMode}
                    presentationMode={presentationMode}
                    explodeFactor={explodeFactor}
                    quality={quality}
                    layers={layers}
                    assetOverrides={assetOverrides}
                    autoRotate={autoRotate}
                    resetSignal={resetSignal}
                    route={computedRoute}
                    selectedSpaceId={selectedSpaceId}
                    selectedEntity={selectedEntity}
                    onSelectSpace={setSelectedSpaceId}
                    onSelectEntity={setSelectedEntity}
                    onSceneReport={setSceneReport}
                  />
                </Suspense>
                </ErrorBoundary>
                </div>
              </div>

              <aside className="inspector">
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Search size={15} color="#0f766e" />
                  <h4 style={{ margin: 0 }}>Destination Search</h4>
                </div>
                <div className="field" style={{ marginBottom: 6 }}>
                  <input
                    className="input"
                    value={destSearch}
                    onChange={(e) => setDestSearch(e.target.value)}
                    placeholder="Search room, HOD, lab, 716, seminar…"
                  />
                </div>
                {searchableDestinations.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 165, overflowY: "auto", marginBottom: 8 }}>
                    {searchableDestinations.map((item) => (
                      <button
                        key={item.spaceId}
                        type="button"
                        onClick={() => {
                          setSelectedSpaceId(item.spaceId);
                          setActiveFloorId(item.floorId);
                          setPresentationMode("single_floor");
                          if (item.navNodeId) setGoalNodeId(item.navNodeId);
                        }}
                        style={{
                          textAlign: "left",
                          padding: "6px 8px",
                          borderRadius: 10,
                          border: selectedSpaceId === item.spaceId ? "1.5px solid #28b5a8" : "1px solid rgba(15,23,42,0.08)",
                          background: selectedSpaceId === item.spaceId ? "rgba(40,181,168,0.12)" : "rgba(255,255,255,0.7)",
                          cursor: "pointer",
                          fontSize: 11.5,
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                          <strong>{item.name}</strong>
                          <span className="mono" style={{ fontSize: 10, color: "var(--text-subtle)" }}>F{item.floorLabel.split(" ")[0]}</span>
                        </div>
                        <div style={{ display: "flex", gap: 6, marginTop: 2, fontSize: 10, color: "var(--text-subtle)" }}>
                          <span>{item.type}</span>
                          <span style={{ color: item.tier === "PHYSICALLY-VERIFIED" ? "#047857" : item.tier === "SOURCE-EXTRACTED" ? "#b45309" : "#b91c1c", fontWeight: 700 }}>
                            {item.tier}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, paddingTop: 8, borderTop: "1px solid rgba(15,23,42,0.08)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Compass size={16} color="#0f766e" />
                    <h4 style={{ margin: 0 }}>Route</h4>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ padding: "2px 8px", fontSize: 11 }}
                    onClick={() => {
                      const prevStart = startNodeId;
                      setStartNodeId(goalNodeId);
                      setGoalNodeId(prevStart);
                    }}
                    title="Swap start and destination"
                  >
                    Swap
                  </button>
                </div>
                <div className="field" style={{ marginBottom: 8 }}>
                  <label>From</label>
                  <select className="select" value={startNodeId} onChange={(e) => setStartNodeId(e.target.value)}>
                    {navDestinationNodes.map((n) => (
                      <option key={n.id} value={n.id}>{n.label ?? n.id}</option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ marginBottom: 8 }}>
                  <label>To</label>
                  <select className="select" value={goalNodeId} onChange={(e) => setGoalNodeId(e.target.value)}>
                    {navDestinationNodes.map((n) => (
                      <option key={n.id} value={n.id}>{n.label ?? n.id}</option>
                    ))}
                  </select>
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
                  <input type="checkbox" checked={stepFreeOnly} onChange={(e) => setStepFreeOnly(e.target.checked)} />
                  Step-free / Wheelchair route only
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, cursor: "pointer", color: "var(--text-subtle)" }}>
                  <input type="checkbox" checked={allowUnverifiedPreview} onChange={(e) => setAllowUnverifiedPreview(e.target.checked)} />
                  Preview unverified draft routes (not field-verified)
                </label>

                {computedRoute ? (
                  computedRoute.found ? (
                    <>
                      <div className={`notice ${computedRoute.allVerified ? "notice-success" : "notice-warning"}`}>
                        {!computedRoute.allVerified && (
                          <div style={{ fontWeight: 700, marginBottom: 2 }}>PREVIEW — NOT PHYSICALLY VERIFIED</div>
                        )}
                        <strong>{computedRoute.totalDistanceM.toFixed(1)} m</strong> (approx) · ~{Math.round(computedRoute.totalTimeS)} s · {computedRoute.floorChanges} floor change(s) · {computedRoute.stepFree ? "Step-free" : "Uses stairs"}
                        <div style={{ marginTop: 8 }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => setCameraNavOpen(true)}
                          >
                            <Camera size={14} /> Start Camera Arrow Nav
                          </button>
                        </div>
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {computedRoute.steps.map((st, idx) => (
                          <div key={st.edgeId} className="step-item">
                            <span className="step-num">{idx + 1}</span>
                            <div>
                              <div>{st.instruction}</div>
                              <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>{st.mode} · {st.distanceM.toFixed(1)} m</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="notice notice-danger" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div>
                        No route found matching the selected accessibility &amp; verification constraints.
                      </div>
                      <div style={{ fontSize: 11.5 }}>
                        {stepFreeOnly && "Step-free mode requires elevators/ramps. "}
                        {!allowUnverifiedPreview && "Draft/unverified edges are currently hidden."}
                      </div>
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
                  )
                ) : (
                  <div className="notice notice-info">Choose two different nodes to compute an A* route on the canonical navigation graph.</div>
                )}

                {activeProject.id === "fac_bsr_block" && (
                  <div style={{ paddingTop: 10, borderTop: "1px solid rgba(15,23,42,0.08)", fontSize: 11.5, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontWeight: 700 }}>Orientation &amp; Blueprint Calibration</div>
                    <div style={{ color: "var(--text-subtle)" }}>
                      True North offset:{" "}
                      <strong>{activeProject.draft.buildings[0]?.true_north_offset_deg.toFixed(1)}°</strong>{" "}
                      ({activeProject.draft.buildings[0]?.north_offset_verified ? "verified" : "unverified"})
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          updateActiveProject((p) =>
                            applyNorthOrientationToProject(
                              p,
                              GVP_NORTH_CALIBRATION.trueNorthOffsetDeg,
                              true,
                              user.name,
                              GVP_NORTH_CALIBRATION.sourceRef
                            )
                          )
                        }
                      >
                        <Compass size={12} /> Apply HD North (20.5°)
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          updateActiveProject((p) =>
                            applyNorthOrientationToProject(
                              p,
                              (p.draft.buildings[0]?.true_north_offset_deg ?? 0) + 180,
                              true,
                              user.name,
                              "flip-180"
                            )
                          )
                        }
                      >
                        Flip 180°
                      </button>
                    </div>
                    {COLLEGE_BLUEPRINT_INSPECTION.map((info) => (
                      <div key={info.floorId} style={{ color: "var(--text-subtle)" }}>
                        <strong>Floor {info.floorLabel}:</strong> {info.scaleStatus},{" "}
                        {info.northArrowPresent ? "north arrow present" : "north inherited"}
                      </div>
                    ))}

                    <div style={{ marginTop: 6, paddingTop: 6, borderTop: "1px dashed rgba(15,23,42,0.12)", display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ fontWeight: 700 }}>Quick Metric Scale Calibrator</div>
                      <select
                        className="select"
                        style={{ height: 28, fontSize: 11.5, padding: "0 6px" }}
                        value={calibFloorId || allFloors[0]?.id || ""}
                        onChange={(e) => setCalibFloorId(e.target.value)}
                      >
                        {allFloors.map((f) => (
                          <option key={f.id} value={f.id}>Floor {f.floor_label}</option>
                        ))}
                      </select>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                        <label style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>
                          Measured (m)
                          <input
                            type="number"
                            step="0.1"
                            min="0.1"
                            className="input mono"
                            style={{ height: 28, fontSize: 11.5, marginTop: 2 }}
                            value={calibMeasuredM}
                            onChange={(e) => setCalibMeasuredM(e.target.value)}
                          />
                        </label>
                        <label style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>
                          Plan units
                          <input
                            type="number"
                            step="0.1"
                            min="0.1"
                            className="input mono"
                            style={{ height: 28, fontSize: 11.5, marginTop: 2 }}
                            value={calibBlueprintUnits}
                            onChange={(e) => setCalibBlueprintUnits(e.target.value)}
                          />
                        </label>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          const targetFloor = calibFloorId || allFloors[0]?.id;
                          const m = Number(calibMeasuredM);
                          const u = Number(calibBlueprintUnits);
                          if (!targetFloor || !(m > 0) || !(u > 0)) return;
                          updateActiveProject((p) =>
                            calibrateFloorScale(p, targetFloor, m, u, user.name)
                          );
                        }}
                      >
                        Apply Scale to Floor
                      </button>
                    </div>

                    {allFloors.length >= 2 && (() => {
                      const base = allFloors[0]!;
                      const upper = allFloors[1]!;
                      const align = computeStairCoreAlignment(base, upper, activeProject.nav_graph_draft.nodes);
                      return (
                        <div style={{ fontSize: 11, color: align.aligned && align.residualM === 0 ? "#0f766e" : "var(--text-subtle)" }}>
                          Stair alignment (F{base.floor_label}→F{upper.floor_label}):{" "}
                          <strong>{align.matchedPairs} cores</strong> · residual{" "}
                          <span className="mono">{align.residualM.toFixed(2)} m</span>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {selectedSpaceId && (() => {
                  const foundFloor = activeProject.draft.buildings
                    .flatMap((b) => b.floors)
                    .find((f) => f.spaces.some((s) => s.id === selectedSpaceId));
                  const foundSpace = foundFloor?.spaces.find((s) => s.id === selectedSpaceId);
                  if (!foundSpace || !foundFloor) return null;
                  const tier = getProvenanceTier(foundSpace.provenance);
                  return (
                    <div style={{ paddingTop: 10, borderTop: "1px solid rgba(15,23,42,0.08)", fontSize: 12 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                        <strong>{foundSpace.name}</strong>
                        <span className={`pill ${tier === "PHYSICALLY-VERIFIED" ? "pill-success" : "pill-warning"}`} style={{ fontSize: 10 }}>
                          {tier}
                        </span>
                      </div>
                      <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)", marginTop: 2 }}>
                        {foundSpace.id} · src: {foundSpace.provenance.source_ref ?? foundSpace.provenance.source}
                      </div>
                      {tier !== "PHYSICALLY-VERIFIED" && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          style={{ marginTop: 6, width: "100%" }}
                          onClick={() => {
                            updateActiveProject((p) => ({
                              ...p,
                              updated_at: new Date().toISOString(),
                              draft: {
                                ...p.draft,
                                buildings: p.draft.buildings.map((b) => ({
                                  ...b,
                                  floors: b.floors.map((fl) =>
                                    fl.id !== foundFloor.id
                                      ? fl
                                      : {
                                          ...fl,
                                          spaces: fl.spaces.map((sp) =>
                                            sp.id !== foundSpace.id
                                              ? sp
                                              : {
                                                  ...sp,
                                                  provenance: { ...sp.provenance, status: "verified", confidence: 1.0 },
                                                }
                                          ),
                                        }
                                  ),
                                })),
                              },
                              nav_graph_draft: {
                                ...p.nav_graph_draft,
                                nodes: p.nav_graph_draft.nodes.map((n) =>
                                  n.space_id === foundSpace.id ? { ...n, verified: true } : n
                                ),
                              },
                              history: [
                                {
                                  id: `h_${Date.now()}`,
                                  timestamp: new Date().toISOString(),
                                  actor: user?.name ?? "Operator",
                                  summary: `Physically verified ${foundSpace.name} on Floor ${foundFloor.floor_label}.`,
                                },
                                ...p.history,
                              ],
                            }));
                          }}
                        >
                          <CheckCircle2 size={13} /> Mark Physically Verified
                        </button>
                      )}
                    </div>
                  );
                })()}

                {selectedEntity && (
                  <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid rgba(15,23,42,0.08)", fontSize: 12 }}>
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>
                      Selected {selectedEntity.kind}: {selectedEntity.name}
                    </div>
                    {selectedEntity.dimensions && (
                      <div className="mono" style={{ fontSize: 11, color: "var(--text-subtle)" }}>{selectedEntity.dimensions}</div>
                    )}
                    {selectedEntity.kind === "space" && selectedEntity.meta && (
                      <div style={{ fontSize: 11.5, color: "var(--text-subtle)", marginTop: 2 }}>{selectedEntity.meta}</div>
                    )}
                    {selectedEntity.kind === "asset" && (() => {
                      const currentAsset = sceneReport.assets.find((a) => a.id === selectedEntity.id);
                      if (!currentAsset) return null;
                      const moveBy = (dx: number, dy: number, dRot = 0) => {
                        setAssetOverrides((prev) => ({
                          ...prev,
                          moved: {
                            ...prev.moved,
                            [currentAsset.id]: {
                              x: Number((currentAsset.x + dx).toFixed(2)),
                              y: Number((currentAsset.y + dy).toFixed(2)),
                              rotationRad: currentAsset.rotationRad + dRot,
                              assetId: currentAsset.assetId,
                            },
                          },
                        }));
                      };
                      return (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 6 }}>
                          <div style={{ fontSize: 11, color: "var(--text-subtle)" }}>
                            Origin: <strong>{currentAsset.origin}</strong> ({Math.round(currentAsset.confidence * 100)}%)
                          </div>
                          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                            <button className="btn btn-sm" onClick={() => moveBy(-0.25, 0)}>← X</button>
                            <button className="btn btn-sm" onClick={() => moveBy(0.25, 0)}>X →</button>
                            <button className="btn btn-sm" onClick={() => moveBy(0, 0.25)}>↑ Y</button>
                            <button className="btn btn-sm" onClick={() => moveBy(0, -0.25)}>↓ Y</button>
                            <button className="btn btn-sm" onClick={() => moveBy(0, 0, Math.PI / 4)}>↻ 45°</button>
                            <button
                              className="btn btn-sm"
                              style={{ color: "#b91c1c" }}
                              onClick={() => {
                                setAssetOverrides((prev) => ({
                                  ...prev,
                                  removedIds: [...prev.removedIds, currentAsset.id],
                                }));
                                setSelectedEntity(null);
                              }}
                            >
                              Remove
                            </button>
                          </div>
                          <select
                            className="select"
                            style={{ fontSize: 11.5 }}
                            value={currentAsset.assetId}
                            onChange={(e) => {
                              const nextId = e.target.value as FurnitureAssetId;
                              setAssetOverrides((prev) => ({
                                ...prev,
                                moved: {
                                  ...prev.moved,
                                  [currentAsset.id]: {
                                    x: currentAsset.x,
                                    y: currentAsset.y,
                                    rotationRad: currentAsset.rotationRad,
                                    assetId: nextId,
                                  },
                                },
                              }));
                            }}
                          >
                            {FURNITURE_CATALOG_LIST.map((item) => (
                              <option key={item.id} value={item.id}>{item.name}</option>
                            ))}
                          </select>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {sceneReport.issues.length > 0 && (
                  <div style={{ marginTop: 10, fontSize: 11.5, maxHeight: 130, overflowY: "auto" }}>
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>Scene Checks ({sceneReport.issues.length})</div>
                    {sceneReport.issues.slice(0, 8).map((iss) => (
                      <div key={iss.id} style={{ padding: "3px 0", borderBottom: "1px solid rgba(15,23,42,0.05)", color: iss.severity === "error" ? "#b91c1c" : iss.severity === "warning" ? "#b45309" : "var(--text-subtle)" }}>
                        [{iss.kind}] {iss.message}
                      </div>
                    ))}
                  </div>
                )}

                <button className="btn btn-primary btn-sm" style={{ marginTop: "auto" }} onClick={() => setRoute("publish")}>
                  Review &amp; Publish →
                </button>
              </aside>
            </div>
          )}

          {/* PUBLISH */}
          {route === "publish" && activeProject && (
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <div>
                    <h3 style={{ margin: "0 0 4px" }}>Publish Gate</h3>
                    <div style={{ fontSize: 13, color: "var(--text-subtle)" }}>
                      {publishBlockers.length > 0
                        ? `${publishBlockers.length} blocking issue(s) must be resolved before publishing.`
                        : "All blocking checks passed — ready to publish an immutable versioned bundle."}
                    </div>
                  </div>
                  <button
                    className="btn btn-primary"
                    style={{ whiteSpace: "nowrap" }}
                    disabled={publishBlockers.length > 0}
                    onClick={() => void handlePublish()}
                  >
                    <Rocket size={15} /> Publish Immutable Bundle
                  </button>
                </div>
                {publishBlockers.length > 0 ? (
                  <div className="notice notice-danger" style={{ marginBottom: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                    <div>
                      <strong>Publishing blocked ({publishBlockers.length} items):</strong>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                        {(() => {
                          const counts = [
                            ["Scale / Transform", publishBlockers.filter((b) => b.includes("UNCALIBRATED_SCALE") || b.includes("coordinate transform")).length],
                            ["Spaces", publishBlockers.filter((b) => b.startsWith("Space '")).length],
                            ["Openings", publishBlockers.filter((b) => b.startsWith("Opening '")).length],
                            ["Nav Nodes", publishBlockers.filter((b) => b.startsWith("NavNode '")).length],
                            ["Nav Edges", publishBlockers.filter((b) => b.startsWith("NavEdge '")).length],
                            ["Stairs / Vertical", publishBlockers.filter((b) => b.startsWith("VerticalConnector '")).length],
                            ["QR Anchors", publishBlockers.filter((b) => b.startsWith("QR anchor '")).length],
                          ].filter(([, c]) => (c as number) > 0);
                          return counts.map(([label, c]) => (
                            <span key={label as string} className="pill pill-danger" style={{ fontSize: 11 }}>
                              {label}: {c}
                            </span>
                          ));
                        })()}
                      </div>
                    </div>

                    <div style={{ paddingTop: 8, borderTop: "1px solid rgba(185,28,28,0.18)", display: "flex", flexDirection: "column", gap: 8 }}>
                      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={siteSignOffConfirmed}
                          onChange={(e) => setSiteSignOffConfirmed(e.target.checked)}
                        />
                        <span>
                          I have physically verified this floor&apos;s rooms, doors, stairs, and connections on site.
                        </span>
                      </label>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {allFloors.map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            className="btn btn-sm"
                            disabled={!siteSignOffConfirmed}
                            onClick={() => handleVerifyFloorOnSite(f.id)}
                          >
                            <CheckCircle2 size={13} /> Verify Floor {f.floor_label}
                          </button>
                        ))}
                      </div>
                      <span style={{ fontSize: 11, opacity: 0.85 }}>
                        Note: Metric scale (`UNCALIBRATED_SCALE`) still requires a real physical measurement in the 2.5D Viewer calibrator.
                      </span>
                    </div>

                    <details style={{ fontSize: 12 }}>
                      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
                        Show all {publishBlockers.length} blocker details
                      </summary>
                      <ul style={{ margin: "6px 0 0", paddingLeft: 18, maxHeight: 220, overflowY: "auto" }}>
                        {publishBlockers.map((b, i) => <li key={i}>{b}</li>)}
                      </ul>
                    </details>
                  </div>
                ) : null}

                {publishMessage && <div className="notice notice-info">{publishMessage}</div>}

                {activeProject.published.length > 0 && (() => {
                  const latest = activeProject.published[activeProject.published.length - 1];
                  const older = [...activeProject.published].slice(0, -1).reverse();
                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 6, borderTop: "1px solid rgba(30,39,56,0.06)" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          <span className="pill pill-success">Latest · {latest.version_id}</span>
                          <span className="mono" style={{ fontSize: 11.5, color: "var(--text-subtle)" }}>
                            sha256: {latest.manifest.files.facility.sha256.slice(0, 18)}…
                          </span>
                        </div>
                        {older.length > 0 && (
                          <span style={{ fontSize: 12, color: "var(--text-subtle)" }}>
                            {activeProject.published.length} total versions
                          </span>
                        )}
                      </div>
                      {older.length > 0 && (
                        <details style={{ fontSize: 12.5 }}>
                          <summary style={{ cursor: "pointer", fontWeight: 600, color: "var(--text-subtle)" }}>
                            Show previous versions ({older.length})
                          </summary>
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8, marginTop: 10 }}>
                            {older.map((snap) => (
                              <div key={snap.version_id} style={{ padding: "8px 12px", border: "1px solid var(--border)", borderRadius: 10, background: "rgba(255,255,255,0.65)" }}>
                                <div style={{ fontWeight: 600, fontSize: 12.5 }}>{snap.version_id}</div>
                                <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>
                                  {snap.manifest.files.facility.sha256.slice(0, 18)}…
                                </div>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 8, flexWrap: "wrap" }}>
                  <h3 style={{ margin: 0 }}>Project QR Anchors</h3>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {activeProject.qr_anchors_draft.anchors.some((a) => !a.verified) && (
                      <button type="button" className="btn btn-primary btn-sm" onClick={handleVerifyAllQrAnchors}>
                        <CheckCircle2 size={13} /> Verify All QR
                      </button>
                    )}
                    <button type="button" className="btn btn-sm" onClick={handleRegenerateQrAnchors}>
                      <RefreshCw size={13} /> Regenerate
                    </button>
                  </div>
                </div>
                {activeProject.qr_anchors_draft.anchors.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--text-subtle)" }}>
                    No QR anchors registered yet. Click <strong>Regenerate</strong> above to link QR codes to this project&apos;s floors.
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
                      gap: 18,
                    }}
                  >
                    {activeProject.qr_anchors_draft.anchors.map((a) => {
                      const liveVisitorUrl = `${window.location.origin}/?visit=1&fac=${encodeURIComponent(activeProject.id)}&anchor=${encodeURIComponent(a.short_code)}`;
                      const floorObj = allFloors.find((f) => f.id === a.floor_id);
                      const sub = floorObj ? `Floor ${floorObj.floor_label} · ${a.verified ? "VERIFIED" : "DRAFT"}` : a.floor_id;
                      return (
                        <div
                          key={a.id}
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 10,
                            padding: 16,
                            borderRadius: 18,
                            background: "rgba(248, 251, 253, 0.9)",
                            border: "1px solid rgba(30, 39, 56, 0.06)",
                            boxShadow: "inset 0 1px 0 rgba(255,255,255,0.9), 0 8px 20px rgba(24,39,58,0.05)",
                          }}
                        >
                          <QrCard value={liveVisitorUrl} label={a.short_code} sublabel={sub} />
                          <button
                            type="button"
                            className={`btn btn-sm ${a.verified ? "" : "btn-primary"}`}
                            style={{ width: "100%", justifyContent: "center", whiteSpace: "nowrap" }}
                            onClick={() => handleToggleQrVerified(a.id)}
                          >
                            <CheckCircle2 size={13} /> {a.verified ? "Verified · Undo" : "Mark Verified"}
                          </button>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ justifyContent: "center", whiteSpace: "nowrap" }}
                              onClick={() => {
                                void navigator.clipboard?.writeText(liveVisitorUrl).catch(() => {});
                                setPublishMessage(`Copied QR link for ${a.short_code}.`);
                              }}
                            >
                              Copy Link
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ justifyContent: "center", whiteSpace: "nowrap" }}
                              onClick={() =>
                                setVisitorTarget({
                                  facilityId: activeProject.id,
                                  anchorCode: a.short_code,
                                })
                              }
                            >
                              Open →
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
          </div>
        </main>
      </div>

      {cameraNavOpen && activeProject && computedRoute?.found && (
        <CameraNavOverlay
          route={computedRoute}
          destinationLabel={computedRoute.nodes[computedRoute.nodes.length - 1]?.label ?? "Destination"}
          buildingName={activeProject.draft.buildings[0]?.name}
          geoRef={activeProject.draft.buildings[0]?.geo_reference ?? null}
          groundAltitudeM={
            activeProject.id === "fac_bsr_block" || activeProject.id === "proj_bsr_block"
              ? GVP_CALIBRATION.groundAltitudeM
              : null
          }
          floors={allFloors}
          trueNorthOffsetDeg={activeProject.draft.buildings[0]?.true_north_offset_deg ?? 0}
          northOffsetVerified={activeProject.draft.buildings[0]?.north_offset_verified ?? false}
          onClose={() => setCameraNavOpen(false)}
        />
      )}

      {jobPendingDelete && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-job-title"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 60,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            background: "rgba(30, 39, 56, 0.28)",
            backdropFilter: "blur(6px)",
          }}
          onClick={() => setJobPendingDelete(null)}
        >
          <div
            className="card"
            style={{ width: "100%", maxWidth: 420, padding: 24 }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="delete-job-title" style={{ margin: "0 0 8px" }}>Delete processing job?</h3>
            <p style={{ margin: "0 0 18px", fontSize: 13.5, color: "var(--text-subtle)" }}>
              Remove the job record for <strong>{jobPendingDelete.filename}</strong> ({jobPendingDelete.state})? This cannot be undone.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => setJobPendingDelete(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger"
                onClick={() => handleDeleteJob(jobPendingDelete.job_id)}
              >
                <Trash2 size={13} /> Delete Job
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
