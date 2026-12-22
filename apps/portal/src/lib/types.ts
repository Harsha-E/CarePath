/**
 * Portal domain types built directly on top of canonical CP-0 contracts.
 */

import type {
  BundleManifest,
  FacilityModel,
  NavigationGraph,
  QrAnchorCollection,
  SearchIndex,
} from "../../../../contracts/ts/index.ts";

export type JobState =
  | "uploaded"
  | "validating"
  | "validation_failed"
  | "queued"
  | "parsing"
  | "extracting_geometry"
  | "generating_model"
  | "completed"
  | "failed_retryable"
  | "failed_terminal"
  | "cancelled";

export type JobStage = "upload" | "validate" | "queue" | "parse" | "geometry" | "model" | "done";

export type InputFormat = "dxf" | "svg" | "pdf_vector" | "pdf_raster" | "png" | "jpg";

export interface ProcessingErrorEnvelope {
  code: string;
  message: string;
  retryable: boolean;
  stage: JobStage;
  details?: Record<string, unknown>;
}

export interface ProcessingJob {
  job_id: string;
  tenant_id: string;
  facility_id: string;
  floor_id: string;
  source_id: string;
  filename: string;
  size_bytes: number;
  sha256: string;
  detected_format: InputFormat | null;
  adapter_id: string | null;
  state: JobState;
  stage: JobStage;
  progress_pct: number;
  attempt: number;
  max_attempts: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  error: ProcessingErrorEnvelope | null;
  logs: Array<{ timestamp: string; message: string }>;
}

export interface AuthUser {
  id: string;
  tenant_id: string;
  hospital_name: string;
  name: string;
  email: string;
  role: "admin" | "editor" | "viewer";
  onboarded: boolean;
}

export interface PublishedSnapshot {
  version_id: string;
  published_at: string;
  published_by: string;
  manifest: BundleManifest;
  facility: FacilityModel;
  nav_graph: NavigationGraph;
  qr_anchors: QrAnchorCollection;
  search_index: SearchIndex;
  share_url: string;
}

export interface HospitalProject {
  id: string;
  tenant_id: string;
  name: string;
  address: string;
  created_at: string;
  updated_at: string;
  draft: FacilityModel;
  nav_graph_draft: NavigationGraph;
  qr_anchors_draft: QrAnchorCollection;
  jobs: ProcessingJob[];
  published: PublishedSnapshot[];
  history: Array<{ id: string; timestamp: string; actor: string; summary: string }>;
}

export type PortalRoute =
  | "dashboard"
  | "upload"
  | "jobs"
  | "editor"
  | "viewer"
  | "publish";
