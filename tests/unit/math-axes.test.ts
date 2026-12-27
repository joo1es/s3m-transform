import { describe, expect, test } from 'bun:test';
import {
  applyRtcCentering,
  computeRtcCenter,
  convertPositionsYUpToZUp,
  convertPositionsZUpToYUp,
  transformPointMat4,
  yUpToZUpMatrix4,
  yUpToZUpPoint,
  zUpToYUpMatrix4,
  zUpToYUpPoint,
  type Mat4,
} from '../../packages/core/src/math/index.ts';

describe('Z-up <-> Y-up transforms and RTC local centering', () => {
  test('zUpToYUpPoint and yUpToZUpPoint are exact inverses', () => {
    const p: [number, number, number] = [12.5, -34.25, 88.75];
    const yUp = zUpToYUpPoint(p);
    expect(yUp).toEqual([12.5, 88.75, 34.25]);
    const back = yUpToZUpPoint(yUp);
    expect(back).toEqual(p);
  });

  test('bulk Float32 position buffer conversion round-trips cleanly', () => {
    const src = new Float32Array([1, 2, 3, -4, 5, -6]);
    const yUp = convertPositionsZUpToYUp(src);
    expect(Array.from(yUp)).toEqual([1, 3, -2, -4, -6, -5]);
    const back = convertPositionsYUpToZUp(yUp);
    expect(Array.from(back)).toEqual([1, 2, 3, -4, 5, -6]);
  });

  test('zUpToYUpMatrix4 conjugates arbitrary affine 4x4 matrices accurately', () => {
    // Non-trivial column-major affine matrix (rotation around Z + non-uniform scale + translation)
    const theta = Math.PI / 6;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const mEnu: Mat4 = [
      2 * c, 2 * s, 0, 0,
      -3 * s, 3 * c, 0, 0,
      0, 0, 4, 0,
      100, -250, 42, 1,
    ];

    const mGltf = zUpToYUpMatrix4(mEnu);
    const pEnu: [number, number, number] = [5, -7, 11];
    const lhs = transformPointMat4(mGltf, zUpToYUpPoint(pEnu));
    const rhs = zUpToYUpPoint(transformPointMat4(mEnu, pEnu));

    expect(lhs[0]).toBeCloseTo(rhs[0], 10);
    expect(lhs[1]).toBeCloseTo(rhs[1], 10);
    expect(lhs[2]).toBeCloseTo(rhs[2], 10);

    // Exact inverse round-trip
    const mBack = yUpToZUpMatrix4(mGltf);
    for (let i = 0; i < 16; i++) {
      expect(mBack[i]).toBeCloseTo(mEnu[i]!, 10);
    }
  });

  test('RTC local centering eliminates float32 jitter at >50km offsets', () => {
    const worldPositions = new Float64Array([
      52345.1234, -31987.6543, 128.4321,
      52346.1234, -31986.6543, 129.4321,
      52347.8765, -31985.1111, 130.9876,
    ]);

    const center = computeRtcCenter(worldPositions);
    const { localPositions, translation } = applyRtcCentering(worldPositions, center);

    expect(localPositions).toBeInstanceOf(Float32Array);
    for (let i = 0; i < worldPositions.length; i += 3) {
      const rx = translation[0] + localPositions[i]!;
      const ry = translation[1] + localPositions[i + 1]!;
      const rz = translation[2] + localPositions[i + 2]!;
      // Sub-millimeter reconstruction accuracy (< 1e-4 m)
      expect(Math.abs(rx - worldPositions[i]!)).toBeLessThan(1e-4);
      expect(Math.abs(ry - worldPositions[i + 1]!)).toBeLessThan(1e-4);
      expect(Math.abs(rz - worldPositions[i + 2]!)).toBeLessThan(1e-4);
    }
  });
});
