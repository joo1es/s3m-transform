import { describe, expect, test } from 'bun:test';
import { splitTrianglesByTexCoordZ } from '../../packages/core/src/transforms/subAtlas.ts';

describe('TextureCoordMatrix lossless sub-atlas de-tiling', () => {
  test('splits mixed z-buckets (white sentinel, full tile, 2 sub-atlas tiles) while conserving triangles & SmIDs', () => {
    // 4 independent triangles = 12 vertices
    const positions = new Float32Array(12 * 3);
    for (let i = 0; i < 12; i++) {
      positions[i * 3] = i;
      positions[i * 3 + 1] = i * 2;
      positions[i * 3 + 2] = i * 3;
    }
    const indices = new Uint16Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const uv0 = new Float32Array(12 * 2).fill(0.5);
    const uv1 = new Float32Array(12 * 2).fill(0.25);
    const batchIds = new Float32Array([10, 10, 10, 20, 20, 20, 30, 30, 30, 40, 40, 40]);

    // Tri 0: white sentinel (-99999)
    // Tri 1: full texture (0)
    // Tri 2: sub-atlas level=1, xTran=1, yTran=0 (65792), bake z2=65536 (level=1, 0,0)
    // Tri 3: sub-atlas level=1, xTran=1, yTran=1 (65793), bake z2=65793 (level=1, 1,1)
    const texCoordZ = new Float32Array([
      -99999, -99999, -99999,
      0, 0, 0,
      65792, 65792, 65792,
      65793, 65793, 65793,
    ]);
    const secTexCoordZ = new Float32Array([
      0, 0, 0,
      0, 0, 0,
      65536, 65536, 65536,
      65793, 65793, 65793,
    ]);

    const buckets = splitTrianglesByTexCoordZ({
      positions,
      indices,
      uv0,
      uv1,
      batchIds,
      texCoordZ,
      secTexCoordZ,
    });

    expect(buckets.length).toBe(4);
    // Total triangle count must be conserved exactly
    const totalTris = buckets.reduce((acc, b) => acc + b.indices.length / 3, 0);
    expect(totalTris).toBe(4);

    // Total SmID set conserved exactly
    const smids = new Set<number>();
    for (const b of buckets) {
      if (b.batchIds) {
        for (const id of b.batchIds) smids.add(id);
      }
    }
    expect(Array.from(smids).sort((a, b) => a - b)).toEqual([10, 20, 30, 40]);

    const whiteBucket = buckets.find((b) => b.baseSubTile.mode === 'white');
    expect(whiteBucket).toBeDefined();

    const fullBucket = buckets.find((b) => b.baseSubTile.mode === 'full');
    expect(fullBucket).toBeDefined();

    const sub65792 = buckets.find(
      (b) => b.baseSubTile.mode === 'sub' && b.baseSubTile.xTran === 1 && b.baseSubTile.yTran === 0,
    );
    expect(sub65792).toBeDefined();
    if (sub65792?.baseSubTile.mode === 'sub') {
      expect(sub65792.baseSubTile.scale).toBe(0.5);
    }
    expect(sub65792?.bakeSubTile.mode).toBe('sub');
    if (sub65792?.bakeSubTile.mode === 'sub') {
      expect(sub65792.bakeSubTile.xTran).toBe(0);
      expect(sub65792.bakeSubTile.yTran).toBe(0);
      expect(sub65792.bakeSubTile.scale).toBe(0.5);
    }
  });
});
