import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StepPipeline } from "../../pdr/StepPipeline.ts";
import { SensorManager } from "../../sensors/SensorManager.ts";
import type { PositioningLifecycleState } from "../../types/lifecycle.ts";
import type { SensorDiagnosticsSnapshot } from "../../types/sensors.ts";
import type {
  StepCalibrationResult,
  StepPipelineSnapshot,
} from "../../types/steps.ts";

export interface SensorControllerState {
  diagnostics: SensorDiagnosticsSnapshot;
  steps: StepPipelineSnapshot;
  lifecycleState: PositioningLifecycleState;
  requestPermissions: () => Promise<void>;
  startSensors: () => void;
  stopSensors: () => void;
  resetSteps: () => void;
  setUserHeightM: (heightM: number | undefined) => void;
  startCalibration: () => void;
  finishCalibration: (knownDistanceM: number) => StepCalibrationResult;
  cancelCalibration: () => void;
}

function derivePhase2Lifecycle(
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
    // Phase 2 has step/stride estimation only — no heading fusion or QR fix yet.
    return "WAITING_FOR_QR";
  }
  return "UNINITIALIZED";
}

export function useSensorController(): SensorControllerState {
  const managerRef = useRef<SensorManager | null>(null);
  const pipelineRef = useRef<StepPipeline | null>(null);

  if (!managerRef.current) {
    managerRef.current = new SensorManager();
  }
  if (!pipelineRef.current) {
    pipelineRef.current = new StepPipeline();
  }

  const [diagnostics, setDiagnostics] = useState<SensorDiagnosticsSnapshot>(() =>
    managerRef.current!.getDiagnostics()
  );
  const [steps, setSteps] = useState<StepPipelineSnapshot>(() =>
    pipelineRef.current!.getSnapshot()
  );

  useEffect(() => {
    const manager = managerRef.current!;
    const pipeline = pipelineRef.current!;

    const unsubPipeline = pipeline.subscribe({
      onSnapshot: (snapshot) => setSteps(snapshot),
    });
    const unsubSensors = manager.subscribe({
      onMotion: (sample) => {
        pipeline.processMotion(sample);
      },
      onDiagnostics: (snapshot) => setDiagnostics(snapshot),
    });

    return () => {
      unsubSensors();
      unsubPipeline();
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

  const resetSteps = useCallback(() => {
    pipelineRef.current!.reset();
  }, []);

  const setUserHeightM = useCallback((heightM: number | undefined) => {
    pipelineRef.current!.configureUserHeight(heightM);
  }, []);

  const startCalibration = useCallback(() => {
    pipelineRef.current!.startCalibration();
  }, []);

  const finishCalibration = useCallback((knownDistanceM: number) => {
    return pipelineRef.current!.finishCalibration(knownDistanceM);
  }, []);

  const cancelCalibration = useCallback(() => {
    pipelineRef.current!.cancelCalibration();
  }, []);

  const lifecycleState = useMemo(
    () => derivePhase2Lifecycle(diagnostics),
    [diagnostics]
  );

  return {
    diagnostics,
    steps,
    lifecycleState,
    requestPermissions,
    startSensors,
    stopSensors,
    resetSteps,
    setUserHeightM,
    startCalibration,
    finishCalibration,
    cancelCalibration,
  };
}
