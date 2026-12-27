import { Document, Primitive, WebIO, type Material, type Texture, type TypedArray } from '@gltf-transform/core';
import {
  EXTMeshGPUInstancing,
  EXTMeshoptCompression,
  EXTTextureWebP,
  KHRMeshQuantization,
  KHRTextureBasisu,
} from '@gltf-transform/extensions';
import { quantize } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import {
  compositeMultiplyBake,
  flipRawImageY,
  hasTransparentPixels,
  isGrayscaleImage,
  type ImageCodec,
  type RawImage,
  type TargetTextureFormat,
} from '../codec/index.ts';
import {
  applyRtcCentering,
  computeRtcCenter,
  decomposeMat4Trs,
  multiplyMat4,
  obbFromMinMax,
  s3mRowMajor3x4ToMat4,
  transformPointMat4,
  zUpToYUpMatrix4,
  zUpToYUpPoint,
  type Mat4,
  type ObbBox,
  type Vec3,
} from '../math/index.ts';
import type { AttributeTableMap } from '../s3m/attributes.ts';
import { parseS3mMaterials, type S3mMaterialInfo } from '../s3m/materials.ts';
import {
  assembleTileGeometry,
  decodeRotation,
  decodeScale,
  decodeTextureData,
  type ParsedTile,
  type PlainAttribute,
  type PrimitiveData,
  type S3MTexture,
} from '../s3m/s3mThreeBridge.ts';
import { attachStructuralMetadataToGlb } from './metadataExt.ts';
import { splitTrianglesByTexCoordZ, type SubTileSpec } from '../transforms/subAtlas.ts';

export type BakeMode = 'auto' | 'occlusion' | 'bake-diffuse';
export type MeshCompressionMode = 'none' | 'quantize' | 'meshopt';
export type ErrorPolicy = 'fail' | 'skip' | 'repair';

export interface TileGlbOptions {
  readonly textureFormat?: TargetTextureFormat;
  readonly textureQuality?: number;
  readonly bakeMode?: BakeMode;
  readonly meshCompression?: MeshCompressionMode;
  readonly errorPolicy?: ErrorPolicy;
  /** Optional `.s3md` / REST attribute table to embed via `EXT_structural_metadata`. */
  readonly attributeTable?: AttributeTableMap;
  /** Optional SmID filter: keep only triangles/instances matching this SmID. */
  readonly smidFilter?: number;
  /** Threshold distance (m) above which RTC local centering is applied (default 100m). */
  readonly rtcThresholdMeters?: number;
}

export interface TileGlbResult {
  readonly glb: Uint8Array;
  readonly enuBounds: ObbBox | null;
  readonly triangleCount: number;
  readonly pointCount: number;
  readonly vertexCount: number;
  readonly instancedMeshes: number;
  readonly totalInstances: number;
  readonly smIds: readonly number[];
  readonly subAtlasSplits: number;
  readonly texturesEncoded: number;
  readonly repairedPrimitives: number;
}

const GLTF_REPEAT = 10497;
const GLTF_CLAMP_TO_EDGE = 33071;

function attrToFloat32(attr: PlainAttribute | undefined, expectedComps: number): Float32Array | undefined {
  if (!attr) return undefined;
  const arr = attr.array;
  const srcComps = attr.components || expectedComps;
  const count = Math.floor(arr.length / srcComps);
  const out = new Float32Array(count * expectedComps);
  const scale =
    attr.normalized && arr instanceof Uint8Array
      ? 1 / 255
      : attr.normalized && arr instanceof Int16Array
        ? 1 / 32767
        : attr.normalized && arr instanceof Int8Array
          ? 1 / 127
          : attr.normalized && arr instanceof Uint16Array
            ? 1 / 65535
            : 1;

  for (let i = 0; i < count; i++) {
    for (let c = 0; c < expectedComps; c++) {
      if (c < srcComps) {
        out[i * expectedComps + c] = arr[i * srcComps + c]! * scale;
      } else {
        out[i * expectedComps + c] = c === 3 ? 1 : 0;
      }
    }
  }
  return out;
}

function isIdentityMatrix(m: readonly number[] | null | undefined): boolean {
  if (!m || m.length !== 16) return true;
  for (let i = 0; i < 16; i++) {
    const target = i % 5 === 0 ? 1 : 0;
    if (Math.abs(m[i]! - target) > 1e-12) return false;
  }
  return true;
}

function computeNormalMat3(m: readonly number[]): Float64Array {
  const a00 = m[0]!, a10 = m[1]!, a20 = m[2]!;
  const a01 = m[4]!, a11 = m[5]!, a21 = m[6]!;
  const a02 = m[8]!, a12 = m[9]!, a22 = m[10]!;

  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  const det = a00 * b01 + a01 * b11 + a02 * b21;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-15) {
    return new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  }
  const invDet = 1 / det;
  return new Float64Array([
    b01 * invDet,
    b11 * invDet,
    b21 * invDet,
    (-a22 * a01 + a02 * a21) * invDet,
    (a22 * a00 - a02 * a20) * invDet,
    (-a21 * a00 + a01 * a20) * invDet,
    (a12 * a01 - a02 * a11) * invDet,
    (-a12 * a00 + a02 * a10) * invDet,
    (a11 * a00 - a01 * a10) * invDet,
  ]);
}

function computeSmoothNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]! * 3;
    const i1 = indices[i + 1]! * 3;
    const i2 = indices[i + 2]! * 3;
    const ax = positions[i1]! - positions[i0]!;
    const ay = positions[i1 + 1]! - positions[i0 + 1]!;
    const az = positions[i1 + 2]! - positions[i0 + 2]!;
    const bx = positions[i2]! - positions[i0]!;
    const by = positions[i2 + 1]! - positions[i0 + 1]!;
    const bz = positions[i2 + 2]! - positions[i0 + 2]!;
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    normals[i0] = normals[i0]! + nx;
    normals[i0 + 1] = normals[i0 + 1]! + ny;
    normals[i0 + 2] = normals[i0 + 2]! + nz;
    normals[i1] = normals[i1]! + nx;
    normals[i1 + 1] = normals[i1 + 1]! + ny;
    normals[i1 + 2] = normals[i1 + 2]! + nz;
    normals[i2] = normals[i2]! + nx;
    normals[i2 + 1] = normals[i2 + 1]! + ny;
    normals[i2 + 2] = normals[i2 + 2]! + nz;
  }
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const len = Math.hypot(normals[i]!, normals[i + 1]!, normals[i + 2]!);
    if (len > 1e-8) {
      normals[i] = normals[i]! / len;
      normals[i + 1] = normals[i + 1]! / len;
      normals[i + 2] = normals[i + 2]! / len;
    } else {
      normals[i] = 0;
      normals[i + 1] = 1;
      normals[i + 2] = 0;
    }
  }
  return normals;
}

function isAllWhiteVertexColor(colors: Float32Array | undefined): boolean {
  if (!colors || colors.length === 0) return true;
  for (let i = 0; i < colors.length; i++) {
    if (Math.abs(colors[i]! - 1) > 1 / 255) return false;
  }
  return true;
}

function uvsAlignedUnitRange(uv0: Float32Array | undefined, uv1: Float32Array | undefined): boolean {
  if (!uv0 || !uv1 || uv0.length !== uv1.length || uv0.length === 0) return false;
  for (let i = 0; i < uv0.length; i++) {
    const a = uv0[i]!;
    const b = uv1[i]!;
    if (a < -0.02 || a > 1.02 || Math.abs(a - b) > 0.02) return false;
  }
  return true;
}

function resolveVertexSmIds(
  pickInfo: Record<number, { batchId?: number; segments?: Array<{ vertexOffset: number; vertexCount: number }> }> | undefined,
  rawBatchIds: Float32Array | undefined,
  vertexCount: number,
): Float32Array | undefined {
  if (!pickInfo && !rawBatchIds) return undefined;
  const batchToSmid = new Map<number, number>();
  let hasSegments = false;
  if (pickInfo) {
    for (const [key, entry] of Object.entries(pickInfo)) {
      const smid = Number(key);
      if (!Number.isFinite(smid)) continue;
      if (entry?.batchId !== undefined) batchToSmid.set(entry.batchId, smid);
      if (entry?.segments && entry.segments.length > 0) hasSegments = true;
    }
  }
  const hasRawValid = !!rawBatchIds && rawBatchIds.some((v) => v >= 0);
  if (hasRawValid && rawBatchIds) {
    if (batchToSmid.size === 0) return rawBatchIds;
    const out = new Float32Array(rawBatchIds.length);
    for (let i = 0; i < rawBatchIds.length; i++) {
      const b = Math.round(rawBatchIds[i]!);
      out[i] = b >= 0 ? (batchToSmid.get(b) ?? b) : -1;
    }
    return out;
  }
  if (hasSegments && pickInfo) {
    const out = new Float32Array(vertexCount).fill(-1);
    for (const [key, entry] of Object.entries(pickInfo)) {
      const smid = Number(key);
      if (!Number.isFinite(smid) || !entry?.segments) continue;
      for (const seg of entry.segments) {
        const end = Math.min(vertexCount, seg.vertexOffset + seg.vertexCount);
        for (let i = Math.max(0, seg.vertexOffset); i < end; i++) out[i] = smid;
      }
    }
    return out;
  }
  return rawBatchIds;
}

/**
 * Sanitize degenerate / out-of-range / NaN triangles according to errorPolicy.
 */
function sanitizeTriangleIndices(
  positions: Float32Array,
  indices: Uint32Array,
  errorPolicy: ErrorPolicy,
): { indices: Uint32Array; repaired: number } {
  const vc = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);
  const clean: number[] = [];
  let bad = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3]!;
    const i1 = indices[t * 3 + 1]!;
    const i2 = indices[t * 3 + 2]!;
    if (i0 >= vc || i1 >= vc || i2 >= vc || i0 === i1 || i1 === i2 || i0 === i2) {
      bad++;
      continue;
    }
    const x0 = positions[i0 * 3]!, y0 = positions[i0 * 3 + 1]!, z0 = positions[i0 * 3 + 2]!;
    const x1 = positions[i1 * 3]!, y1 = positions[i1 * 3 + 1]!, z1 = positions[i1 * 3 + 2]!;
    const x2 = positions[i2 * 3]!, y2 = positions[i2 * 3 + 1]!, z2 = positions[i2 * 3 + 2]!;
    if (
      !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
      !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
      !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)
    ) {
      bad++;
      continue;
    }
    clean.push(i0, i1, i2);
  }

  if (bad === 0) return { indices, repaired: 0 };
  if (errorPolicy === 'fail') {
    throw new Error(`Found ${bad} invalid/NaN/degenerate triangle(s) under strict error policy`);
  }
  return { indices: new Uint32Array(clean), repaired: bad };
}

async function decodeS3mTextureToRaw(tex: S3MTexture, codec: ImageCodec): Promise<RawImage | null> {
  if (!tex || !tex.width || !tex.height || !tex.data || tex.data.byteLength === 0) {
    return null;
  }
  const isWebpMagic =
    tex.data.byteLength >= 12 &&
    tex.data[0] === 0x52 &&
    tex.data[1] === 0x49 &&
    tex.data[2] === 0x46 &&
    tex.data[3] === 0x46 &&
    tex.data[8] === 0x57 &&
    tex.data[9] === 0x45 &&
    tex.data[10] === 0x42 &&
    tex.data[11] === 0x50;
  if (isWebpMagic) {
    return codec.decodeEncoded(tex.data, 'image/webp');
  }

  const decoded = await decodeTextureData(tex, { compressed: false });
  if (decoded.rgba) {
    const raw: RawImage = {
      width: decoded.width,
      height: decoded.height,
      rgba: decoded.rgba,
      hasAlpha: decoded.hasAlpha,
    };
    const needsDxtUnflip =
      !tex.flipY && (decoded.kind.startsWith('dxt') || decoded.kind.startsWith('crn'));
    return needsDxtUnflip ? flipRawImageY(raw) : raw;
  }
  return null;
}

function extractSubImage(raw: RawImage, spec: SubTileSpec, codec: ImageCodec): RawImage {
  if (spec.mode !== 'sub') return raw;
  const px = Math.round(spec.xTran * spec.scale * raw.width);
  const py = Math.round(spec.yTran * spec.scale * raw.height);
  const pw = Math.max(1, Math.round(spec.scale * raw.width));
  const ph = Math.max(1, Math.round(spec.scale * raw.height));
  return codec.crop(raw, px, py, pw, ph);
}

/**
 * Convert a parsed S3M tile into a standard glTF 2.0 binary (.glb) buffer:
 * - Supports GPU instancing (`instanceMode = 16/17`) via `EXT_mesh_gpu_instancing`
 * - Splits TextureCoordMatrix sub-atlases losslessly into standard REPEAT sub-textures
 * - Preserves dual-texture baked shadows via `occlusionTexture` or `bake-diffuse` compositing
 * - Converts Z-up ENU -> glTF Y-up with automatic RTC local centering
 * - Optional KHR_mesh_quantization & EXT_meshopt_compression
 * - Preserves SmIDs via _FEATURE_ID_0
 */
export async function convertS3mTileToGlb(
  tile: ParsedTile,
  imageCodec: ImageCodec,
  options: TileGlbOptions = {},
): Promise<TileGlbResult> {
  const textureFormat: TargetTextureFormat = options.textureFormat ?? 'webp';
  const textureQuality = options.textureQuality ?? 90;
  const bakeMode: BakeMode = options.bakeMode ?? 'auto';
  const meshCompression: MeshCompressionMode = options.meshCompression ?? 'none';
  const errorPolicy: ErrorPolicy = options.errorPolicy ?? 'repair';
  const rtcThreshold = options.rtcThresholdMeters ?? 100;

  const geom = assembleTileGeometry(tile, { batching: false, dedupeCoincident: false });
  const materialMap = parseS3mMaterials(tile.materials);

  interface InstancedPrep {
    readonly prim: PrimitiveData;
    readonly matInfo: S3mMaterialInfo | undefined;
    readonly localPosYUp: Float32Array;
    readonly localNormYUp?: Float32Array;
    readonly uv0?: Float32Array;
    readonly uv1?: Float32Array;
    readonly colors?: Float32Array;
    readonly texCoordZ?: Float32Array;
    readonly secTexCoordZ?: Float32Array;
    readonly indices: Uint32Array;
    readonly instanceWorldYUp: Mat4[];
    readonly instanceBatchIds?: Float32Array;
    readonly instanceColors?: Float32Array;
  }

  interface StaticPrep {
    readonly prim: PrimitiveData;
    readonly matInfo: S3mMaterialInfo | undefined;
    readonly posYUpF64: Float64Array;
    readonly normalsYUp?: Float32Array;
    readonly uv0?: Float32Array;
    readonly uv1?: Float32Array;
    readonly colors?: Float32Array;
    readonly batchIds?: Float32Array;
    readonly texCoordZ?: Float32Array;
    readonly secTexCoordZ?: Float32Array;
    readonly indices: Uint32Array;
  }

  let enuMinX = Infinity, enuMinY = Infinity, enuMinZ = Infinity;
  let enuMaxX = -Infinity, enuMaxY = -Infinity, enuMaxZ = -Infinity;
  const expandEnu = (x: number, y: number, z: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < enuMinX) enuMinX = x;
    if (x > enuMaxX) enuMaxX = x;
    if (y < enuMinY) enuMinY = y;
    if (y > enuMaxY) enuMaxY = y;
    if (z < enuMinZ) enuMinZ = z;
    if (z > enuMaxZ) enuMaxZ = z;
  };

  interface PointPrep {
    readonly prim: PrimitiveData;
    readonly posYUpF64: Float64Array;
    readonly colors?: Float32Array;
    readonly batchIds?: Float32Array;
    readonly splatScales?: Float32Array;
    readonly splatRotations?: Float32Array;
    readonly splatOpacities?: Float32Array;
  }

  const staticPreps: StaticPrep[] = [];
  const instancedPreps: InstancedPrep[] = [];
  const pointPreps: PointPrep[] = [];
  const smIdSet = new Set<number>();
  let repairedPrimitives = 0;

  for (const prim of geom.primitives) {
    if (prim.vertexCount === 0) continue;

    // Point Cloud (primitiveType = 1) & 3D Gaussian Splatting branch
    if (prim.primitiveType === 1) {
      const rawPos = attrToFloat32(prim.attributes.position, 3);
      if (!rawPos) continue;
      const hasMat = !isIdentityMatrix(prim.matrix);
      const m = prim.matrix;
      const posYUpF64 = new Float64Array(prim.vertexCount * 3);
      for (let i = 0; i < prim.vertexCount; i++) {
        let ex = rawPos[i * 3]!, ey = rawPos[i * 3 + 1]!, ez = rawPos[i * 3 + 2]!;
        if (hasMat && m) {
          const tx = m[0]! * ex + m[4]! * ey + m[8]! * ez + m[12]!;
          const ty = m[1]! * ex + m[5]! * ey + m[9]! * ez + m[13]!;
          const tz = m[2]! * ex + m[6]! * ey + m[10]! * ez + m[14]!;
          ex = tx; ey = ty; ez = tz;
        }
        expandEnu(ex, ey, ez);
        const [gx, gy, gz] = zUpToYUpPoint([ex, ey, ez]);
        posYUpF64[i * 3] = gx;
        posYUpF64[i * 3 + 1] = gy;
        posYUpF64[i * 3 + 2] = gz;
      }
      const colors = attrToFloat32(prim.attributes.aColor, 4);
      const batchIds = attrToFloat32(prim.attributes.aBatchId, 1);
      if (batchIds) {
        for (let i = 0; i < batchIds.length; i++) {
          const id = Math.round(batchIds[i]!);
          if (id >= 0) smIdSet.add(id);
        }
      }
      // Check for 3DGS attributes (gsScale / gsRotation) on source skeleton
      const vp = tile.geoPackage?.[prim.skeletonName]?.vertexPackage;
      const scaleAttr = vp?.vertexAttributes.find((a) => a.semantic === 'gsScale');
      const rotAttr = vp?.vertexAttributes.find((a) => a.semantic === 'gsRotation');
      let splatScales: Float32Array | undefined;
      let splatRotations: Float32Array | undefined;
      let splatOpacities: Float32Array | undefined;
      if (scaleAttr && rotAttr) {
        splatScales = decodeScale(scaleAttr.data, scaleAttr.stride || 4, scaleAttr.offsetInBytes || 0, prim.vertexCount);
        splatRotations = decodeRotation(rotAttr.data, rotAttr.stride || 4, rotAttr.offsetInBytes || 0, prim.vertexCount);
        if (colors) {
          splatOpacities = new Float32Array(prim.vertexCount);
          for (let i = 0; i < prim.vertexCount; i++) splatOpacities[i] = colors[i * 4 + 3]!;
        }
      }
      pointPreps.push({
        prim,
        posYUpF64,
        ...(colors ? { colors } : {}),
        ...(batchIds ? { batchIds } : {}),
        ...(splatScales ? { splatScales } : {}),
        ...(splatRotations ? { splatRotations } : {}),
        ...(splatOpacities ? { splatOpacities } : {}),
      });
      continue;
    }

    if (prim.primitiveType !== 4) continue;

    const rawPos = attrToFloat32(prim.attributes.position, 3);
    if (!rawPos) continue;

    const rawIndices = prim.index;
    const baseIndices = rawIndices
      ? rawIndices instanceof Uint32Array
        ? rawIndices
        : new Uint32Array(rawIndices)
      : (() => {
          const seq = new Uint32Array(prim.vertexCount);
          for (let i = 0; i < prim.vertexCount; i++) seq[i] = i;
          return seq;
        })();

    const sanitized = sanitizeTriangleIndices(rawPos, baseIndices, errorPolicy);
    if (sanitized.repaired > 0) repairedPrimitives += sanitized.repaired;
    if (sanitized.indices.length < 3) continue;

    const uv0 = attrToFloat32(prim.attributes.uv, 2);
    const uv1 = attrToFloat32(prim.attributes.uv1, 2);
    const colors = attrToFloat32(prim.attributes.aColor, 4);
    const geo = tile.geoPackage?.[prim.skeletonName];
    const rawBatchIds = attrToFloat32(prim.attributes.aBatchId, 1);
    const batchIds = resolveVertexSmIds(geo?.pickInfo, rawBatchIds, prim.vertexCount);
    const texCoordZ = attrToFloat32(prim.attributes.aTexCoordZ, 1);
    const secTexCoordZ = attrToFloat32(prim.attributes.aSecTexCoordZ, 1);
    const matId = prim.passNames[0];
    const matInfo = matId ? materialMap.get(matId) : undefined;

    // Optional surgical SmID filter for static primitives
    let filteredIndices = sanitized.indices;
    if (options.smidFilter !== undefined && batchIds && !(geo?.vertexPackage?.instanceCount)) {
      const kept: number[] = [];
      for (let t = 0; t + 2 < sanitized.indices.length; t += 3) {
        const i0 = sanitized.indices[t]!;
        if (Math.round(batchIds[i0]!) === options.smidFilter) {
          kept.push(i0, sanitized.indices[t + 1]!, sanitized.indices[t + 2]!);
        }
      }
      if (kept.length === 0) continue;
      filteredIndices = new Uint32Array(kept);
    }

    // Check if GPU instanced (instanceMode = 16 or 17)
    const vp = geo?.vertexPackage;
    const isGpuInstanced =
      !!vp &&
      vp.instanceIndex !== -1 &&
      (vp.instanceMode === 16 || vp.instanceMode === 17) &&
      !!vp.instanceBuffer &&
      (vp.instanceCount ?? 0) > 0;

    if (isGpuInstanced && vp && vp.instanceBuffer) {
      const count = vp.instanceCount;
      const stride = vp.instanceMode;
      const f32 = new Float32Array(
        vp.instanceBuffer.buffer,
        vp.instanceBuffer.byteOffset,
        count * stride,
      );

      // Base mesh local AABB in Z-up ENU
      let lMinX = Infinity, lMinY = Infinity, lMinZ = Infinity;
      let lMaxX = -Infinity, lMaxY = -Infinity, lMaxZ = -Infinity;
      const localPosYUp = new Float32Array(prim.vertexCount * 3);
      for (let i = 0; i < prim.vertexCount; i++) {
        const ex = rawPos[i * 3]!, ey = rawPos[i * 3 + 1]!, ez = rawPos[i * 3 + 2]!;
        if (ex < lMinX) lMinX = ex;
        if (ex > lMaxX) lMaxX = ex;
        if (ey < lMinY) lMinY = ey;
        if (ey > lMaxY) lMaxY = ey;
        if (ez < lMinZ) lMinZ = ez;
        if (ez > lMaxZ) lMaxZ = ez;
        const [gx, gy, gz] = zUpToYUpPoint([ex, ey, ez]);
        localPosYUp[i * 3] = gx;
        localPosYUp[i * 3 + 1] = gy;
        localPosYUp[i * 3 + 2] = gz;
      }

      const localCorners: Vec3[] = [
        [lMinX, lMinY, lMinZ], [lMaxX, lMinY, lMinZ], [lMinX, lMaxY, lMinZ], [lMaxX, lMaxY, lMinZ],
        [lMinX, lMinY, lMaxZ], [lMaxX, lMinY, lMaxZ], [lMinX, lMaxY, lMaxZ], [lMaxX, lMaxY, lMaxZ],
      ];

      let localNormYUp: Float32Array | undefined;
      const rawNorm = attrToFloat32(prim.attributes.normal, 3);
      if (rawNorm) {
        localNormYUp = new Float32Array(prim.vertexCount * 3);
        for (let i = 0; i < prim.vertexCount; i++) {
          const [gnx, gny, gnz] = zUpToYUpPoint([rawNorm[i * 3]!, rawNorm[i * 3 + 1]!, rawNorm[i * 3 + 2]!]);
          const len = Math.hypot(gnx, gny, gnz);
          localNormYUp[i * 3] = len > 1e-8 ? gnx / len : 0;
          localNormYUp[i * 3 + 1] = len > 1e-8 ? gny / len : 1;
          localNormYUp[i * 3 + 2] = len > 1e-8 ? gnz / len : 0;
        }
      }

      const hasGeodeMat = !isIdentityMatrix(prim.matrix);
      const geodeMat = hasGeodeMat && prim.matrix ? (prim.matrix as unknown as Mat4) : null;
      const instanceWorldYUp: Mat4[] = [];
      const keptInstBatchIds: number[] = [];
      const instBatch = vp.instanceBatchIds;

      for (let i = 0; i < count; i++) {
        const instSmid = instBatch && i < instBatch.length ? Math.round(instBatch[i]!) : -1;
        if (options.smidFilter !== undefined && instSmid !== options.smidFilter) continue;
        const instMatEnu = s3mRowMajor3x4ToMat4(f32, i * stride);
        const worldEnu = geodeMat ? multiplyMat4(geodeMat, instMatEnu) : instMatEnu;
        for (const c of localCorners) {
          const [wx, wy, wz] = transformPointMat4(worldEnu, c);
          expandEnu(wx, wy, wz);
        }
        instanceWorldYUp.push(zUpToYUpMatrix4(worldEnu));
        if (instSmid >= 0) smIdSet.add(instSmid);
        keptInstBatchIds.push(instSmid);
      }

      if (instanceWorldYUp.length === 0) continue;

      instancedPreps.push({
        prim,
        matInfo,
        localPosYUp,
        ...(localNormYUp ? { localNormYUp } : {}),
        ...(uv0 ? { uv0 } : {}),
        ...(uv1 ? { uv1 } : {}),
        ...(colors ? { colors } : {}),
        ...(texCoordZ ? { texCoordZ } : {}),
        ...(secTexCoordZ ? { secTexCoordZ } : {}),
        indices: sanitized.indices,
        instanceWorldYUp,
        ...(instBatch ? { instanceBatchIds: new Float32Array(keptInstBatchIds) } : {}),
      });
      continue;
    }

    // Standard non-instanced static primitive
    const hasMat = !isIdentityMatrix(prim.matrix);
    const m = prim.matrix;
    const normMat = hasMat && m ? computeNormalMat3(m) : null;

    const posYUpF64 = new Float64Array(prim.vertexCount * 3);
    for (let i = 0; i < prim.vertexCount; i++) {
      let ex = rawPos[i * 3]!;
      let ey = rawPos[i * 3 + 1]!;
      let ez = rawPos[i * 3 + 2]!;
      if (hasMat && m) {
        const tx = m[0]! * ex + m[4]! * ey + m[8]! * ez + m[12]!;
        const ty = m[1]! * ex + m[5]! * ey + m[9]! * ez + m[13]!;
        const tz = m[2]! * ex + m[6]! * ey + m[10]! * ez + m[14]!;
        ex = tx;
        ey = ty;
        ez = tz;
      }
      expandEnu(ex, ey, ez);

      const [gx, gy, gz] = zUpToYUpPoint([ex, ey, ez]);
      posYUpF64[i * 3] = gx;
      posYUpF64[i * 3 + 1] = gy;
      posYUpF64[i * 3 + 2] = gz;
    }

    let normalsYUp: Float32Array | undefined;
    const rawNorm = attrToFloat32(prim.attributes.normal, 3);
    if (rawNorm) {
      normalsYUp = new Float32Array(prim.vertexCount * 3);
      for (let i = 0; i < prim.vertexCount; i++) {
        let nx = rawNorm[i * 3]!;
        let ny = rawNorm[i * 3 + 1]!;
        let nz = rawNorm[i * 3 + 2]!;
        if (normMat) {
          const tnx = normMat[0]! * nx + normMat[3]! * ny + normMat[6]! * nz;
          const tny = normMat[1]! * nx + normMat[4]! * ny + normMat[7]! * nz;
          const tnz = normMat[2]! * nx + normMat[5]! * ny + normMat[8]! * nz;
          nx = tnx;
          ny = tny;
          nz = tnz;
        }
        const [gnx, gny, gnz] = zUpToYUpPoint([nx, ny, nz]);
        const len = Math.hypot(gnx, gny, gnz);
        normalsYUp[i * 3] = len > 1e-8 ? gnx / len : 0;
        normalsYUp[i * 3 + 1] = len > 1e-8 ? gny / len : 1;
        normalsYUp[i * 3 + 2] = len > 1e-8 ? gnz / len : 0;
      }
    }

    if (batchIds) {
      for (let i = 0; i < filteredIndices.length; i++) {
        const vi = filteredIndices[i]!;
        const id = Math.round(batchIds[vi]!);
        if (id >= 0) smIdSet.add(id);
      }
    }

    staticPreps.push({
      prim,
      matInfo,
      posYUpF64,
      ...(normalsYUp ? { normalsYUp } : {}),
      ...(uv0 ? { uv0 } : {}),
      ...(uv1 ? { uv1 } : {}),
      ...(colors ? { colors } : {}),
      ...(batchIds ? { batchIds } : {}),
      ...(texCoordZ ? { texCoordZ } : {}),
      ...(secTexCoordZ ? { secTexCoordZ } : {}),
      indices: filteredIndices,
    });
  }

  const enuBounds: ObbBox | null =
    Number.isFinite(enuMinX) && Number.isFinite(enuMaxX)
      ? obbFromMinMax([enuMinX, enuMinY, enuMinZ], [enuMaxX, enuMaxY, enuMaxZ])
      : null;

  let rtcCenter: Vec3 = [0, 0, 0];
  if (enuBounds) {
    const [cx, cy, cz] = zUpToYUpPoint([enuBounds[0], enuBounds[1], enuBounds[2]]);
    if (Math.hypot(cx, cy, cz) > rtcThreshold) {
      rtcCenter = [cx, cy, cz];
    }
  }

  const doc = new Document();
  doc.getRoot().getAsset().generator = 's3m-transform';
  const buffer = doc.createBuffer();
  const scene = doc.createScene('Scene');
  const rootNode = doc.createNode('TileRoot');
  if (rtcCenter[0] !== 0 || rtcCenter[1] !== 0 || rtcCenter[2] !== 0) {
    rootNode.setTranslation([rtcCenter[0], rtcCenter[1], rtcCenter[2]]);
  }
  scene.addChild(rootNode);

  const rawTexCache = new Map<string, RawImage | null>();
  const gltfTexCache = new Map<string, Texture>();
  const gltfMatCache = new Map<string, Material>();
  let texturesEncoded = 0;
  let usesKtx2 = false;
  let usesWebp = false;

  const orderedSmIds = Array.from(smIdSet).sort((a, b) => a - b);
  const smIdToFeatureIdx = new Map<number, number>();
  for (let i = 0; i < orderedSmIds.length; i++) smIdToFeatureIdx.set(orderedSmIds[i]!, i);

  const mapBatchIdsToFeatureIdx = (raw: Float32Array): Float32Array => {
    const out = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const idx = smIdToFeatureIdx.get(Math.round(raw[i]!));
      out[i] = idx !== undefined ? idx : 0;
    }
    return out;
  };

  const getRawTex = async (texId: string): Promise<RawImage | null> => {
    if (rawTexCache.has(texId)) return rawTexCache.get(texId) ?? null;
    const s3mTex = tile.textures?.[texId];
    if (!s3mTex) {
      rawTexCache.set(texId, null);
      return null;
    }
    const raw = await decodeS3mTextureToRaw(s3mTex, imageCodec);
    rawTexCache.set(texId, raw);
    return raw;
  };

  const encodeAndCacheTex = async (cacheKey: string, img: RawImage): Promise<Texture> => {
    const existing = gltfTexCache.get(cacheKey);
    if (existing) return existing;
    const encoded = await imageCodec.encode(img, textureFormat, textureQuality);
    if (encoded.mimeType === 'image/ktx2') usesKtx2 = true;
    if (encoded.mimeType === 'image/webp') usesWebp = true;
    const gltfTex = doc.createTexture(cacheKey).setImage(encoded.bytes).setMimeType(encoded.mimeType);
    gltfTexCache.set(cacheKey, gltfTex);
    texturesEncoded++;
    return gltfTex;
  };

  const getGltfTex = async (texId: string, subSpec: SubTileSpec): Promise<{ tex: Texture; raw: RawImage } | null> => {
    const rawFull = await getRawTex(texId);
    if (!rawFull) return null;
    const subImg = extractSubImage(rawFull, subSpec, imageCodec);
    const cacheKey = `${texId}::${subSpec.key}`;
    const tex = await encodeAndCacheTex(cacheKey, subImg);
    return { tex, raw: subImg };
  };

  const getGltfMaterial = async (
    matInfo: S3mMaterialInfo | undefined,
    baseSubTile: SubTileSpec,
    bakeSubTile: SubTileSpec,
    hasUv0: boolean,
    hasUv1: boolean,
    alignedUniqueUv: boolean,
  ): Promise<Material> => {
    const canBakeDiffuse = bakeMode === 'bake-diffuse' && alignedUniqueUv;
    const matKey = `${matInfo?.id ?? '__default__'}|${baseSubTile.key}|${bakeSubTile.key}|${hasUv0 ? 1 : 0}|${hasUv1 ? 1 : 0}|${canBakeDiffuse ? 'bd' : 'oc'}`;
    const cached = gltfMatCache.get(matKey);
    if (cached) return cached;

    const mat = doc.createMaterial(matKey);
    const baseColor = matInfo?.baseColorFactor ?? [1, 1, 1, 1];
    mat.setBaseColorFactor([baseColor[0], baseColor[1], baseColor[2], baseColor[3]]);
    mat.setMetallicFactor(matInfo?.metallicFactor ?? 0.0);
    mat.setRoughnessFactor(matInfo?.roughnessFactor ?? 0.88);
    mat.setDoubleSided(matInfo?.doubleSided ?? true);

    if (matInfo?.alphaMode === 'BLEND') {
      mat.setAlphaMode('BLEND');
    } else if (matInfo?.alphaMode === 'MASK') {
      mat.setAlphaMode('MASK');
      mat.setAlphaCutoff(matInfo.alphaCutoff);
    } else {
      mat.setAlphaMode('OPAQUE');
    }

    const unit0 = matInfo?.units[0];
    const unit1 = matInfo?.units[1];

    // If bake-diffuse with aligned [0,1] UVs, pre-multiply base * bake directly into baseColorTexture!
    if (canBakeDiffuse && unit0 && unit1 && hasUv0 && hasUv1 && baseSubTile.mode !== 'white' && bakeSubTile.mode !== 'white') {
      const raw0Full = await getRawTex(unit0.textureId);
      const raw1Full = await getRawTex(unit1.textureId);
      if (raw0Full && raw1Full) {
        const sub0 = extractSubImage(raw0Full, baseSubTile, imageCodec);
        const sub1 = extractSubImage(raw1Full, bakeSubTile, imageCodec);
        const composited = compositeMultiplyBake(sub0, sub1);
        const compKey = `${unit0.textureId}:${baseSubTile.key}*${unit1.textureId}:${bakeSubTile.key}`;
        const compTex = await encodeAndCacheTex(compKey, composited);
        mat.setBaseColorTexture(compTex);
        if (mat.getAlphaMode() === 'OPAQUE' && hasTransparentPixels(composited)) {
          mat.setAlphaMode('MASK');
          mat.setAlphaCutoff(Math.max(matInfo?.alphaCutoff ?? 0.01, 0.08));
        }
        const info = mat.getBaseColorTextureInfo();
        if (info) {
          info.setTexCoord(0);
          info.setWrapS(GLTF_CLAMP_TO_EDGE);
          info.setWrapT(GLTF_CLAMP_TO_EDGE);
        }
        gltfMatCache.set(matKey, mat);
        return mat;
      }
    }

    if (unit0 && hasUv0 && baseSubTile.mode !== 'white') {
      const baseRes = await getGltfTex(unit0.textureId, baseSubTile);
      if (baseRes) {
        mat.setBaseColorTexture(baseRes.tex);
        if (mat.getAlphaMode() === 'OPAQUE' && hasTransparentPixels(baseRes.raw)) {
          mat.setAlphaMode('MASK');
          mat.setAlphaCutoff(Math.max(matInfo?.alphaCutoff ?? 0.01, 0.08));
        }
        const info = mat.getBaseColorTextureInfo();
        if (info) {
          info.setTexCoord(0);
          info.setWrapS(baseSubTile.mode === 'sub' || unit0.wrapS === 'REPEAT' ? GLTF_REPEAT : GLTF_CLAMP_TO_EDGE);
          info.setWrapT(baseSubTile.mode === 'sub' || unit0.wrapT === 'REPEAT' ? GLTF_REPEAT : GLTF_CLAMP_TO_EDGE);
        }
      }
    }

    if (unit1 && hasUv1 && bakeSubTile.mode !== 'white') {
      const bakeRes = await getGltfTex(unit1.textureId, bakeSubTile);
      if (bakeRes) {
        const isGray = isGrayscaleImage(bakeRes.raw);
        if (bakeMode === 'occlusion' || bakeMode === 'auto' || isGray || bakeMode === 'bake-diffuse') {
          mat.setOcclusionTexture(bakeRes.tex);
          mat.setOcclusionStrength(1.0);
          const occInfo = mat.getOcclusionTextureInfo();
          if (occInfo) {
            occInfo.setTexCoord(1);
            occInfo.setWrapS(bakeSubTile.mode === 'sub' || unit1.wrapS === 'REPEAT' ? GLTF_REPEAT : GLTF_CLAMP_TO_EDGE);
            occInfo.setWrapT(bakeSubTile.mode === 'sub' || unit1.wrapT === 'REPEAT' ? GLTF_REPEAT : GLTF_CLAMP_TO_EDGE);
          }
        }
      }
    }

    gltfMatCache.set(matKey, mat);
    return mat;
  };

  const asBuf = (a: ArrayBufferView): TypedArray => a as unknown as TypedArray;
  let totalTriangles = 0;
  let totalPoints = 0;
  let totalVertices = 0;
  let subAtlasSplits = 0;
  let instancedMeshes = 0;
  let totalInstances = 0;

  // 1. Emit static primitives into root mesh
  const staticMesh = doc.createMesh('TileMesh');
  for (const item of staticPreps) {
    const centered = applyRtcCentering(
      item.posYUpF64,
      rtcCenter[0] !== 0 || rtcCenter[1] !== 0 || rtcCenter[2] !== 0
        ? rtcCenter
        : computeRtcCenter(new Float64Array([0, 0, 0])),
    );

    const buckets = splitTrianglesByTexCoordZ({
      positions: centered.localPositions,
      ...(item.normalsYUp ? { normals: item.normalsYUp } : {}),
      ...(item.uv0 ? { uv0: item.uv0 } : {}),
      ...(item.uv1 ? { uv1: item.uv1 } : {}),
      ...(item.colors ? { colors: item.colors } : {}),
      ...(item.batchIds ? { batchIds: item.batchIds } : {}),
      indices: item.indices,
      ...(item.texCoordZ ? { texCoordZ: item.texCoordZ } : {}),
      ...(item.secTexCoordZ ? { secTexCoordZ: item.secTexCoordZ } : {}),
    });

    if (buckets.length > 1) subAtlasSplits += buckets.length - 1;

    for (const bucket of buckets) {
      const vc = bucket.positions.length / 3;
      if (vc === 0 || bucket.indices.length < 3) continue;

      const normals = bucket.normals ?? computeSmoothNormals(bucket.positions, bucket.indices);
      const gltfMat = await getGltfMaterial(
        item.matInfo,
        bucket.baseSubTile,
        bucket.bakeSubTile,
        !!bucket.uv0,
        !!bucket.uv1,
        uvsAlignedUnitRange(bucket.uv0, bucket.uv1),
      );

      const gltfPrim = doc.createPrimitive().setMaterial(gltfMat);
      gltfPrim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(asBuf(bucket.positions)).setBuffer(buffer));
      gltfPrim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(asBuf(normals)).setBuffer(buffer));
      if (bucket.uv0) {
        gltfPrim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(asBuf(bucket.uv0)).setBuffer(buffer));
      }
      if (bucket.uv1) {
        gltfPrim.setAttribute('TEXCOORD_1', doc.createAccessor().setType('VEC2').setArray(asBuf(bucket.uv1)).setBuffer(buffer));
      }
      if (bucket.colors && !isAllWhiteVertexColor(bucket.colors)) {
        gltfPrim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(asBuf(bucket.colors)).setBuffer(buffer));
      }
      if (bucket.batchIds && bucket.batchIds.some((v) => v >= 0) && orderedSmIds.length > 0) {
        const mapped = mapBatchIdsToFeatureIdx(bucket.batchIds);
        gltfPrim.setAttribute('_FEATURE_ID_0', doc.createAccessor().setType('SCALAR').setArray(asBuf(mapped)).setBuffer(buffer));
      }

      const idxArray = vc <= 65535 ? new Uint16Array(bucket.indices) : bucket.indices;
      gltfPrim.setIndices(doc.createAccessor().setType('SCALAR').setArray(asBuf(idxArray)).setBuffer(buffer));
      staticMesh.addPrimitive(gltfPrim);

      totalVertices += vc;
      totalTriangles += Math.floor(bucket.indices.length / 3);
    }
  }
  if (staticMesh.listPrimitives().length > 0) {
    rootNode.setMesh(staticMesh);
  } else {
    staticMesh.dispose();
  }

  // 2. Emit GPU-instanced primitives via EXT_mesh_gpu_instancing
  if (instancedPreps.length > 0) {
    const instExt = doc.createExtension(EXTMeshGPUInstancing);
    for (let idx = 0; idx < instancedPreps.length; idx++) {
      const item = instancedPreps[idx]!;
      const instMesh = doc.createMesh(`InstMesh_${idx}`);
      const buckets = splitTrianglesByTexCoordZ({
        positions: item.localPosYUp,
        ...(item.localNormYUp ? { normals: item.localNormYUp } : {}),
        ...(item.uv0 ? { uv0: item.uv0 } : {}),
        ...(item.uv1 ? { uv1: item.uv1 } : {}),
        ...(item.colors ? { colors: item.colors } : {}),
        indices: item.indices,
        ...(item.texCoordZ ? { texCoordZ: item.texCoordZ } : {}),
        ...(item.secTexCoordZ ? { secTexCoordZ: item.secTexCoordZ } : {}),
      });

      let meshTris = 0;
      let meshVerts = 0;
      for (const bucket of buckets) {
        const vc = bucket.positions.length / 3;
        if (vc === 0 || bucket.indices.length < 3) continue;
        const normals = bucket.normals ?? computeSmoothNormals(bucket.positions, bucket.indices);
        const gltfMat = await getGltfMaterial(
          item.matInfo,
          bucket.baseSubTile,
          bucket.bakeSubTile,
          !!bucket.uv0,
          !!bucket.uv1,
          uvsAlignedUnitRange(bucket.uv0, bucket.uv1),
        );
        const gltfPrim = doc.createPrimitive().setMaterial(gltfMat);
        gltfPrim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(asBuf(bucket.positions)).setBuffer(buffer));
        gltfPrim.setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(asBuf(normals)).setBuffer(buffer));
        if (bucket.uv0) {
          gltfPrim.setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(asBuf(bucket.uv0)).setBuffer(buffer));
        }
        if (bucket.uv1) {
          gltfPrim.setAttribute('TEXCOORD_1', doc.createAccessor().setType('VEC2').setArray(asBuf(bucket.uv1)).setBuffer(buffer));
        }
        if (bucket.colors && !isAllWhiteVertexColor(bucket.colors)) {
          gltfPrim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(asBuf(bucket.colors)).setBuffer(buffer));
        }
        const idxArray = vc <= 65535 ? new Uint16Array(bucket.indices) : bucket.indices;
        gltfPrim.setIndices(doc.createAccessor().setType('SCALAR').setArray(asBuf(idxArray)).setBuffer(buffer));
        instMesh.addPrimitive(gltfPrim);
        meshVerts += vc;
        meshTris += Math.floor(bucket.indices.length / 3);
      }

      if (instMesh.listPrimitives().length === 0) continue;

      const count = item.instanceWorldYUp.length;
      const translations = new Float32Array(count * 3);
      const rotations = new Float32Array(count * 4);
      const scales = new Float32Array(count * 3);

      for (let i = 0; i < count; i++) {
        const m = item.instanceWorldYUp[i]!;
        const shifted: Mat4 = [
          m[0], m[1], m[2], m[3],
          m[4], m[5], m[6], m[7],
          m[8], m[9], m[10], m[11],
          m[12] - rtcCenter[0], m[13] - rtcCenter[1], m[14] - rtcCenter[2], m[15],
        ];
        const trs = decomposeMat4Trs(shifted);
        translations[i * 3] = trs.translation[0];
        translations[i * 3 + 1] = trs.translation[1];
        translations[i * 3 + 2] = trs.translation[2];
        rotations[i * 4] = trs.rotation[0];
        rotations[i * 4 + 1] = trs.rotation[1];
        rotations[i * 4 + 2] = trs.rotation[2];
        rotations[i * 4 + 3] = trs.rotation[3];
        scales[i * 3] = trs.scale[0];
        scales[i * 3 + 1] = trs.scale[1];
        scales[i * 3 + 2] = trs.scale[2];
      }

      const batch = instExt
        .createInstancedMesh()
        .setAttribute('TRANSLATION', doc.createAccessor().setType('VEC3').setArray(asBuf(translations)).setBuffer(buffer))
        .setAttribute('ROTATION', doc.createAccessor().setType('VEC4').setArray(asBuf(rotations)).setBuffer(buffer))
        .setAttribute('SCALE', doc.createAccessor().setType('VEC3').setArray(asBuf(scales)).setBuffer(buffer));

      if (item.instanceBatchIds && item.instanceBatchIds.length === count) {
        batch.setAttribute(
          '_FEATURE_ID_0',
          doc.createAccessor().setType('SCALAR').setArray(asBuf(item.instanceBatchIds)).setBuffer(buffer),
        );
      }

      const instNode = doc.createNode(`InstNode_${idx}`).setMesh(instMesh).setExtension('EXT_mesh_gpu_instancing', batch);
      rootNode.addChild(instNode);

      instancedMeshes++;
      totalInstances += count;
      totalVertices += meshVerts;
      totalTriangles += meshTris * count;
    }
  }

  // 2.5 Emit Point Cloud & 3DGS primitives (glTF mode = POINTS)
  if (pointPreps.length > 0) {
    const ptMesh = doc.createMesh('PointCloudMesh');
    const ptMat = doc.createMaterial('PointCloudMaterial').setMetallicFactor(0).setRoughnessFactor(1);
    for (const item of pointPreps) {
      const centered = applyRtcCentering(
        item.posYUpF64,
        rtcCenter[0] !== 0 || rtcCenter[1] !== 0 || rtcCenter[2] !== 0
          ? rtcCenter
          : computeRtcCenter(new Float64Array([0, 0, 0])),
      );
      const vc = centered.localPositions.length / 3;
      if (vc === 0) continue;
      const ptPrim = doc.createPrimitive().setMode(Primitive.Mode.POINTS ?? 0).setMaterial(ptMat);
      ptPrim.setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(asBuf(centered.localPositions)).setBuffer(buffer));
      if (item.colors) {
        ptPrim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC4').setArray(asBuf(item.colors)).setBuffer(buffer));
      }
      if (item.batchIds && item.batchIds.some((v) => v >= 0) && orderedSmIds.length > 0) {
        ptPrim.setAttribute(
          '_FEATURE_ID_0',
          doc.createAccessor().setType('SCALAR').setArray(asBuf(mapBatchIdsToFeatureIdx(item.batchIds))).setBuffer(buffer),
        );
      }
      if (item.splatScales && item.splatRotations) {
        ptPrim.setAttribute('_SCALE', doc.createAccessor().setType('VEC3').setArray(asBuf(item.splatScales)).setBuffer(buffer));
        ptPrim.setAttribute('_ROTATION', doc.createAccessor().setType('VEC4').setArray(asBuf(item.splatRotations)).setBuffer(buffer));
        if (item.splatOpacities) {
          ptPrim.setAttribute('_OPACITY', doc.createAccessor().setType('SCALAR').setArray(asBuf(item.splatOpacities)).setBuffer(buffer));
        }
      }
      ptMesh.addPrimitive(ptPrim);
      totalPoints += vc;
      totalVertices += vc;
    }
    if (ptMesh.listPrimitives().length > 0) {
      rootNode.addChild(doc.createNode('PointCloudNode').setMesh(ptMesh));
    } else {
      ptMesh.dispose();
    }
  }

  // 3. Optional WebP / KTX2 extension registration & geometry compression (Quantize / MeshOpt)
  if (usesWebp) {
    doc.createExtension(EXTTextureWebP).setRequired(true);
  }
  if (usesKtx2) {
    doc.createExtension(KHRTextureBasisu).setRequired(true);
  }

  if (meshCompression === 'quantize' || meshCompression === 'meshopt') {
    await doc.transform(quantize({ quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12 }));
  }

  const io = new WebIO().registerExtensions([
    EXTMeshGPUInstancing,
    EXTTextureWebP,
    KHRMeshQuantization,
    EXTMeshoptCompression,
    KHRTextureBasisu,
  ]);

  if (meshCompression === 'meshopt') {
    await MeshoptEncoder.ready;
    doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({
      method: EXTMeshoptCompression.EncoderMethod.QUANTIZE,
    });
    io.registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  }

  let glb: Uint8Array = await io.writeBinary(doc);

  // Attach standard OGC 3D Tiles 1.1 EXT_mesh_features & EXT_structural_metadata property table
  if (orderedSmIds.length > 0) {
    glb = attachStructuralMetadataToGlb(glb, orderedSmIds, options.attributeTable);
  }

  return {
    glb,
    enuBounds,
    triangleCount: totalTriangles,
    pointCount: totalPoints,
    vertexCount: totalVertices,
    instancedMeshes,
    totalInstances,
    smIds: orderedSmIds,
    subAtlasSplits,
    texturesEncoded,
    repairedPrimitives,
  };
}

/** Read a binary GLB buffer back into a @gltf-transform Document (with M2/M3 extensions & MeshOpt decoder). */
export async function readGlbDocument(glb: Uint8Array): Promise<Document> {
  await MeshoptDecoder.ready;
  const io = new WebIO()
    .registerExtensions([
      EXTMeshGPUInstancing,
      EXTTextureWebP,
      KHRMeshQuantization,
      EXTMeshoptCompression,
      KHRTextureBasisu,
    ])
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  return io.readBinary(glb);
}
