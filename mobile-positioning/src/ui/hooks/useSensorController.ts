import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HeadingPipeline } from "../../pdr/HeadingPipeline.ts";
import { StepPipeline } from "../../pdr/StepPipeline.ts";
import { SensorManager } from "../../sensors/SensorManager.ts";
import type {
  HeadingReference,
  HeadingSnapshot,
} from "../../types/heading.ts";
import type { PositioningLifecycleState } from "../../types/lifecycle.ts";
import type { SensorDiagnosticsSnapshot } from "../../types/sensors.ts";
import type {
  StepCalibrationResult,
  StepPipelineSnapshot,
} from "../../types/steps.ts";

export interface SensorControllerState {
  diagnostics: SensorDiagnosticsSnapshot;
  steps: StepPipelineSnapshot;
  heading: HeadingSnapshot;
  lifecycleState: PositioningLifecycleState;
  requestPermissions: () => Promise<void>;
  startSensors: () => void;
  stopSensors: () => void;
  resetSteps: () => void;
  setUserHeightM: (heightM: number | undefined) => void;
  startCalibration: () => void;
  finishCalibration: (knownDistanceM: number) => StepCalibrationResult;
  cancelCalibration: () => void;
  resetHeading: () => void;
  alignWalkingHeading: (headingDeg: number, reference: HeadingReference) => void;
  clearReorientationFlag: () => void;
}

function derivePhase3Lifecycle(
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
    // Phase 3 has sensors, steps, and heading only — no 2D PDR or QR fix yet.
    return "WAITING_FOR_QR";
  }
  return "UNINITIALIZED";
}

export function useSensorController(): SensorControllerState {
  const managerRef = useRef<SensorManager | null>(null);
  const stepPipelineRef = useRef<StepPipeline | null>(null);
  const headingPipelineRef = useRef<HeadingPipeline | null>(null);

  if (!managerRef.current) {
    managerRef.current = new SensorManager();
  }
  if (!stepPipelineRef.current) {
    stepPipelineRef.current = new StepPipeline();
  }
  if (!headingPipelineRef.current) {
    // Default unverified building calibration -> honest "relative" mode until
    // a verified facility bundle is loaded (Phase 5/6).
    headingPipelineRef.current = new HeadingPipeline();
  }

  const [diagnostics, setDiagnostics] = useState<SensorDiagnosticsSnapshot>(() =>
    managerRef.current!.getDiagnostics()
  );
  const [steps, setSteps] = useState<StepPipelineSnapshot>(() =>
    stepPipelineRef.current!.getSnapshot()
  );
  const [heading, setHeading] = useState<HeadingSnapshot>(() =>
    headingPipelineRef.current!.getSnapshot()
  );

  useEffect(() => {
    const manager = managerRef.current!;
    const stepPipeline = stepPipelineRef.current!;
    const headingPipeline = headingPipelineRef.current!;

    const unsubSteps = stepPipeline.subscribe({
      onSnapshot: (snapshot) => {
        headingPipeline.setWalkingState(snapshot.walkingState);
        setSteps(snapshot);
      },
    });
    const unsubHeading = headingPipeline.subscribe({
      onSnapshot: (snapshot) => setHeading(snapshot),
    });
    const unsubSensors = manager.subscribe({
      onMotion: (sample) => {
        stepPipeline.processMotion(sample);
        headingPipeline.processMotion(sample);
      },
      onOrientation: (sample) => {
        headingPipeline.processOrientation(sample);
      },
      onMagnetometer: (sample) => {
        headingPipeline.processMagnetometer(sample);
      },
      onDiagnostics: (snapshot) => setDiagnostics(snapshot),
    });

    return () => {
      unsubSensors();
      unsubHeading();
      unsubSteps();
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
    stepPipelineRef.current!.reset();
  }, []);

  const setUserHeightM = useCallback((heightM: number | undefined) => {
    stepPipelineRef.current!.configureUserHeight(heightM);
  }, []);

  const startCalibration = useCallback(() => {
    stepPipelineRef.current!.startCalibration();
  }, []);

  const finishCalibration = useCallback((knownDistanceM: number) => {
    return stepPipelineRef.current!.finishCalibration(knownDistanceM);
  }, []);

  const cancelCalibration = useCallback(() => {
    stepPipelineRef.current!.cancelCalibration();
  }, []);

  const resetHeading = useCallback(() => {
    headingPipelineRef.current!.reset();
  }, []);

  const alignWalkingHeading = useCallback(
    (headingDeg: number, reference: HeadingReference) => {
      headingPipelineRef.current!.resetToKnownHeading(headingDeg, reference);
    },
    []
  );

  const clearReorientationFlag = useCallback(() => {
    headingPipelineRef.current!.clearReorientationFlag();
  }, []);

  const lifecycleState = useMemo(
    () => derivePhase3Lifecycle(diagnostics),
    [diagnostics]
  );

  return {
    diagnostics,
    steps,
    heading,
    lifecycleState,
    requestPermissions,
    startSensors,
    stopSensors,
    resetSteps,
    setUserHeightM,
    startCalibration,
    finishCalibration,
    cancelCalibration,
    resetHeading,
    alignWalkingHeading,
    clearReorientationFlag,
  };
}
