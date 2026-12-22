import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { QrAnchor } from "../../contracts/reexports.ts";
import { HeadingPipeline } from "../../pdr/HeadingPipeline.ts";
import { PositioningPipeline } from "../../pdr/PositioningPipeline.ts";
import { StepPipeline } from "../../pdr/StepPipeline.ts";
import {
  MOCK_MANIFEST_URL,
  MockBundleProvider,
} from "../../qr/MockBundleProvider.ts";
import { PositionCorrectionManager } from "../../qr/PositionCorrectionManager.ts";
import { QRAnchorResolver } from "../../qr/QRAnchorResolver.ts";
import { SensorManager } from "../../sensors/SensorManager.ts";
import type {
  HeadingReference,
  HeadingSnapshot,
} from "../../types/heading.ts";
import type { PositioningLifecycleState } from "../../types/lifecycle.ts";
import type {
  PoseInitParams,
  PositioningPipelineSnapshot,
} from "../../types/pdr.ts";
import type {
  AnchorCorrectionResult,
  QrRelocalizationDiagnostics,
} from "../../types/qr.ts";
import type { SensorDiagnosticsSnapshot } from "../../types/sensors.ts";
import type {
  StepCalibrationResult,
  StepPipelineSnapshot,
} from "../../types/steps.ts";

export interface SensorControllerState {
  diagnostics: SensorDiagnosticsSnapshot;
  steps: StepPipelineSnapshot;
  heading: HeadingSnapshot;
  positioning: PositioningPipelineSnapshot;
  qrDiagnostics: QrRelocalizationDiagnostics;
  mockAnchors: ReadonlyArray<QrAnchor>;
  bundleSourceMode: "mock_fixture" | "live_bundle" | "none";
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
  initializeManualPin: (params: PoseInitParams) => void;
  resetPositioning: () => void;
  processPhysicalQr: (rawText: string) => AnchorCorrectionResult;
  simulateMockQr: (anchor: QrAnchor) => AnchorCorrectionResult;
}

function deriveOverallLifecycle(
  diag: SensorDiagnosticsSnapshot,
  pos: PositioningPipelineSnapshot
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
  if (pos.diagnostics.isInitialized) {
    return pos.diagnostics.lifecycleState;
  }
  if (diag.isRunning) {
    return "WAITING_FOR_QR";
  }
  return "UNINITIALIZED";
}

export function useSensorController(): SensorControllerState {
  const managerRef = useRef<SensorManager | null>(null);
  const stepPipelineRef = useRef<StepPipeline | null>(null);
  const headingPipelineRef = useRef<HeadingPipeline | null>(null);
  const positioningPipelineRef = useRef<PositioningPipeline | null>(null);
  const bundleProviderRef = useRef<MockBundleProvider | null>(null);
  const correctionManagerRef = useRef<PositionCorrectionManager | null>(null);

  if (!managerRef.current) managerRef.current = new SensorManager();
  if (!stepPipelineRef.current) stepPipelineRef.current = new StepPipeline();
  if (!headingPipelineRef.current) headingPipelineRef.current = new HeadingPipeline();
  if (!positioningPipelineRef.current) {
    positioningPipelineRef.current = new PositioningPipeline();
  }
  if (!bundleProviderRef.current) {
    bundleProviderRef.current = new MockBundleProvider();
  }
  if (!correctionManagerRef.current) {
    const resolver = new QRAnchorResolver(bundleProviderRef.current);
    correctionManagerRef.current = new PositionCorrectionManager({
      resolver,
      positioningPipeline: positioningPipelineRef.current,
      headingPipeline: headingPipelineRef.current,
    });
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
  const [positioning, setPositioning] = useState<PositioningPipelineSnapshot>(
    () => positioningPipelineRef.current!.getSnapshot()
  );
  const [qrDiagnostics, setQrDiagnostics] = useState<QrRelocalizationDiagnostics>(
    () => correctionManagerRef.current!.getDiagnostics()
  );
  const [bundleSourceMode, setBundleSourceMode] = useState<
    "mock_fixture" | "live_bundle" | "none"
  >("none");
  const mockAnchors = useMemo(
    () => bundleProviderRef.current!.getMockAnchors(),
    []
  );

  useEffect(() => {
    const manager = managerRef.current!;
    const stepPipeline = stepPipelineRef.current!;
    const headingPipeline = headingPipelineRef.current!;
    const positioningPipeline = positioningPipelineRef.current!;
    const bundleProvider = bundleProviderRef.current!;

    void bundleProvider.loadBundle(MOCK_MANIFEST_URL).then((bundle) => {
      setBundleSourceMode(bundle.sourceMode);
    });

    const unsubPositioning = positioningPipeline.subscribe({
      onSnapshot: (snapshot) => setPositioning(snapshot),
    });
    const unsubSteps = stepPipeline.subscribe({
      onStep: (step, length) => {
        positioningPipeline.processStep(
          step,
          length,
          headingPipeline.getSnapshot(),
          manager.getDiagnostics().health
        );
      },
      onSnapshot: (snapshot) => {
        headingPipeline.setWalkingState(snapshot.walkingState);
        setSteps(snapshot);
      },
    });
    const unsubHeading = headingPipeline.subscribe({
      onSnapshot: (snapshot) => {
        setHeading(snapshot);
        positioningPipeline.updateContext({
          sensorHealth: manager.getDiagnostics().health,
          heading: snapshot,
          cadenceStepsPerMin: stepPipeline.getSnapshot().cadenceStepsPerMin,
          walkingState: stepPipeline.getSnapshot().walkingState,
        });
      },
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
      onDiagnostics: (snapshot) => {
        setDiagnostics(snapshot);
        positioningPipeline.updateContext({
          sensorHealth: snapshot.health,
          heading: headingPipeline.getSnapshot(),
          cadenceStepsPerMin: stepPipeline.getSnapshot().cadenceStepsPerMin,
          walkingState: stepPipeline.getSnapshot().walkingState,
        });
      },
    });

    return () => {
      unsubSensors();
      unsubHeading();
      unsubSteps();
      unsubPositioning();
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
    positioningPipelineRef.current!.clearTrajectory();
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

  const initializeManualPin = useCallback((params: PoseInitParams) => {
    positioningPipelineRef.current!.initializePose(params);
    headingPipelineRef.current!.resetToKnownHeading(
      params.headingDeg,
      params.headingReference,
      params.headingAccuracyDeg
    );
  }, []);

  const resetPositioning = useCallback(() => {
    positioningPipelineRef.current!.reset();
    stepPipelineRef.current!.reset();
    headingPipelineRef.current!.reset();
    correctionManagerRef.current!.resetDiagnostics();
    setQrDiagnostics(correctionManagerRef.current!.getDiagnostics());
  }, []);

  const processPhysicalQr = useCallback((rawText: string) => {
    const res = correctionManagerRef.current!.processRawScan(
      rawText,
      "physical_camera"
    );
    setQrDiagnostics(correctionManagerRef.current!.getDiagnostics());
    return res;
  }, []);

  const simulateMockQr = useCallback((anchor: QrAnchor) => {
    // Pass exact fixture qr_payload through the identical production parser/resolver/transaction path.
    const res = correctionManagerRef.current!.processRawScan(
      JSON.stringify(anchor.qr_payload),
      "mock_fixture"
    );
    setQrDiagnostics(correctionManagerRef.current!.getDiagnostics());
    return res;
  }, []);

  const lifecycleState = useMemo(
    () => deriveOverallLifecycle(diagnostics, positioning),
    [diagnostics, positioning]
  );

  return {
    diagnostics,
    steps,
    heading,
    positioning,
    qrDiagnostics,
    mockAnchors,
    bundleSourceMode,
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
    initializeManualPin,
    resetPositioning,
    processPhysicalQr,
    simulateMockQr,
  };
}
