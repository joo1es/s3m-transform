import { multiplyMat4 } from './geo.ts';
import type { Mat4, Vec3 } from './types.ts';

/**
 * Rotation by -90° around X axis: Z-up (S3M ENU) -> Y-up (glTF 2.0).
 * Maps (x, y, z) -> (x, z, -y).
 */
const R_ZUP_TO_YUP: Mat4 = [
  1, 0, 0, 0,
  0, 0, -1, 0,
  0, 1, 0, 0,
  0, 0, 0, 1,
];

/**
 * Rotation by +90° around X axis: Y-up (glTF 2.0) -> Z-up (S3M ENU).
 * Maps (x, y, z) -> (x, -z, y).
 */
const R_YUP_TO_ZUP: Mat4 = [
  1, 0, 0, 0,
  0, 0, 1, 0,
  0, -1, 0, 0,
  0, 0, 0, 1,
];

/** Transform a single 3D point/normal from S3M Z-up to glTF Y-up: (x, y, z) -> (x, z, -y). */
export function zUpToYUpPoint(p: Vec3): Vec3 {
  return [p[0], p[2], -p[1]];
}

/** Transform a single 3D point/normal from glTF Y-up to S3M Z-up: (x, y, z) -> (x, -z, y). */
export function yUpToZUpPoint(p: Vec3): Vec3 {
  return [p[0], -p[2], p[1]];
}

/** Convert packed XYZ Float32Array positions/normals from S3M Z-up to glTF Y-up. */
export function convertPositionsZUpToYUp(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i + 2 < src.length; i += 3) {
    out[i] = src[i]!;
    out[i + 1] = src[i + 2]!;
    out[i + 2] = -src[i + 1]!;
  }
  return out;
}

/** Convert packed XYZ Float32Array positions/normals from glTF Y-up to S3M Z-up. */
export function convertPositionsYUpToZUp(src: Float32Array): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i + 2 < src.length; i += 3) {
    out[i] = src[i]!;
    out[i + 1] = -src[i + 2]!;
    out[i + 2] = src[i + 1]!;
  }
  return out;
}

/**
 * Conjugate a column-major 4x4 matrix from S3M Z-up frame into glTF Y-up frame:
 * M_gltf = R_{-90} * M_enu * R_{+90}.
 */
export function zUpToYUpMatrix4(m: Mat4): Mat4 {
  return multiplyMat4(multiplyMat4(R_ZUP_TO_YUP, m), R_YUP_TO_ZUP);
}

/**
 * Conjugate a column-major 4x4 matrix from glTF Y-up frame into S3M Z-up frame:
 * M_enu = R_{+90} * M_gltf * R_{-90}.
 */
export function yUpToZUpMatrix4(m: Mat4): Mat4 {
  return multiplyMat4(multiplyMat4(R_YUP_TO_ZUP, m), R_ZUP_TO_YUP);
}

/** Compute bounding-box center of packed XYZ coordinates in float64 precision for RTC centering. */
export function computeRtcCenter(positions: Float64Array | Float32Array): Vec3 {
  if (positions.length < 3) return [0, 0, 0];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
}

export interface RtcCenteredPositions {
  readonly localPositions: Float32Array;
  readonly translation: Vec3;
}

/**
 * Subtract float64 RTC center from world-space positions before encoding into Float32Array,
 * preserving sub-millimeter precision on large-extent urban tiles.
 */
export function applyRtcCentering(
  positions: Float64Array | Float32Array,
  center: Vec3 = computeRtcCenter(positions),
): RtcCenteredPositions {
  const [cx, cy, cz] = center;
  const localPositions = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    localPositions[i] = positions[i]! - cx;
    localPositions[i + 1] = positions[i + 1]! - cy;
    localPositions[i + 2] = positions[i + 2]! - cz;
  }
  return { localPositions, translation: [cx, cy, cz] };
}
