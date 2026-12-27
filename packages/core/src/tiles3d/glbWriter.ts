import { Document, WebIO, type Material, type Texture, type TypedArray } from '@gltf-transform/core';
import {
  cropRawImage,
  flipRawImageY,
  isGrayscaleImage,
  type ImageCodec,
  type RawImage,
  type TargetTextureFormat,
} from '../codec/index.ts';
import {
  applyRtcCentering,
  computeRtcCenter,
  obbFromMinMax,
  zUpToYUpPoint,
  type ObbBox,
  type Vec3,
} from '../math/index.ts';
import { parseS3mMaterials, type S3mMaterialInfo } from '../s3m/materials.ts';
import {
  assembleTileGeometry,
  decodeTextureData,
  type ParsedTile,
  type PlainAttribute,
  type PrimitiveData,
  type S3MTexture,
} from '../s3m/s3mThreeBridge.ts';
import { splitTrianglesByTexCoordZ, type SubTileSpec } from '../transforms/subAtlas.ts';

export type BakeMode = 'auto' | 'occlusion' | 'bake-diffuse';

export interface TileGlbOptions {
  readonly textureFormat?: TargetTextureFormat;
  readonly textureQuality?: number;
  readonly bakeMode?: BakeMode;
  /** Threshold distance (m) above which RTC local centering is applied (default 100m). */
  readonly rtcThresholdMeters?: number;
}

export interface TileGlbResult {
  readonly glb: Uint8Array;
  readonly enuBounds: ObbBox | null;
  readonly triangleCount: number;
  readonly vertexCount: number;
  readonly smIds: readonly number[];
  readonly subAtlasSplits: number;
  readonly texturesEncoded: number;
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

/** Compute inverse-transpose 3x3 normal matrix from column-major 4x4 matrix. */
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
  // Transpose of inverse = cofactor matrix / det (column-major)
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

async function decodeS3mTextureToRaw(tex: S3MTexture, codec: ImageCodec): Promise<RawImage | null> {
  if (!tex || !tex.width || !tex.height || !tex.data || tex.data.byteLength === 0) {
    return null;
  }
  // If WebP compressed in Node/Bun (no createImageBitmap), route directly through ImageCodec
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
    // DXTTextureDecode internally writes rows bottom-to-top (height - 1 - sy), which cancels out
    // only when tex.flipY is true (S3MBLOCK). For standard S3M v1/v2/v3 DXT & CRN textures
    // (tex.flipY falsy), un-flip Y so row 0 aligns with DXT block row 0 (yTran = 0 / glTF v = 0).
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
 * - Applies geode matrices in float64 precision
 * - Splits TextureCoordMatrix sub-atlases losslessly into standard REPEAT sub-textures
 * - Maps dual-texture baked shadows (unit[1] + uv1 + optional aSecTexCoordZ) to glTF occlusionTexture
 * - Converts Z-up ENU -> glTF Y-up with automatic RTC local centering to prevent float32 jitter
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
  const rtcThreshold = options.rtcThresholdMeters ?? 100;

  const geom = assembleTileGeometry(tile, { batching: false, dedupeCoincident: false });
  const materialMap = parseS3mMaterials(tile.materials);

  // First pass: collect ENU bounds & prepare float64 Y-up positions across all triangle primitives
  interface PreparedPrimitive {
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
  const prepared: PreparedPrimitive[] = [];
  const smIdSet = new Set<number>();

  for (const prim of geom.primitives) {
    // M1 covers standard triangle meshes (primitiveType = 4)
    if (prim.primitiveType !== 4 || prim.vertexCount === 0) continue;

    const rawPos = attrToFloat32(prim.attributes.position, 3);
    if (!rawPos) continue;

    const rawIndices = prim.index;
    const indices = rawIndices
      ? rawIndices instanceof Uint32Array
        ? rawIndices
        : new Uint32Array(rawIndices)
      : (() => {
          const seq = new Uint32Array(prim.vertexCount);
          for (let i = 0; i < prim.vertexCount; i++) seq[i] = i;
          return seq;
        })();

    if (indices.length < 3) continue;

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
      if (ex < enuMinX) enuMinX = ex;
      if (ex > enuMaxX) enuMaxX = ex;
      if (ey < enuMinY) enuMinY = ey;
      if (ey > enuMaxY) enuMaxY = ey;
      if (ez < enuMinZ) enuMinZ = ez;
      if (ez > enuMaxZ) enuMaxZ = ez;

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
        if (len > 1e-8) {
          normalsYUp[i * 3] = gnx / len;
          normalsYUp[i * 3 + 1] = gny / len;
          normalsYUp[i * 3 + 2] = gnz / len;
        } else {
          normalsYUp[i * 3] = 0;
          normalsYUp[i * 3 + 1] = 1;
          normalsYUp[i * 3 + 2] = 0;
        }
      }
    }

    const uv0 = attrToFloat32(prim.attributes.uv, 2);
    const uv1 = attrToFloat32(prim.attributes.uv1, 2);
    const colors = attrToFloat32(prim.attributes.aColor, 4);
    const batchIds = attrToFloat32(prim.attributes.aBatchId, 1);
    const texCoordZ = attrToFloat32(prim.attributes.aTexCoordZ, 1);
    const secTexCoordZ = attrToFloat32(prim.attributes.aSecTexCoordZ, 1);

    if (batchIds) {
      for (let i = 0; i < batchIds.length; i++) {
        const id = Math.round(batchIds[i]!);
        if (id >= 0) smIdSet.add(id);
      }
    }

    const matId = prim.passNames[0];
    const matInfo = matId ? materialMap.get(matId) : undefined;
    prepared.push({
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
      indices,
    });
  }

  const enuBounds: ObbBox | null =
    Number.isFinite(enuMinX) && Number.isFinite(enuMaxX)
      ? obbFromMinMax([enuMinX, enuMinY, enuMinZ], [enuMaxX, enuMaxY, enuMaxZ])
      : null;

  // Determine RTC center in Y-up glTF space
  let rtcCenter: Vec3 = [0, 0, 0];
  if (enuBounds) {
    const [cx, cy, cz] = zUpToYUpPoint([enuBounds[0], enuBounds[1], enuBounds[2]]);
    if (Math.hypot(cx, cy, cz) > rtcThreshold) {
      rtcCenter = [cx, cy, cz];
    }
  }

  // Build glTF Document
  const doc = new Document();
  doc.getRoot().getAsset().generator = 's3m-transform';
  const buffer = doc.createBuffer();
  const scene = doc.createScene('Scene');
  const rootNode = doc.createNode('TileRoot');
  if (rtcCenter[0] !== 0 || rtcCenter[1] !== 0 || rtcCenter[2] !== 0) {
    rootNode.setTranslation([rtcCenter[0], rtcCenter[1], rtcCenter[2]]);
  }
  scene.addChild(rootNode);

  // Decode & cache raw S3M textures + encoded glTF textures (deduplicated across buckets!)
  const rawTexCache = new Map<string, RawImage | null>();
  const gltfTexCache = new Map<string, Texture>();
  const gltfMatCache = new Map<string, Material>();
  let texturesEncoded = 0;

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

  const getGltfTex = async (texId: string, subSpec: SubTileSpec): Promise<{ tex: Texture; raw: RawImage } | null> => {
    const rawFull = await getRawTex(texId);
    if (!rawFull) return null;
    const cacheKey = `${texId}::${subSpec.key}`;
    const subImg = extractSubImage(rawFull, subSpec, imageCodec);
    const existing = gltfTexCache.get(cacheKey);
    if (existing) return { tex: existing, raw: subImg };

    const encoded = await imageCodec.encode(subImg, textureFormat, textureQuality);
    const gltfTex = doc
      .createTexture(cacheKey)
      .setImage(encoded.bytes)
      .setMimeType(encoded.mimeType);
    gltfTexCache.set(cacheKey, gltfTex);
    texturesEncoded++;
    return { tex: gltfTex, raw: subImg };
  };

  const getGltfMaterial = async (
    matInfo: S3mMaterialInfo | undefined,
    baseSubTile: SubTileSpec,
    bakeSubTile: SubTileSpec,
    hasUv0: boolean,
    hasUv1: boolean,
  ): Promise<Material> => {
    const matKey = `${matInfo?.id ?? '__default__'}|${baseSubTile.key}|${bakeSubTile.key}|${hasUv0 ? 1 : 0}|${hasUv1 ? 1 : 0}`;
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

    if (unit0 && hasUv0 && baseSubTile.mode !== 'white') {
      const baseRes = await getGltfTex(unit0.textureId, baseSubTile);
      if (baseRes) {
        mat.setBaseColorTexture(baseRes.tex);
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

  let totalTriangles = 0;
  let totalVertices = 0;
  let subAtlasSplits = 0;
  const mesh = doc.createMesh('TileMesh');

  for (const item of prepared) {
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

    if (buckets.length > 1) {
      subAtlasSplits += buckets.length - 1;
    }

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
      );

      const gltfPrim = doc.createPrimitive().setMaterial(gltfMat);
      const asBuf = (a: ArrayBufferView): TypedArray => a as unknown as TypedArray;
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
      if (bucket.batchIds) {
        const hasValidBatch = bucket.batchIds.some((v) => v >= 0);
        if (hasValidBatch) {
          gltfPrim.setAttribute(
            '_FEATURE_ID_0',
            doc.createAccessor().setType('SCALAR').setArray(asBuf(bucket.batchIds)).setBuffer(buffer),
          );
        }
      }

      const idxArray = vc <= 65535 ? new Uint16Array(bucket.indices) : bucket.indices;
      gltfPrim.setIndices(doc.createAccessor().setType('SCALAR').setArray(asBuf(idxArray)).setBuffer(buffer));
      mesh.addPrimitive(gltfPrim);

      totalVertices += vc;
      totalTriangles += Math.floor(bucket.indices.length / 3);
    }
  }

  if (mesh.listPrimitives().length > 0) {
    rootNode.setMesh(mesh);
  }

  const io = new WebIO();
  const glb = await io.writeBinary(doc);

  return {
    glb,
    enuBounds,
    triangleCount: totalTriangles,
    vertexCount: totalVertices,
    smIds: Array.from(smIdSet).sort((a, b) => a - b),
    subAtlasSplits,
    texturesEncoded,
  };
}

/** Read a binary GLB buffer back into a @gltf-transform Document (used by verifier & tests). */
export async function readGlbDocument(glb: Uint8Array): Promise<Document> {
  const io = new WebIO();
  return io.readBinary(glb);
}
