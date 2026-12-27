import { transformPointMat4 } from './geo.ts';
import type { Mat4, ObbBox, Vec3 } from './types.ts';

/** Construct an axis-aligned 12-float OBB from min and max corners. */
export function obbFromMinMax(min: Vec3, max: Vec3): ObbBox {
  const cx = (min[0] + max[0]) * 0.5;
  const cy = (min[1] + max[1]) * 0.5;
  const cz = (min[2] + max[2]) * 0.5;
  const hx = Math.abs(max[0] - min[0]) * 0.5;
  const hy = Math.abs(max[1] - min[1]) * 0.5;
  const hz = Math.abs(max[2] - min[2]) * 0.5;
  return [cx, cy, cz, hx, 0, 0, 0, hy, 0, 0, 0, hz];
}

/** Expand a 12-float OBB into its 8 corner coordinates. */
export function obbCorners(box: ObbBox): Vec3[] {
  const [cx, cy, cz, xx, xy, xz, yx, yy, yz, zx, zy, zz] = box;
  const corners: Vec3[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        corners.push([
          cx + sx * xx + sy * yx + sz * zx,
          cy + sx * xy + sy * yy + sz * zy,
          cz + sx * xz + sy * yz + sz * zz,
        ]);
      }
    }
  }
  return corners;
}

/** Bounding sphere radius tightly circumscribing the OBB (half-diagonal magnitude). */
export function obbRadius(box: ObbBox): number {
  const [, , , xx, xy, xz, yx, yy, yz, zx, zy, zz] = box;
  // Max distance from center to any of the 8 corners (±x ±y ±z)
  let maxSq = 0;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const dx = sx * xx + sy * yx + sz * zx;
        const dy = sx * xy + sy * yy + sz * zy;
        const dz = sx * xz + sy * yz + sz * zz;
        const sq = dx * dx + dy * dy + dz * dz;
        if (sq > maxSq) maxSq = sq;
      }
    }
  }
  return Math.sqrt(maxSq);
}

/** Transform a 12-float OBB by a column-major 4x4 affine matrix. */
export function obbTransform(box: ObbBox, m: Mat4): ObbBox {
  const [cx, cy, cz, xx, xy, xz, yx, yy, yz, zx, zy, zz] = box;
  const [ncx, ncy, ncz] = transformPointMat4(m, [cx, cy, cz]);

  const tx = (vx: number, vy: number, vz: number): Vec3 => [
    m[0] * vx + m[4] * vy + m[8] * vz,
    m[1] * vx + m[5] * vy + m[9] * vz,
    m[2] * vx + m[6] * vy + m[10] * vz,
  ];
  const [nxx, nxy, nxz] = tx(xx, xy, xz);
  const [nyx, nyy, nyz] = tx(yx, yy, yz);
  const [nzx, nzy, nzz] = tx(zx, zy, zz);

  return [ncx, ncy, ncz, nxx, nxy, nxz, nyx, nyy, nyz, nzx, nzy, nzz];
}

/**
 * Merge one or more child OBBs into a parent OBB guaranteed to strictly enclose all child corners.
 */
export function mergeObbs(boxes: readonly ObbBox[]): ObbBox {
  if (boxes.length === 0) {
    throw new Error('mergeObbs requires at least one bounding box');
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const box of boxes) {
    for (const [x, y, z] of obbCorners(box)) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  return obbFromMinMax([minX, minY, minZ], [maxX, maxY, maxZ]);
}

/**
 * Symmetric Hausdorff corner distance between two OBBs (meters).
 * Invariant to half-axis sign flips or permutations; used by the QA < 1cm deviation gate.
 */
export function obbMaxCornerDeviation(a: ObbBox, b: ObbBox): number {
  const ca = obbCorners(a);
  const cb = obbCorners(b);

  const directedMax = (src: readonly Vec3[], dst: readonly Vec3[]): number => {
    let worst = 0;
    for (const p of src) {
      let best = Infinity;
      for (const q of dst) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < best) best = d;
      }
      if (best > worst) worst = best;
    }
    return worst;
  };

  return Math.max(directedMax(ca, cb), directedMax(cb, ca));
}
