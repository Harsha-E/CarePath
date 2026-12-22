import type { CameraErrorCode, CameraSnapshot, CameraStatus } from "../types/qr.ts";

export interface MediaStreamTrackLike {
  readyState?: string;
  stop(): void;
}

export interface MediaStreamLike {
  getTracks(): MediaStreamTrackLike[];
  getVideoTracks?(): MediaStreamTrackLike[];
}

export interface CameraEnvironment {
  isSecureContext: boolean;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>;
  document?: {
    visibilityState: string;
    addEventListener(type: string, listener: EventListener): void;
    removeEventListener(type: string, listener: EventListener): void;
  };
}

function createBrowserCameraEnv(): CameraEnvironment {
  if (typeof window === "undefined") {
    return { isSecureContext: false };
  }
  const md = window.navigator?.mediaDevices;
  return {
    isSecureContext: window.isSecureContext !== false,
    getUserMedia:
      typeof md?.getUserMedia === "function"
        ? (constraints) => md.getUserMedia(constraints)
        : undefined,
    document:
      typeof document !== "undefined"
        ? {
            get visibilityState() {
              return document.visibilityState;
            },
            addEventListener: document.addEventListener.bind(document),
            removeEventListener: document.removeEventListener.bind(document),
          }
        : undefined,
  };
}

function classifyCameraError(err: unknown): {
  code: CameraErrorCode;
  status: CameraStatus;
  message: string;
} {
  const name =
    err && typeof err === "object" && "name" in err
      ? String((err as { name: unknown }).name)
      : "";
  const msg = err instanceof Error ? err.message : String(err);

  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return {
      code: "PERMISSION_DENIED",
      status: "denied",
      message: "Camera permission was denied. Enable camera access or use manual start.",
    };
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return {
      code: "DEVICE_NOT_FOUND",
      status: "unavailable",
      message: "No compatible camera hardware was found on this device.",
    };
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return {
      code: "STREAM_ERROR",
      status: "error",
      message: "Camera is busy or could not be opened.",
    };
  }
  return {
    code: "STREAM_ERROR",
    status: "error",
    message: msg || "Unexpected camera error.",
  };
}

/**
 * Manages on-demand rear-camera access for event-driven QR scanning.
 *
 * Guarantees:
 * - Requires secure HTTPS context.
 * - Reuses an active stream rather than creating duplicates.
 * - Never requests audio.
 * - Stops every MediaStreamTrack on stop(), visibility hidden, or dispose().
 * - Never records, buffers, or uploads video frames.
 */
export class CameraManager {
  private readonly env: CameraEnvironment;
  private stream: MediaStreamLike | null = null;
  private status: CameraStatus = "idle";
  private errorCode: CameraErrorCode | null = null;
  private errorMessage: string | null = null;
  private inFlightStart: Promise<MediaStreamLike | null> | null = null;
  private readonly listeners = new Set<(snap: CameraSnapshot) => void>();
  private visibilityAttached = false;
  private readonly boundVisibilityChange: EventListener;

  constructor(env?: CameraEnvironment) {
    this.env = env ?? createBrowserCameraEnv();
    this.boundVisibilityChange = () => {
      if (this.env.document?.visibilityState === "hidden") {
        this.stop();
      }
    };
  }

  getStream(): MediaStreamLike | null {
    return this.stream;
  }

  getSnapshot(): CameraSnapshot {
    return {
      status: this.status,
      hasStream: this.stream !== null,
      errorCode: this.errorCode,
      errorMessage: this.errorMessage,
    };
  }

  subscribe(listener: (snap: CameraSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  async start(): Promise<MediaStreamLike | null> {
    // Reuse active healthy stream — never create duplicate streams.
    if (this.stream && this.isStreamLive(this.stream)) {
      return this.stream;
    }

    if (this.inFlightStart) {
      return this.inFlightStart;
    }

    if (!this.env.isSecureContext) {
      this.setState(
        "unavailable",
        "INSECURE_CONTEXT",
        "HTTPS is required for camera access."
      );
      return null;
    }

    if (!this.env.getUserMedia) {
      this.setState(
        "unavailable",
        "UNSUPPORTED",
        "Browser does not support camera access (getUserMedia unavailable)."
      );
      return null;
    }

    this.setState("requesting", null, null);
    const requestPromise = this.acquireStream();
    this.inFlightStart = requestPromise;
    try {
      return await requestPromise;
    } finally {
      this.inFlightStart = null;
    }
  }

  stop(): void {
    if (this.visibilityAttached && this.env.document) {
      this.env.document.removeEventListener(
        "visibilitychange",
        this.boundVisibilityChange
      );
      this.visibilityAttached = false;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors during cleanup.
        }
      }
      this.stream = null;
    }

    if (
      this.status === "active" ||
      this.status === "requesting" ||
      this.status === "error"
    ) {
      this.setState("stopped", null, null);
    } else if (this.status === "idle") {
      this.emit();
    }
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }

  private async acquireStream(): Promise<MediaStreamLike | null> {
    try {
      const stream = await this.env.getUserMedia!({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });

      this.stream = stream;
      if (this.env.document && !this.visibilityAttached) {
        this.env.document.addEventListener(
          "visibilitychange",
          this.boundVisibilityChange
        );
        this.visibilityAttached = true;
      }
      this.setState("active", null, null);
      return stream;
    } catch (err) {
      const classified = classifyCameraError(err);
      this.stream = null;
      this.setState(classified.status, classified.code, classified.message);
      return null;
    }
  }

  private isStreamLive(stream: MediaStreamLike): boolean {
    const tracks = stream.getTracks();
    if (tracks.length === 0) return false;
    return tracks.some((t) => t.readyState !== "ended");
  }

  private setState(
    status: CameraStatus,
    errorCode: CameraErrorCode | null,
    errorMessage: string | null
  ): void {
    this.status = status;
    this.errorCode = errorCode;
    this.errorMessage = errorMessage;
    this.emit();
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
