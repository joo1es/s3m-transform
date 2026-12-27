import { decodeTexMatrix } from '../s3m/s3mThreeBridge.ts';

export type SubTileSpec =
  | { readonly mode: 'white'; readonly key: 'white' }
  | { readonly mode: 'full'; readonly key: 'full' }
  | {
      readonly mode: 'sub';
      readonly key: string;
      readonly scale: number;
      readonly xTran: number;
      readonly yTran: number;
    };

export function classifyTexCoordZ(z: number | undefined): SubTileSpec {
  if (z === undefined || !Number.isFinite(z)) {
    return { mode: 'full', key: 'full' };
  }
  const m = decodeTexMatrix(z);
  if (m.white) return { mode: 'white', key: 'white' };
  if (m.disabled || m.scale >= 1) return { mode: 'full', key: 'full' };
  return {
    mode: 'sub',
    key: `sub:${m.scale}:${m.xTran}:${m.yTran}`,
    scale: m.scale,
    xTran: m.xTran,
    yTran: m.yTran,
  };
}

export interface TriangleMeshInput {
  readonly positions: Float32Array;
  readonly normals?: Float32Array;
  readonly uv0?: Float32Array;
  readonly uv1?: Float32Array;
  readonly colors?: Float32Array;
  readonly batchIds?: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly texCoordZ?: Float32Array;
  readonly secTexCoordZ?: Float32Array;
}

export interface SplitSubAtlasBucket {
  readonly baseSubTile: SubTileSpec;
  readonly bakeSubTile: SubTileSpec;
  readonly positions: Float32Array;
  readonly normals?: Float32Array;
  readonly uv0?: Float32Array;
  readonly uv1?: Float32Array;
  readonly colors?: Float32Array;
  readonly batchIds?: Float32Array;
  readonly indices: Uint32Array;
}

/**
 * Lossless Algorithm #1:
 * Split a triangle primitive into independent sub-buckets by (aTexCoordZ, aSecTexCoordZ)
 * so every sub-atlas region can be cropped into a standard glTF REPEAT texture with zero custom shader.
 * Strictly conserves total triangle count and per-vertex SmIDs.
 */
export function splitTrianglesByTexCoordZ(input: TriangleMeshInput): SplitSubAtlasBucket[] {
  const { positions, normals, uv0, uv1, colors, batchIds, indices, texCoordZ, secTexCoordZ } = input;
  const hasZ0 = !!texCoordZ && texCoordZ.length > 0;
  const hasZ1 = !!secTexCoordZ && secTexCoordZ.length > 0;

  // Fast path: no TextureCoordMatrix attributes at all
  if (!hasZ0 && !hasZ1) {
    const outIdx = indices instanceof Uint32Array ? indices : new Uint32Array(indices);
    return [
      {
        baseSubTile: { mode: 'full', key: 'full' },
        bakeSubTile: { mode: 'full', key: 'full' },
        positions,
        ...(normals ? { normals } : {}),
        ...(uv0 ? { uv0 } : {}),
        ...(uv1 ? { uv1 } : {}),
        ...(colors ? { colors } : {}),
        ...(batchIds ? { batchIds } : {}),
        indices: outIdx,
      },
    ];
  }

  // Group triangles by (baseSpec.key | bakeSpec.key)
  interface BucketAccum {
    baseSubTile: SubTileSpec;
    bakeSubTile: SubTileSpec;
    vertMap: Map<number, number>;
    srcVerts: number[];
    indices: number[];
  }

  const buckets = new Map<string, BucketAccum>();
  const triCount = Math.floor(indices.length / 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3]!;
    const i1 = indices[t * 3 + 1]!;
    const i2 = indices[t * 3 + 2]!;

    const baseSubTile = hasZ0 ? classifyTexCoordZ(texCoordZ![i0]) : ({ mode: 'full', key: 'full' } as const);
    const bakeSubTile = hasZ1 ? classifyTexCoordZ(secTexCoordZ![i0]) : ({ mode: 'full', key: 'full' } as const);
    const bucketKey = `${baseSubTile.key}|${bakeSubTile.key}`;

    let acc = buckets.get(bucketKey);
    if (!acc) {
      acc = { baseSubTile, bakeSubTile, vertMap: new Map(), srcVerts: [], indices: [] };
      buckets.set(bucketKey, acc);
    }

    for (const vi of [i0, i1, i2]) {
      let mapped = acc.vertMap.get(vi);
      if (mapped === undefined) {
        mapped = acc.srcVerts.length;
        acc.vertMap.set(vi, mapped);
        acc.srcVerts.push(vi);
      }
      acc.indices.push(mapped);
    }
  }

  const results: SplitSubAtlasBucket[] = [];
  for (const acc of buckets.values()) {
    const vc = acc.srcVerts.length;
    const bPos = new Float32Array(vc * 3);
    const bNorm = normals ? new Float32Array(vc * 3) : undefined;
    const bUv0 = uv0 ? new Float32Array(vc * 2) : undefined;
    const bUv1 = uv1 ? new Float32Array(vc * 2) : undefined;
    const bCol = colors ? new Float32Array(vc * 4) : undefined;
    const bBatch = batchIds ? new Float32Array(vc) : undefined;

    for (let dst = 0; dst < vc; dst++) {
      const src = acc.srcVerts[dst]!;
      bPos[dst * 3] = positions[src * 3]!;
      bPos[dst * 3 + 1] = positions[src * 3 + 1]!;
      bPos[dst * 3 + 2] = positions[src * 3 + 2]!;
      if (bNorm && normals) {
        bNorm[dst * 3] = normals[src * 3]!;
        bNorm[dst * 3 + 1] = normals[src * 3 + 1]!;
        bNorm[dst * 3 + 2] = normals[src * 3 + 2]!;
      }
      if (bUv0 && uv0) {
        bUv0[dst * 2] = uv0[src * 2]!;
        bUv0[dst * 2 + 1] = uv0[src * 2 + 1]!;
      }
      if (bUv1 && uv1) {
        bUv1[dst * 2] = uv1[src * 2]!;
        bUv1[dst * 2 + 1] = uv1[src * 2 + 1]!;
      }
      if (bCol && colors) {
        bCol[dst * 4] = colors[src * 4]!;
        bCol[dst * 4 + 1] = colors[src * 4 + 1]!;
        bCol[dst * 4 + 2] = colors[src * 4 + 2]!;
        bCol[dst * 4 + 3] = colors[src * 4 + 3]!;
      }
      if (bBatch && batchIds) {
        bBatch[dst] = batchIds[src]!;
      }
    }

    results.push({
      baseSubTile: acc.baseSubTile,
      bakeSubTile: acc.bakeSubTile,
      positions: bPos,
      ...(bNorm ? { normals: bNorm } : {}),
      ...(bUv0 ? { uv0: bUv0 } : {}),
      ...(bUv1 ? { uv1: bUv1 } : {}),
      ...(bCol ? { colors: bCol } : {}),
      ...(bBatch ? { batchIds: bBatch } : {}),
      indices: new Uint32Array(acc.indices),
    });
  }

  return results;
}
