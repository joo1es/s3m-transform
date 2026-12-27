import type { Mat4, Vec3 } from './types.ts';

/** WGS84 semi-major axis a (meters). Aligned with s3m-three/GeoAdapter and Cesium. */
export const WGS84_A = 6378137.0;
/** WGS84 flattening f. */
export const WGS84_F = 1 / 298.257223563;
/** WGS84 semi-minor axis b (meters). */
export const WGS84_B = WGS84_A * (1 - WGS84_F);
/** WGS84 first eccentricity squared e² = 2f - f². */
export const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Prime vertical radius of curvature N(φ) = a / sqrt(1 - e² sin²φ). */
export function primeVerticalRadius(latRad: number): number {
  const s = Math.sin(latRad);
  return WGS84_A / Math.sqrt(1 - WGS84_E2 * s * s);
}

/**
 * Convert WGS84 geodetic coordinates (lonDeg, latDeg, ellipsoidal height in meters)
 * to Earth-Centered Earth-Fixed (ECEF) Cartesian coordinates [X, Y, Z] in meters.
 */
export function geodeticToEcef(lonDeg: number, latDeg: number, height = 0): Vec3 {
  const lon = lonDeg * DEG_TO_RAD;
  const lat = latDeg * DEG_TO_RAD;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const n = primeVerticalRadius(lat);

  const x = (n + height) * cosLat * cosLon;
  const y = (n + height) * cosLat * sinLon;
  const z = (n * (1 - WGS84_E2) + height) * sinLat;
  return [x, y, z];
}

/**
 * Convert ECEF Cartesian coordinates (meters) to WGS84 geodetic [lonDeg, latDeg, height].
 * Uses Bowring initial estimate + iterative refinement (< 1e-9 deg / < 1e-6 m across all latitudes).
 */
export function ecefToGeodetic(x: number, y: number, z: number): Vec3 {
  const p = Math.hypot(x, y);
  const lon = Math.atan2(y, x);

  if (p < 1e-12) {
    const latDeg = z >= 0 ? 90 : -90;
    const height = Math.abs(z) - WGS84_B;
    return [lon * RAD_TO_DEG, latDeg, height];
  }

  // Bowring initial latitude approximation
  const ep2 = (WGS84_A * WGS84_A - WGS84_B * WGS84_B) / (WGS84_B * WGS84_B);
  const theta = Math.atan2(z * WGS84_A, p * WGS84_B);
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  let lat = Math.atan2(
    z + ep2 * WGS84_B * sinT * sinT * sinT,
    p - WGS84_E2 * WGS84_A * cosT * cosT * cosT,
  );

  // Iterative refinement to machine precision
  for (let i = 0; i < 5; i++) {
    const n = primeVerticalRadius(lat);
    lat = Math.atan2(z + WGS84_E2 * n * Math.sin(lat), p);
  }

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const n = primeVerticalRadius(lat);
  const height =
    Math.abs(cosLat) > 1e-6
      ? p / cosLat - n
      : z / sinLat - n * (1 - WGS84_E2);

  return [lon * RAD_TO_DEG, lat * RAD_TO_DEG, height];
}

/**
 * Compute column-major 4x4 ENU -> ECEF transform matrix at (lonDeg, latDeg, height).
 * Equivalent to Cesium `Transforms.eastNorthUpToFixedFrame` (< 1e-9 accuracy).
 */
export function eastNorthUpToFixedFrame(lonDeg: number, latDeg: number, height = 0): Mat4 {
  const lon = lonDeg * DEG_TO_RAD;
  const lat = latDeg * DEG_TO_RAD;
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const [ox, oy, oz] = geodeticToEcef(lonDeg, latDeg, height);

  return [
    // Col 0: East
    -sinLon, cosLon, 0, 0,
    // Col 1: North
    -sinLat * cosLon, -sinLat * sinLon, cosLat, 0,
    // Col 2: Up
    cosLat * cosLon, cosLat * sinLon, sinLat, 0,
    // Col 3: ECEF origin
    ox, oy, oz, 1,
  ];
}

/**
 * Compute exact inverse ECEF -> ENU 4x4 column-major transform matrix.
 * Since rotation R is orthonormal, R^-1 = R^T and t' = -R^T * origin.
 */
export function fixedFrameToEastNorthUp(lonDeg: number, latDeg: number, height = 0): Mat4 {
  const m = eastNorthUpToFixedFrame(lonDeg, latDeg, height);
  const r00 = m[0], r10 = m[1], r20 = m[2];
  const r01 = m[4], r11 = m[5], r21 = m[6];
  const r02 = m[8], r12 = m[9], r22 = m[10];
  const ox = m[12], oy = m[13], oz = m[14];

  const tx = -(r00 * ox + r10 * oy + r20 * oz);
  const ty = -(r01 * ox + r11 * oy + r21 * oz);
  const tz = -(r02 * ox + r12 * oy + r22 * oz);

  return [
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    tx, ty, tz, 1,
  ];
}

/** Multiply two column-major 4x4 matrices: out = a * b. */
export function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!;
    const b1 = b[col * 4 + 1]!;
    const b2 = b[col * 4 + 2]!;
    const b3 = b[col * 4 + 3]!;
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[row]! * b0 +
        a[4 + row]! * b1 +
        a[8 + row]! * b2 +
        a[12 + row]! * b3;
    }
  }
  return out as unknown as Mat4;
}

/** Transform a 3D point [x, y, z] by a column-major 4x4 affine matrix. */
export function transformPointMat4(m: Mat4, p: Vec3): Vec3 {
  const [x, y, z] = p;
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
