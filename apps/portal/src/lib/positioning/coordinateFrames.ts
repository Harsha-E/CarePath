/**
 * Explicit Coordinate Frame Transformations
 *
 * Keeps camera, device, local VIO, and CarePath facility frames STRICTLY separate.
 * Rejects unreliable pixel-to-map projections whenever intrinsics, depth, or
 * pose confidence are missing or invalid.
 */

export interface CameraIntrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  width: number;
  height: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface Pose2D {
  x: number;
  y: number;
  /** Facility heading in degrees CW from +Y (North). */
  headingDeg: number;
  valid: boolean;
  confidence: number;
}

export interface ProjectedFacilityPoint {
  ok: boolean;
  reason: string | null;
  cameraPointM: Point3D | null;
  devicePointM: Point3D | null;
  facilityX: number | null;
  facilityY: number | null;
}

/**
 * Unproject a 2D image pixel `(u, v)` with metric depth `depthM` into the
 * right-handed camera coordinate frame (+X right, +Y down, +Z forward).
 */
export function pixelToCameraPoint(
  u: number,
  v: number,
  depthM: number,
  intrinsics: CameraIntrinsics | null
): Point3D | null {
  if (!intrinsics) return null;
  if (
    !Number.isFinite(u) ||
    !Number.isFinite(v) ||
    !Number.isFinite(depthM) ||
    depthM <= 0.1 ||
    depthM > 25 ||
    intrinsics.fx <= 0 ||
    intrinsics.fy <= 0
  ) {
    return null;
  }
  return {
    x: Number((((u - intrinsics.cx) * depthM) / intrinsics.fx).toFixed(3)),
    y: Number((((v - intrinsics.cy) * depthM) / intrinsics.fy).toFixed(3)),
    z: Number(depthM.toFixed(3)),
  };
}

/** Convert camera frame (+X right, +Y down, +Z forward) to device local frame (+X right, +Y forward, +Z up). */
export function cameraToDevicePoint(cam: Point3D): Point3D {
  return { x: cam.x, y: cam.z, z: -cam.y };
}

/**
 * Transform a pixel observation directly into the CarePath facility frame (m).
 * Rejects unreliable projections explicitly instead of guessing coordinates.
 */
export function projectCameraObservationToFacility(params: {
  u: number;
  v: number;
  depthM: number;
  intrinsics: CameraIntrinsics | null;
  pose: Pose2D | null;
  minPoseConfidence?: number;
}): ProjectedFacilityPoint {
  const { u, v, depthM, intrinsics, pose, minPoseConfidence = 0.5 } = params;
  if (!intrinsics) {
    return { ok: false, reason: "MISSING_CAMERA_INTRINSICS", cameraPointM: null, devicePointM: null, facilityX: null, facilityY: null };
  }
  if (!pose || !pose.valid || pose.confidence < minPoseConfidence) {
    return { ok: false, reason: "INVALID_OR_LOW_CONFIDENCE_POSE", cameraPointM: null, devicePointM: null, facilityX: null, facilityY: null };
  }

  const camPt = pixelToCameraPoint(u, v, depthM, intrinsics);
  if (!camPt) {
    return { ok: false, reason: "INVALID_DEPTH_OR_PIXEL", cameraPointM: null, devicePointM: null, facilityX: null, facilityY: null };
  }

  const devPt = cameraToDevicePoint(camPt);
  // Rotate device horizontal vector (right=devPt.x, forward=devPt.y) by facility heading (CW from +Y)
  const rad = (pose.headingDeg * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  const dx = devPt.x * cos + devPt.y * sin;
  const dy = -devPt.x * sin + devPt.y * cos;

  return {
    ok: true,
    reason: null,
    cameraPointM: camPt,
    devicePointM: devPt,
    facilityX: Number((pose.x + dx).toFixed(3)),
    facilityY: Number((pose.y + dy).toFixed(3)),
  };
}
