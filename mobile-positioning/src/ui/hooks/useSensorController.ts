import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SensorManager } from "../../sensors/SensorManager.ts";
import type { PositioningLifecycleState } from "../../types/lifecycle.ts";
import type { SensorDiagnosticsSnapshot } from "../../types/sensors.ts";

export interface SensorControllerState {
  diagnostics: SensorDiagnosticsSnapshot;
  lifecycleState: PositioningLifecycleState;
  requestPermissions: () => Promise<void>;
  startSensors: () => void;
  stopSensors: () => void;
}

function derivePhase1Lifecycle(
  diag: SensorDiagnosticsSnapshot
): PositioningLifecycleState {
  if (!diag.capabilities.isSecureContext) {
    return "SENSOR_UNAVAILABLE";
  }
  const hasAnySupported =
    diag.capabilities.deviceMotionSupported ||
    diag.capabilities.deviceOrientationSupported;
  if (!hasAnySupported) {
    return "SENSOR_UNAVAILABLE";
  }
  if (
    diag.permissions.motion === "denied" &&
    diag.permissions.orientation === "denied"
  ) {
    return "SENSOR_UNAVAILABLE";
  }
  if (
    diag.permissions.motion === "prompt" ||
    diag.permissions.orientation === "prompt"
  ) {
    return "WAITING_FOR_PERMISSION";
  }
  if (diag.isRunning) {
    // Phase 1 has no QR initialization or PDR tracking yet.
    return "WAITING_FOR_QR";
  }
  return "UNINITIALIZED";
}

export function useSensorController(): SensorControllerState {
  const managerRef = useRef<SensorManager | null>(null);
  if (!managerRef.current) {
    managerRef.current = new SensorManager();
  }

  const [diagnostics, setDiagnostics] = useState<SensorDiagnosticsSnapshot>(() =>
    managerRef.current!.getDiagnostics()
  );

  useEffect(() => {
    const manager = managerRef.current!;
    const unsub = manager.subscribe({
      onDiagnostics: (snapshot) => setDiagnostics(snapshot),
    });
    return () => {
      unsub();
      // Stop acquisition on cleanup (safe across React 18 StrictMode double-mount).
      manager.stop();
    };
  }, []);

  const requestPermissions = useCallback(async () => {
    await managerRef.current!.requestPermissions();
  }, []);

  const startSensors = useCallback(() => {
    managerRef.current!.start();
  }, []);

  const stopSensors = useCallback(() => {
    managerRef.current!.stop();
  }, []);

  const lifecycleState = useMemo(
    () => derivePhase1Lifecycle(diagnostics),
    [diagnostics]
  );

  return {
    diagnostics,
    lifecycleState,
    requestPermissions,
    startSensors,
    stopSensors,
  };
}
