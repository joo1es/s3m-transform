import type { Mat4, Vec3 } from './types.ts';

/** Unit quaternion [x, y, z, w]. */
export type Quat4 = readonly [number, number, number, number];

export interface TrsTransform {
  readonly translation: Vec3;
  readonly rotation: Quat4;
  readonly scale: Vec3;
}

/**
 * Convert an S3M row-major 3x4 instance matrix (12 floats starting at `offset`)
 * into a standard column-major 4x4 Mat4.
 */
export function s3mRowMajor3x4ToMat4(buf: ArrayLike<number>, offset = 0): Mat4 {
  const m00 = buf[offset + 0]!, m01 = buf[offset + 1]!, m02 = buf[offset + 2]!, m03 = buf[offset + 3]!;
  const m10 = buf[offset + 4]!, m11 = buf[offset + 5]!, m12 = buf[offset + 6]!, m13 = buf[offset + 7]!;
  const m20 = buf[offset + 8]!, m21 = buf[offset + 9]!, m22 = buf[offset + 10]!, m23 = buf[offset + 11]!;
  // Column-major order: col0, col1, col2, col3
  return [
    m00, m10, m20, 0,
    m01, m11, m21, 0,
    m02, m12, m22, 0,
    m03, m13, m23, 1,
  ];
}

/**
 * Decompose a column-major 4x4 affine matrix into Translation, Rotation (unit quaternion [x,y,z,w]), and Scale.
 * Handles negative determinants (mirroring) cleanly by negating scale X.
 */
export function decomposeMat4Trs(m: Mat4): TrsTransform {
  const tx = m[12];
  const ty = m[13];
  const tz = m[14];

  let sx = Math.hypot(m[0], m[1], m[2]);
  const sy = Math.hypot(m[4], m[5], m[6]);
  const sz = Math.hypot(m[8], m[9], m[10]);

  // Check determinant of upper-left 3x3 for reflection
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]);
  if (det < 0) sx = -sx;

  const invSx = Math.abs(sx) > 1e-12 ? 1 / sx : 0;
  const invSy = Math.abs(sy) > 1e-12 ? 1 / sy : 0;
  const invSz = Math.abs(sz) > 1e-12 ? 1 / sz : 0;

  // Orthonormal rotation matrix elements r[row][col]
  const r00 = m[0] * invSx, r10 = m[1] * invSx, r20 = m[2] * invSx;
  const r01 = m[4] * invSy, r11 = m[5] * invSy, r21 = m[6] * invSy;
  const r02 = m[8] * invSz, r12 = m[9] * invSz, r22 = m[10] * invSz;

  // Shepperd's method: rotation matrix -> unit quaternion [x, y, z, w]
  const trace = r00 + r11 + r22;
  let qx: number, qy: number, qz: number, qw: number;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    qw = 0.25 / s;
    qx = (r21 - r12) * s;
    qy = (r02 - r20) * s;
    qz = (r10 - r01) * s;
  } else if (r00 > r11 && r00 > r22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-15, 1.0 + r00 - r11 - r22));
    qw = (r21 - r12) / s;
    qx = 0.25 * s;
    qy = (r01 + r10) / s;
    qz = (r02 + r20) / s;
  } else if (r11 > r22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-15, 1.0 + r11 - r00 - r22));
    qw = (r02 - r20) / s;
    qx = (r01 + r10) / s;
    qy = 0.25 * s;
    qz = (r12 + r21) / s;
  } else {
    const s = 2.0 * Math.sqrt(Math.max(1e-15, 1.0 + r22 - r00 - r11));
    qw = (r10 - r01) / s;
    qx = (r02 + r20) / s;
    qy = (r12 + r21) / s;
    qz = 0.25 * s;
  }

  const qLen = Math.hypot(qx, qy, qz, qw);
  const rotation: Quat4 =
    qLen > 1e-12 ? [qx / qLen, qy / qLen, qz / qLen, qw / qLen] : [0, 0, 0, 1];

  return {
    translation: [tx, ty, tz],
    rotation,
    scale: [sx, sy, sz],
  };
}

/** Compose a column-major 4x4 matrix from TRS (inverse of decomposeMat4Trs). */
export function composeMat4Trs(trs: TrsTransform): Mat4 {
  const [tx, ty, tz] = trs.translation;
  const [x, y, z, w] = trs.rotation;
  const [sx, sy, sz] = trs.scale;

  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;

  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
