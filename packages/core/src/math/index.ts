export type { Mat4, ObbBox, Vec3 } from './types.ts';
export {
  WGS84_A,
  WGS84_B,
  WGS84_E2,
  WGS84_F,
  eastNorthUpToFixedFrame,
  ecefToGeodetic,
  fixedFrameToEastNorthUp,
  geodeticToEcef,
  multiplyMat4,
  primeVerticalRadius,
  transformPointMat4,
} from './geo.ts';
export {
  applyRtcCentering,
  computeRtcCenter,
  convertPositionsYUpToZUp,
  convertPositionsZUpToYUp,
  yUpToZUpMatrix4,
  yUpToZUpPoint,
  zUpToYUpMatrix4,
  zUpToYUpPoint,
  type RtcCenteredPositions,
} from './axes.ts';
export {
  mergeObbs,
  obbCorners,
  obbFromMinMax,
  obbMaxCornerDeviation,
  obbRadius,
  obbTransform,
} from './obb.ts';
export {
  DEFAULT_FOV_DEG,
  DEFAULT_SSE,
  DEFAULT_VIEWPORT_HEIGHT,
  enforceMonotonicGeometricError,
  geometricErrorToDistance,
  geometricErrorToPixelSize,
  rangeToGeometricError,
  type LodNodeError,
  type S3mRangeInput,
} from './lod.ts';
export {
  composeMat4Trs,
  decomposeMat4Trs,
  s3mRowMajor3x4ToMat4,
  type Quat4,
  type TrsTransform,
} from './trs.ts';
