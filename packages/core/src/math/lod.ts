/** Standard Cesium / OGC 3D Tiles default maximumScreenSpaceError (pixels). */
export const DEFAULT_SSE = 16;
/** Reference viewport height (pixels) for distance-mode <-> geometricError conversion. */
export const DEFAULT_VIEWPORT_HEIGHT = 1080;
/** Reference vertical field-of-view (degrees) for distance-mode conversion. */
export const DEFAULT_FOV_DEG = 60;

export interface S3mRangeInput {
  /** S3M rangeMode: 0 = DistanceFromEyePoint (m), 1 = PixelSizeOnScreen (px), 2 = GeometricError (m). */
  readonly rangeMode: 0 | 1 | 2;
  /** S3M rangeValue threshold. */
  readonly rangeValue: number;
  /** Bounding sphere radius of the tile in meters. */
  readonly radius: number;
  /** Target SSE threshold (default 16). */
  readonly sse?: number;
  /** Reference viewport height in pixels (used when rangeMode === 0). */
  readonly viewportHeight?: number;
  /** Reference vertical FOV in degrees (used when rangeMode === 0). */
  readonly fovDeg?: number;
}

/**
 * Convert S3M LOD rangeMode/rangeValue to OGC 3D Tiles `geometricError` (meters).
 */
export function rangeToGeometricError(input: S3mRangeInput): number {
  const sse = input.sse ?? DEFAULT_SSE;
  if (!Number.isFinite(input.rangeValue) || input.rangeValue <= 0) {
    return 0;
  }
  if (input.rangeMode === 2) {
    // S3M 3.0 GeometricError mode is already expressed in meters
    return input.rangeValue;
  }
  if (input.rangeMode === 1) {
    // PixelSizeOnScreen: pix = (2*radius*H)/(d*2*tan(fov/2)) > R_px  <=>  SSE = (GE*H)/(d*2*tan(fov/2)) > sse
    if (!Number.isFinite(input.radius) || input.radius <= 0) return 0;
    return (sse * 2 * input.radius) / input.rangeValue;
  }
  // DistanceFromEyePoint: d < D_m  <=>  GE = sse * D_m * 2 * tan(fov/2) / H
  const h = input.viewportHeight ?? DEFAULT_VIEWPORT_HEIGHT;
  const fovRad = ((input.fovDeg ?? DEFAULT_FOV_DEG) * Math.PI) / 180;
  return (sse * input.rangeValue * 2 * Math.tan(fovRad * 0.5)) / h;
}

/** Inverse conversion: OGC 3D Tiles `geometricError` -> S3M PixelSizeOnScreen (`rangeMode = 1`). */
export function geometricErrorToPixelSize(
  geometricError: number,
  radius: number,
  sse = DEFAULT_SSE,
): number {
  if (!Number.isFinite(geometricError) || geometricError <= 0 || radius <= 0) return 0;
  return (sse * 2 * radius) / geometricError;
}

/** Inverse conversion: OGC 3D Tiles `geometricError` -> S3M DistanceFromEyePoint (`rangeMode = 0`). */
export function geometricErrorToDistance(
  geometricError: number,
  sse = DEFAULT_SSE,
  viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
  fovDeg = DEFAULT_FOV_DEG,
): number {
  if (!Number.isFinite(geometricError) || geometricError <= 0) return 0;
  const fovRad = (fovDeg * Math.PI) / 180;
  return (geometricError * viewportHeight) / (sse * 2 * Math.tan(fovRad * 0.5));
}

export interface LodNodeError {
  geometricError: number;
  readonly children: readonly LodNodeError[];
}

/**
 * Bottom-up enforcement of OGC 3D Tiles LOD invariants:
 * 1. Leaf tiles always have `geometricError = 0`.
 * 2. Every parent satisfies `parent.geometricError >= max(child.geometricError)`.
 */
export function enforceMonotonicGeometricError(node: LodNodeError): number {
  if (node.children.length === 0) {
    node.geometricError = 0;
    return 0;
  }
  let maxChild = 0;
  for (const child of node.children) {
    const childGe = enforceMonotonicGeometricError(child);
    if (childGe > maxChild) maxChild = childGe;
  }
  if (!Number.isFinite(node.geometricError) || node.geometricError < maxChild) {
    node.geometricError = maxChild;
  }
  return node.geometricError;
}
