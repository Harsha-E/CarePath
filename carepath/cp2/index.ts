export {
  DEG_TO_RAD,
  RAD_TO_DEG,
  clamp,
  convertQrFacingToVisitorHeading,
  convertTrueToFacilityHeading,
  magneticToTrueHeading,
  norm360,
  smoothstep,
  toContractHeadingReference,
  wrapDeltaDeg,
} from "./angles.ts";
export {
  DEFAULT_UNCALIBRATED_CP2_CONFIG,
  mergeCp2Config,
  validateCp2Config,
  type Cp2Config,
} from "./config.ts";
export { CarePathCp2Error, type CarePathCp2ErrorCode } from "./errors.ts";
export { alignHeadingObservation, type FrameAlignResult } from "./frameAligner.ts";
export {
  remapScreenAngle,
  SensorCalibrationState,
  type AzimuthResult,
} from "./calibration.ts";
export { AdaptiveComplementaryHeadingFilter } from "./headingFusion.ts";
export { HeadingEngine, type HeadingEngineOptions } from "./headingEngine.ts";
export { ReplaySensorSource } from "./replaySource.ts";
export {
  AndroidPwaSensorAdapter,
  normalizeDeviceMotionGyro,
  normalizeScreenAngle,
  type AndroidPwaEventHost,
  type BrowserDeviceMotionLike,
} from "./androidPwaSensorAdapter.ts";
export {
  AndroidNativeBridgeAdapter,
  type NativeBridgeErrorCode,
  type NativeBridgeState,
  type NativeSensorBatchV1,
  type NativeSensorBridgeHost,
  type NativeSensorSampleV1,
} from "./androidNativeBridgeAdapter.ts";
export type {
  FacilityOrientationContext,
  HeadingDiagnosticEvent,
  HeadingEstimate,
  HeadingFrame,
  HeadingFusionFilter,
  HeadingObservation,
  HeadingSource,
  MagAccuracy,
  OsHeadingReading,
  QrHeadingEvidence,
  RawSensorSample,
  ScreenAngleDeg,
  SensorCapabilities,
  SensorFrameSource,
  Vec3,
  VerifiedQrHeadingPrior,
} from "./types.ts";
