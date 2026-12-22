import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Box,
  CheckCircle2,
  Compass,
  Download,
  FileUp,
  Layers,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
  RotateCw,
  XCircle,
} from "lucide-react";
import {
  loadTenantProjectsFromFirestore,
  saveProjectToFirestore,
  signOutFirebase,
} from "./lib/firebase.ts";
import { AuthScreen } from "./components/AuthScreen.tsx";
import { FloorEditor2D } from "./components/FloorEditor2D.tsx";
import { HospitalViewer25D } from "./components/HospitalViewer25D.tsx";
import { QrCard } from "./components/QrCard.tsx";
import { useLenis } from "./lib/useLenis.ts";
import {
  createPendingFloorDraft,
  parseDxfFloorPlan,
  parseSvgFloorPlan,
} from "./lib/floorPlanParser.ts";
import {
  ADAPTER_BY_FORMAT,
  canTransition,
  isTerminalState,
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
  loadStoredUser,
  publishProjectSnapshot,
  saveStoredProjects,
  saveStoredUser,
} from "./lib/store.ts";
import type {
  AuthUser,
  HospitalProject,
  JobState,
  PortalRoute,
  ProcessingJob,
} from "./lib/types.ts";

export function App() {
  const [user, setUser] = useState<AuthUser | null>(() => loadStoredUser());
  const [projects, setProjects] = useState<HospitalProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [route, setRoute] = useState<PortalRoute>("dashboard");

  // Shared floor / editor / viewer state
  const [activeFloorId, setActiveFloorId] = useState<string>("all");
  const [viewMode, setViewMode] = useState<"isometric" | "topdown">("isometric");
  const [autoRotate, setAutoRotate] = useState<boolean>(false);
  const [resetSignal, setResetSignal] = useState<number>(0);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);

  // Navigation state
  const [startNodeId, setStartNodeId] = useState<string>("");
  const [goalNodeId, setGoalNodeId] = useState<string>("");
  const [stepFreeOnly, setStepFreeOnly] = useState<boolean>(true);

  // Upload & project modal state
  const [newProjName, setNewProjName] = useState("");
  const [newProjAddr, setNewProjAddr] = useState("");
  const [showNewProj, setShowNewProj] = useState(false);
  const [uploadTargetFloor, setUploadTargetFloor] = useState<string>("");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [publishMessage, setPublishMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const contentScrollRef = useRef<HTMLElement>(null);
  const contentInnerRef = useRef<HTMLDivElement>(null);
  useLenis(contentScrollRef, contentInnerRef, route);

  // Load tenant projects on login (Firestore first, localStorage fallback, seed demo if empty).
  useEffect(() => {
    if (!user) return;
    let active = true;
    const localStored = loadStoredProjects(user.tenant_id);
    const initial =
      localStored.length > 0
        ? localStored
        : [createDemoHospitalProject(user.tenant_id, user.name)];
    setProjects(initial);
    setActiveProjectId((prev) => prev ?? initial[0]?.id ?? null);
    saveStoredProjects(user.tenant_id, initial);

    void loadTenantProjectsFromFirestore(user.tenant_id).then((remote) => {
      if (!active || remote === null) return;
      if (remote.length > 0) {
        setProjects(remote);
        setActiveProjectId((prev) =>
          prev && remote.some((p) => p.id === prev) ? prev : remote[0].id
        );
        saveStoredProjects(user.tenant_id, remote);
      } else {
        // First time this tenant connects to Firestore: seed initial project(s).
        for (const proj of initial) void saveProjectToFirestore(proj);
      }
    });

    return () => {
      active = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user || projects.length === 0) return;
    saveStoredProjects(user.tenant_id, projects);
    const timer = window.setTimeout(() => {
      for (const proj of projects) {
        void saveProjectToFirestore(proj);
      }
    }, 800);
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
      if (!startNodeId || !nodes.some((n) => n.id === startNodeId)) {
        const ent = nodes.find((n) => n.kind === "entrance") ?? nodes[0];
        setStartNodeId(ent.id);
      }
      if (!goalNodeId || !nodes.some((n) => n.id === goalNodeId)) {
        const target =
          nodes.find((n) => n.kind === "room_centroid") ??
          nodes.find((n) => n.kind === "poi") ??
          nodes[nodes.length - 1];
        setGoalNodeId(target.id);
      }
    }
  }, [activeProject, startNodeId, goalNodeId, uploadTargetFloor]);

  const computedRoute = useMemo(() => {
    if (!activeProject || !startNodeId || !goalNodeId || startNodeId === goalNodeId) return null;
    return computeRoute(activeProject.nav_graph_draft, startNodeId, goalNodeId, {
      stepFreeOnly,
    });
  }, [activeProject, startNodeId, goalNodeId, stepFreeOnly]);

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
      const nextIdx = bld.floors.length;
      const flrId = `flr_${p.id.slice(4)}_${String(nextIdx).padStart(2, "0")}`;
      const newFloor = {
        id: flrId,
        floor_index: nextIdx,
        floor_label: String(nextIdx),
        elevation_m: nextIdx * 4.0,
        floor_to_floor_height_m: 4.0,
        bounds_m: { min_x: 0, min_y: 0, max_x: 24, max_y: 14 },
        transform: {
          source_units: "unknown" as const,
          scale_x: 1,
          scale_y: 1,
          rotation_deg: 0,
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
          { id: `h_${Date.now()}`, timestamp: new Date().toISOString(), actor: user.name, summary: `Added floor ${newFloor.floor_label}.` },
          ...p.history,
        ],
      };
    });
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

    const now = new Date().toISOString();
    const buf = await file.arrayBuffer();
    const sha = await sha256HexBrowser(buf);
    const previewText =
      file.name.toLowerCase().endsWith(".svg") || file.name.toLowerCase().endsWith(".dxf")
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

    // Formal pipeline execution: uploaded -> validating -> queued -> parsing -> extracting_geometry -> generating_model -> completed
    setTimeout(() => {
      appendJobTransition(jobId, "validating", 10, "Running magic-byte, size, format, and safety checks.");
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

      setTimeout(() => {
        appendJobTransition(
          jobId,
          "queued",
          18,
          `Routed to adapter '${ADAPTER_BY_FORMAT[validation.detectedFormat!]}'.`
        );
        setTimeout(() => {
          appendJobTransition(jobId, "parsing", 40, `Parsing ${validation.detectedFormat} primitives.`);
          setTimeout(() => {
            appendJobTransition(jobId, "extracting_geometry", 70, "Normalizing walls, spaces, and verification issues.");
            setTimeout(async () => {
              appendJobTransition(jobId, "generating_model", 90, "Updating draft facility model (no published bundle modified).");

              try {
                // Attempt live Python geometry worker (ezdxf / svgelements / pdfplumber / OpenCV / Shapely / NetworkX).
                let parsed: {
                  floor: typeof targetFloor;
                  issues: typeof activeProject.draft.verification_issues;
                  navGraph?: typeof activeProject.nav_graph_draft;
                  adapterId?: string;
                };
                let usedWorker = false;
                try {
                  const form = new FormData();
                  form.append("file", file);
                  form.append("facility_id", activeProject.id);
                  form.append("building_id", activeProject.draft.buildings[0].id);
                  form.append("floor_id", targetFloor.id);
                  form.append("floor_index", String(targetFloor.floor_index));
                  form.append("floor_label", targetFloor.floor_label);
                  form.append("source_id", sourceId);
                  const resp = await fetch("http://127.0.0.1:8000/api/v1/process-floorplan", {
                    method: "POST",
                    body: form,
                  });
                  if (resp.ok) {
                    const data = await resp.json();
                    parsed = {
                      floor: data.floor_draft,
                      issues: data.verification_issues,
                      navGraph: data.nav_graph_draft,
                      adapterId: data.adapter_id,
                    };
                    usedWorker = true;
                  } else {
                    throw new Error(`Worker HTTP ${resp.status}`);
                  }
                } catch {
                  // Graceful fallback when Python worker isn't running locally.
                  const local =
                    validation.detectedFormat === "svg" && previewText
                      ? parseSvgFloorPlan(previewText, targetFloor.id, targetFloor.floor_index, targetFloor.floor_label, sourceId)
                      : validation.detectedFormat === "dxf" && previewText
                        ? parseDxfFloorPlan(previewText, targetFloor.id, targetFloor.floor_index, targetFloor.floor_label, sourceId)
                        : createPendingFloorDraft(validation.detectedFormat!, targetFloor.id, targetFloor.floor_index, targetFloor.floor_label, file.name);
                  parsed = { floor: local.floor, issues: local.issues };
                }

                updateActiveProject((p) => {
                  const updatedFloors = p.draft.buildings[0].floors.map((f) =>
                    f.id === targetFloor.id ? parsed.floor : f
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
                      verification_issues: [...remainingIssues, ...parsed.issues],
                    },
                    nav_graph_draft: parsed.navGraph
                      ? {
                          ...p.nav_graph_draft,
                          nodes: [
                            ...p.nav_graph_draft.nodes.filter((n) => n.floor_id !== targetFloor.id),
                            ...parsed.navGraph.nodes,
                          ],
                          edges: [
                            ...p.nav_graph_draft.edges.filter(
                              (e) =>
                                !p.nav_graph_draft.nodes.some(
                                  (n) => (n.id === e.from_node_id || n.id === e.to_node_id) && n.floor_id === targetFloor.id
                                )
                            ),
                            ...parsed.navGraph.edges,
                          ],
                        }
                      : p.nav_graph_draft,
                  };
                });

                appendJobTransition(
                  jobId,
                  "completed",
                  100,
                  `${usedWorker ? `Python worker (${parsed.adapterId})` : "Local fallback parser"}: ${parsed.floor.walls.length} walls, ${parsed.floor.spaces.length} spaces, ${parsed.issues.length} issue(s) flagged.`,
                  parsed.adapterId ? { adapter_id: parsed.adapterId } : {}
                );
              } catch (err) {
                const msg = err instanceof Error ? err.message : "Parsing failed.";
                appendJobTransition(jobId, "failed_terminal", 40, msg, {
                  error: { code: "PARSE_ERROR", message: msg, retryable: false, stage: "parse" },
                });
              }
            }, 250);
          }, 250);
        }, 250);
      }, 220);
    }, 180);
  };

  const handleToggleSpaceVerified = (floorId: string, spaceId: string) => {
    if (!activeProject || !user) return;
    updateActiveProject((p) => {
      const floors = p.draft.buildings[0].floors.map((f) => {
        if (f.id !== floorId) return f;
        return {
          ...f,
          spaces: f.spaces.map((s) =>
            s.id === spaceId
              ? {
                  ...s,
                  accessibility: {
                    wheelchair_accessible: !s.accessibility.verified || !s.accessibility.wheelchair_accessible,
                    stretcher_accessible: !s.accessibility.verified || !s.accessibility.stretcher_accessible,
                    verified: true,
                  },
                  provenance: { ...s.provenance, status: "verified" as const },
                }
              : s
          ),
        };
      });
      const remaining = p.draft.verification_issues.filter(
        (i) => !(i.entity_ref.kind === "space" && i.entity_ref.id === spaceId)
      );
      return {
        ...p,
        updated_at: new Date().toISOString(),
        draft: {
          ...p.draft,
          buildings: [{ ...p.draft.buildings[0], floors }, ...p.draft.buildings.slice(1)],
          verification_issues: remaining,
        },
        history: [
          { id: `h_${Date.now()}`, timestamp: new Date().toISOString(), actor: user.name, summary: `Verified accessibility for ${spaceId}.` },
          ...p.history,
        ],
      };
    });
  };

  const handleResolveIssue = (issueId: string) => {
    if (!activeProject || !user) return;
    updateActiveProject((p) => ({
      ...p,
      draft: {
        ...p.draft,
        verification_issues: p.draft.verification_issues.filter((i) => i.id !== issueId),
      },
      history: [
        { id: `h_${Date.now()}`, timestamp: new Date().toISOString(), actor: user.name, summary: `Resolved verification issue ${issueId}.` },
        ...p.history,
      ],
    }));
  };

  const handlePublish = async () => {
    if (!activeProject || !user) return;
    setPublishMessage(null);
    try {
      const snap = await publishProjectSnapshot(activeProject, user.name);
      updateActiveProject((p) => ({
        ...p,
        published: [snap, ...p.published],
        history: [
          { id: `h_${Date.now()}`, timestamp: snap.published_at, actor: user.name, summary: `Published immutable bundle ${snap.version_id}.` },
          ...p.history,
        ],
      }));
      setPublishMessage(`Published ${snap.version_id} with verified SHA-256 manifest.`);
    } catch (err) {
      setPublishMessage(err instanceof Error ? err.message : "Publish failed.");
    }
  };

  const handleDownloadSnapshot = () => {
    const snap = activeProject?.published[0];
    if (!snap) return;
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${snap.facility.facility_id}-${snap.version_id}.bundle.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!user) {
    return <AuthScreen onAuthenticate={handleLogin} />;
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
            <button className="btn btn-primary btn-sm" onClick={() => setShowNewProj(true)}>
              <Plus size={14} /> New Project
            </button>
          </div>
        </header>

        <main className="content" ref={contentScrollRef}>
          <div ref={contentInnerRef}>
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
                    </tr>
                  </thead>
                  <tbody>
                    {allFloors.map((f) => (
                      <tr key={f.id}>
                        <td><strong>Floor {f.floor_label}</strong><div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>{f.id}</div></td>
                        <td className="mono">{f.elevation_m.toFixed(1)} m</td>
                        <td>{f.walls.length}</td>
                        <td>{f.spaces.length}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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
              <div className="canvas-frame">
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
                    <div style={{ fontSize: 12.5 }}>
                      <div style={{ fontWeight: 600 }}>{selectedSpace.name}</div>
                      <div className="mono" style={{ color: "var(--text-subtle)", marginBottom: 8 }}>{selectedSpace.id} · {selectedSpace.type}</div>
                      <div style={{ marginBottom: 8 }}>
                        Wheelchair: <strong>{selectedSpace.accessibility.wheelchair_accessible ? "Yes" : "No"}</strong> · Verified: <strong>{selectedSpace.accessibility.verified ? "Yes" : "No"}</strong>
                      </div>
                      <button className="btn btn-primary btn-sm" onClick={() => handleToggleSpaceVerified(editorFloor.id, selectedSpace.id)}>
                        <CheckCircle2 size={14} /> Mark Accessible &amp; Verified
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
              <div className="canvas-frame">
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
                    <button className={`btn btn-sm ${viewMode === "isometric" ? "btn-primary" : ""}`} onClick={() => setViewMode("isometric")}>
                      Isometric
                    </button>
                    <button className={`btn btn-sm ${viewMode === "topdown" ? "btn-primary" : ""}`} onClick={() => { setAutoRotate(false); setViewMode("topdown"); }}>
                      Top-Down
                    </button>
                    <button
                      className={`btn btn-sm ${autoRotate ? "btn-primary" : ""}`}
                      onClick={() => { setViewMode("isometric"); setAutoRotate((v) => !v); }}
                      title="Toggle 360° interactive turnaround view"
                    >
                      <RotateCw size={13} /> {autoRotate ? "Stop Spin" : "Turnaround"}
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => { setAutoRotate(false); setResetSignal((n) => n + 1); }}
                      title="Reset camera angle"
                    >
                      <RotateCcw size={13} /> Reset
                    </button>
                  </div>
                </div>
                <HospitalViewer25D
                  facility={activeProject.draft}
                  navGraph={activeProject.nav_graph_draft}
                  activeFloorId={activeFloorId}
                  viewMode={viewMode}
                  autoRotate={autoRotate}
                  resetSignal={resetSignal}
                  route={computedRoute}
                  selectedSpaceId={selectedSpaceId}
                  onSelectSpace={setSelectedSpaceId}
                />
              </div>

              <aside className="inspector">
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Compass size={16} color="#0f766e" />
                  <h4 style={{ margin: 0 }}>Accessible Navigation</h4>
                </div>
                <div className="field" style={{ marginBottom: 8 }}>
                  <label>Start Node</label>
                  <select className="select" value={startNodeId} onChange={(e) => setStartNodeId(e.target.value)}>
                    {activeProject.nav_graph_draft.nodes.map((n) => (
                      <option key={n.id} value={n.id}>{n.label ?? n.id}</option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ marginBottom: 8 }}>
                  <label>Destination</label>
                  <select className="select" value={goalNodeId} onChange={(e) => setGoalNodeId(e.target.value)}>
                    {activeProject.nav_graph_draft.nodes.map((n) => (
                      <option key={n.id} value={n.id}>{n.label ?? n.id}</option>
                    ))}
                  </select>
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, cursor: "pointer" }}>
                  <input type="checkbox" checked={stepFreeOnly} onChange={(e) => setStepFreeOnly(e.target.checked)} />
                  Step-free / Wheelchair route only
                </label>

                {computedRoute ? (
                  computedRoute.found ? (
                    <>
                      <div className="notice notice-success">
                        <strong>{computedRoute.totalDistanceM.toFixed(1)} m</strong> · ~{Math.round(computedRoute.totalTimeS)} s · {computedRoute.floorChanges} floor change(s) · {computedRoute.stepFree ? "Step-free" : "Uses stairs"}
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
                    <div className="notice notice-danger">No route found matching the selected accessibility constraints.</div>
                  )
                ) : (
                  <div className="notice notice-info">Choose two different nodes to compute an A* route on the canonical navigation graph.</div>
                )}
                <button className="btn btn-primary btn-sm" style={{ marginTop: "auto" }} onClick={() => setRoute("publish")}>
                  Review &amp; Publish →
                </button>
              </aside>
            </div>
          )}

          {/* PUBLISH */}
          {route === "publish" && activeProject && (
            <div className="grid-2">
              <div className="card">
                <h3 style={{ margin: "0 0 12px" }}>Publish Gate</h3>
                {publishBlockers.length > 0 ? (
                  <div className="notice notice-danger" style={{ marginBottom: 14 }}>
                    <strong>Publishing blocked:</strong>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {publishBlockers.map((b, i) => <li key={i}>{b}</li>)}
                    </ul>
                  </div>
                ) : (
                  <div className="notice notice-success" style={{ marginBottom: 14 }}>
                    All blocking checks passed. Publishing will create an immutable versioned bundle with SHA-256 checksums without altering your draft.
                  </div>
                )}

                <div style={{ display: "flex", gap: 10 }}>
                  <button className="btn btn-primary" disabled={publishBlockers.length > 0} onClick={() => void handlePublish()}>
                    <Rocket size={15} /> Publish Immutable Bundle
                  </button>
                  {activeProject.published.length > 0 && (
                    <button className="btn" onClick={handleDownloadSnapshot}>
                      <Download size={15} /> Download Latest JSON
                    </button>
                  )}
                </div>

                {publishMessage && <div className="notice notice-info" style={{ marginTop: 12 }}>{publishMessage}</div>}

                {activeProject.published.length > 0 && (
                  <div style={{ marginTop: 18 }}>
                    <h4 style={{ margin: "0 0 8px" }}>Published Versions</h4>
                    {activeProject.published.map((snap) => (
                      <div key={snap.version_id} style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 8, marginBottom: 8 }}>
                        <div style={{ fontWeight: 600 }}>{snap.version_id}</div>
                        <div className="mono" style={{ fontSize: 10.5, color: "var(--text-subtle)" }}>
                          facility sha256: {snap.manifest.files.facility.sha256.slice(0, 20)}…
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card">
                <h3 style={{ margin: "0 0 12px" }}>Verified QR Anchors</h3>
                {activeProject.qr_anchors_draft.anchors.length === 0 ? (
                  <div style={{ fontSize: 13, color: "var(--text-subtle)" }}>No QR anchors registered yet.</div>
                ) : (
                  <div className="grid-3">
                    {activeProject.qr_anchors_draft.anchors.map((a) => (
                      <QrCard key={a.id} value={a.qr_url} label={a.short_code} sublabel={a.floor_id} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          </div>
        </main>
      </div>
    </div>
  );
}
