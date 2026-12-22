import { describe, expect, it, vi } from "vitest";
import {
  CameraManager,
  type CameraEnvironment,
  type MediaStreamLike,
} from "../../src/qr/CameraManager.ts";
import { QRScanner } from "../../src/qr/QRScanner.ts";

function makeFakeStream(): { stream: MediaStreamLike; stopTrack: ReturnType<typeof vi.fn> } {
  const stopTrack = vi.fn();
  const stream: MediaStreamLike = {
    getTracks: () => [{ readyState: "live", stop: stopTrack }],
  };
  return { stream, stopTrack };
}

function makeFakeDoc() {
  const listeners = new Map<string, Set<EventListener>>();
  let visibilityState = "visible";
  return {
    doc: {
      get visibilityState() {
        return visibilityState;
      },
      addEventListener: (t: string, fn: EventListener) => {
        let s = listeners.get(t);
        if (!s) {
          s = new Set();
          listeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener: (t: string, fn: EventListener) => {
        listeners.get(t)?.delete(fn);
      },
    },
    setVisibility: (state: string) => {
      visibilityState = state;
      for (const fn of [...(listeners.get("visibilitychange") ?? [])]) {
        fn(new Event("visibilitychange"));
      }
    },
    count: (t: string) => listeners.get(t)?.size ?? 0,
  };
}

describe("CameraManager & QRScanner (SIMULATED — not physical camera testing)", () => {
  it("blocks insecure HTTP contexts and missing getUserMedia", async () => {
    const insecure = new CameraManager({ isSecureContext: false });
    expect(await insecure.start()).toBeNull();
    expect(insecure.getSnapshot().status).toBe("unavailable");
    expect(insecure.getSnapshot().errorCode).toBe("INSECURE_CONTEXT");

    const unsupported = new CameraManager({ isSecureContext: true });
    expect(await unsupported.start()).toBeNull();
    expect(unsupported.getSnapshot().status).toBe("unavailable");
    expect(unsupported.getSnapshot().errorCode).toBe("UNSUPPORTED");
  });

  it("handles permission denied and missing camera errors cleanly", async () => {
    const denied = new CameraManager({
      isSecureContext: true,
      getUserMedia: async () => {
        const err = new Error("Permission denied");
        err.name = "NotAllowedError";
        throw err;
      },
    });
    expect(await denied.start()).toBeNull();
    expect(denied.getSnapshot().status).toBe("denied");
    expect(denied.getSnapshot().errorCode).toBe("PERMISSION_DENIED");

    const noCam = new CameraManager({
      isSecureContext: true,
      getUserMedia: async () => {
        const err = new Error("No camera");
        err.name = "NotFoundError";
        throw err;
      },
    });
    expect(await noCam.start()).toBeNull();
    expect(noCam.getSnapshot().status).toBe("unavailable");
    expect(noCam.getSnapshot().errorCode).toBe("DEVICE_NOT_FOUND");
  });

  it("reuses active stream without recreating it and cleans up tracks on stop/hidden", async () => {
    const { stream, stopTrack } = makeFakeStream();
    const fakeDoc = makeFakeDoc();
    const getUserMedia = vi.fn(async () => stream);
    const env: CameraEnvironment = {
      isSecureContext: true,
      getUserMedia,
      document: fakeDoc.doc,
    };

    const cam = new CameraManager(env);
    const s1 = await cam.start();
    const s2 = await cam.start();
    expect(s1).toBe(stream);
    expect(s2).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(cam.getSnapshot().status).toBe("active");

    fakeDoc.setVisibility("hidden");
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(cam.getSnapshot().hasStream).toBe(false);
    expect(fakeDoc.count("visibilitychange")).toBe(0);
    cam.dispose();
  });

  it("prefers native BarcodeDetector when qr_code is supported and debounces duplicate scans", async () => {
    let monoMs = 1000;
    const detect = vi.fn(async () => [{ rawValue: '{"v":1,"fac":"f1","ver":"v1","qra":"q1"}' }]);
    class FakeBarcodeDetector {
      static async getSupportedFormats() {
        return ["qr_code"];
      }
      detect = detect;
    }

    const loadJsQr = vi.fn();
    const scanner = new QRScanner({
      barcodeDetectorCtor: FakeBarcodeDetector,
      loadJsQr,
      duplicateDebounceMs: 3000,
      nowMonotonicMs: () => monoMs,
    });

    const first = await scanner.scanFrame({ source: {} });
    expect(first?.engine).toBe("barcode_detector");
    expect(loadJsQr).not.toHaveBeenCalled();

    // Duplicate inside 3000 ms window is suppressed.
    monoMs = 2000;
    expect(await scanner.scanFrame({ source: {} })).toBeNull();

    // After debounce window expires, scan is accepted again.
    monoMs = 4500;
    expect((await scanner.scanFrame({ source: {} }))?.rawText).toContain("q1");
    scanner.dispose();
  });

  it("falls back lazily to jsqr when BarcodeDetector is unavailable and handles unsupported state", async () => {
    const fakeDecoder = vi.fn(() => ({ data: '{"v":1,"fac":"fac_citygen_01","ver":"ver_0001","qra":"qra_001"}' }));
    const scanner = new QRScanner({
      barcodeDetectorCtor: null,
      loadJsQr: async () => fakeDecoder,
    });

    const result = await scanner.scanFrame({
      imageData: { data: new Uint8ClampedArray(4 * 4 * 4), width: 4, height: 4 },
    });
    expect(result?.engine).toBe("jsqr");
    expect(fakeDecoder).toHaveBeenCalledTimes(1);

    const unavailableScanner = new QRScanner({
      barcodeDetectorCtor: null,
      loadJsQr: async () => {
        throw new Error("Decoder unavailable");
      },
    });
    expect(await unavailableScanner.initialize()).toBe("unavailable");
    expect(await unavailableScanner.scanFrame({ source: {} })).toBeNull();
    scanner.dispose();
    unavailableScanner.dispose();
  });
});
