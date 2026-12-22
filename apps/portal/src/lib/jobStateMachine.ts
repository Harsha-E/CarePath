/**
 * Formal WP-2 job state machine + file validation + adapter routing helpers.
 * Mirrors the approved WP-2 specification.
 */

import type { InputFormat, JobStage, JobState, ProcessingErrorEnvelope } from "./types.ts";

export const ALLOWED_TRANSITIONS: Record<JobState, JobState[]> = {
  uploaded: ["validating", "cancelled"],
  validating: ["queued", "validation_failed", "cancelled"],
  validation_failed: [],
  queued: ["parsing", "failed_retryable", "cancelled"],
  parsing: ["extracting_geometry", "failed_retryable", "failed_terminal", "cancelled"],
  extracting_geometry: ["generating_model", "failed_retryable", "failed_terminal", "cancelled"],
  generating_model: ["completed", "failed_retryable", "failed_terminal", "cancelled"],
  completed: [],
  failed_retryable: ["queued", "failed_terminal", "cancelled"],
  failed_terminal: ["queued"],
  cancelled: [],
};

export const STATE_TO_STAGE: Record<JobState, JobStage> = {
  uploaded: "upload",
  validating: "validate",
  validation_failed: "validate",
  queued: "queue",
  parsing: "parse",
  extracting_geometry: "geometry",
  generating_model: "model",
  completed: "done",
  failed_retryable: "parse",
  failed_terminal: "parse",
  cancelled: "queue",
};

export function canTransition(from: JobState, to: JobState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function isTerminalState(state: JobState): boolean {
  return (
    state === "completed" ||
    state === "validation_failed" ||
    state === "failed_terminal" ||
    state === "cancelled"
  );
}

export const ADAPTER_BY_FORMAT: Record<InputFormat, string> = {
  dxf: "parser-ezdxf",
  svg: "parser-svgelements",
  pdf_vector: "parser-pdfplumber",
  pdf_raster: "parser-pypdfium2",
  png: "geom-opencv",
  jpg: "geom-opencv",
};

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

export interface FileValidationOutcome {
  ok: boolean;
  detectedFormat: InputFormat | null;
  error: ProcessingErrorEnvelope | null;
}

/**
 * Validate filename, size, and basic format compatibility (blocks proprietary .dwg in v1).
 */
export function validateUploadedFileMeta(
  filename: string,
  sizeBytes: number,
  contentPreviewText?: string
): FileValidationOutcome {
  const lower = filename.trim().toLowerCase();
  if (!lower) {
    return {
      ok: false,
      detectedFormat: null,
      error: {
        code: "INVALID_FILENAME",
        message: "Filename cannot be empty.",
        retryable: false,
        stage: "validate",
      },
    };
  }
  if (sizeBytes <= 0) {
    return {
      ok: false,
      detectedFormat: null,
      error: {
        code: "EMPTY_FILE",
        message: "Uploaded file is empty (0 bytes).",
        retryable: false,
        stage: "validate",
      },
    };
  }
  if (sizeBytes > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      detectedFormat: null,
      error: {
        code: "FILE_TOO_LARGE",
        message: `File exceeds the ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB portal limit.`,
        retryable: false,
        stage: "validate",
        details: { size_bytes: sizeBytes, max_bytes: MAX_UPLOAD_BYTES },
      },
    };
  }
  if (lower.endsWith(".dwg")) {
    return {
      ok: false,
      detectedFormat: null,
      error: {
        code: "UNSUPPORTED_FORMAT",
        message: "Proprietary .dwg files are not supported in v1. Please export as .dxf or vector .pdf.",
        retryable: false,
        stage: "validate",
        details: { detected_ext: ".dwg" },
      },
    };
  }

  let detectedFormat: InputFormat | null = null;
  if (lower.endsWith(".dxf")) detectedFormat = "dxf";
  else if (lower.endsWith(".svg")) detectedFormat = "svg";
  else if (lower.endsWith(".pdf")) detectedFormat = "pdf_vector";
  else if (lower.endsWith(".png")) detectedFormat = "png";
  else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) detectedFormat = "jpg";

  if (!detectedFormat) {
    return {
      ok: false,
      detectedFormat: null,
      error: {
        code: "UNSUPPORTED_FORMAT",
        message: "Supported formats: .dxf, .svg, .pdf, .png, .jpg.",
        retryable: false,
        stage: "validate",
      },
    };
  }

  // Block dangerous active script content in SVGs (zero-trust sanitation gate).
  if (detectedFormat === "svg" && contentPreviewText) {
    const loweredBody = contentPreviewText.toLowerCase();
    if (loweredBody.includes("<script") || loweredBody.includes("<!entity")) {
      return {
        ok: false,
        detectedFormat: "svg",
        error: {
          code: "UNSAFE_SVG_CONTENT",
          message: "SVG contains disallowed <script> or XML entity declarations.",
          retryable: false,
          stage: "validate",
        },
      };
    }
  }

  return { ok: true, detectedFormat, error: null };
}

export async function sha256HexBrowser(data: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
