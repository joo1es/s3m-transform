import { describe, expect, test } from 'bun:test';
import {
  enforceMonotonicGeometricError,
  geometricErrorToDistance,
  geometricErrorToPixelSize,
  mergeObbs,
  obbCorners,
  obbFromMinMax,
  obbMaxCornerDeviation,
  obbRadius,
  obbTransform,
  rangeToGeometricError,
  type LodNodeError,
  type Mat4,
  type ObbBox,
} from '../../packages/core/src/math/index.ts';

describe('OBB 12-float boundingVolume.box & LOD geometricError conversion', () => {
  test('obbFromMinMax produces exact center, half-axes, 8 corners, and radius', () => {
    const obb = obbFromMinMax([0, 0, 0], [10, 20, 30]);
    expect(obb).toEqual([5, 10, 15, 5, 0, 0, 0, 10, 0, 0, 0, 15]);
    expect(obbCorners(obb).length).toBe(8);
    expect(obbRadius(obb)).toBeCloseTo(Math.hypot(5, 10, 15), 10);
  });

  test('obbTransform applies translation and rotation accurately', () => {
    const obb = obbFromMinMax([-1, -2, -3], [1, 2, 3]);
    // 90° rotation around Z + translate (10, 20, 30)
    const mat: Mat4 = [
      0, 1, 0, 0,
      -1, 0, 0, 0,
      0, 0, 1, 0,
      10, 20, 30, 1,
    ];
    const t = obbTransform(obb, mat);
    expect(t[0]).toBeCloseTo(10, 10);
    expect(t[1]).toBeCloseTo(20, 10);
    expect(t[2]).toBeCloseTo(30, 10);
    expect(obbRadius(t)).toBeCloseTo(obbRadius(obb), 10);
  });

  test('mergeObbs strictly encloses all corners of rotated child OBBs', () => {
    const c1: ObbBox = [10, 0, 0, 3, 4, 0, -4, 3, 0, 0, 0, 5]; // rotated in XY
    const c2: ObbBox = [-20, 15, 8, 2, 0, 0, 0, 6, 0, 0, 0, 4];
    const parent = mergeObbs([c1, c2]);

    // Every corner of c1 and c2 must lie inside parent AABB-aligned OBB
    const [cx, cy, cz, hx, , , , hy, , , , hz] = parent;
    for (const child of [c1, c2]) {
      for (const [px, py, pz] of obbCorners(child)) {
        expect(Math.abs(px - cx)).toBeLessThanOrEqual(hx + 1e-9);
        expect(Math.abs(py - cy)).toBeLessThanOrEqual(hy + 1e-9);
        expect(Math.abs(pz - cz)).toBeLessThanOrEqual(hz + 1e-9);
      }
    }
  });

  test('obbMaxCornerDeviation measures max corner delta accurately for QA gate', () => {
    const a = obbFromMinMax([0, 0, 0], [10, 10, 10]);
    const b = obbFromMinMax([0.005, 0, 0], [10.005, 10, 10]); // shifted 5mm
    expect(obbMaxCornerDeviation(a, b)).toBeCloseTo(0.005, 9);
  });

  test('rangeMode=1 (PixelSizeOnScreen) and rangeMode=0 (Distance) convert bidirectionally', () => {
    const radius = 50;
    const pixelThreshold = 200;
    const gePx = rangeToGeometricError({ rangeMode: 1, rangeValue: pixelThreshold, radius });
    expect(gePx).toBeCloseTo((16 * 2 * radius) / pixelThreshold, 10);
    expect(geometricErrorToPixelSize(gePx, radius)).toBeCloseTo(pixelThreshold, 10);

    const dist = 500;
    const geDist = rangeToGeometricError({ rangeMode: 0, rangeValue: dist, radius });
    expect(geDist).toBeGreaterThan(0);
    expect(geometricErrorToDistance(geDist)).toBeCloseTo(dist, 10);

    // rangeMode = 2 (S3M 3.0 native geometricError passthrough)
    expect(rangeToGeometricError({ rangeMode: 2, rangeValue: 16, radius })).toBe(16);
    expect(rangeToGeometricError({ rangeMode: 2, rangeValue: 3.55, radius })).toBeCloseTo(3.55, 10);
  });

  test('enforceMonotonicGeometricError zeroes leaves and guarantees parent >= max(child)', () => {
    const tree: LodNodeError = {
      geometricError: 10, // erroneously smaller than child
      children: [
        {
          geometricError: 25,
          children: [
            { geometricError: 5, children: [] }, // leaf should become 0
          ],
        },
        {
          geometricError: 40,
          children: [], // leaf should become 0
        },
      ],
    };

    enforceMonotonicGeometricError(tree);
    expect(tree.children[0]!.children[0]!.geometricError).toBe(0);
    expect(tree.children[1]!.geometricError).toBe(0);
    expect(tree.children[0]!.geometricError).toBe(25);
    expect(tree.geometricError).toBe(25);
  });
});
