import { Logger, WebIO, type Accessor, type Document, type Material, type Node as GltfNode, type Texture } from '@gltf-transform/core';
import {
  EXTMeshGPUInstancing,
  EXTMeshoptCompression,
  EXTTextureWebP,
  KHRMeshQuantization,
  KHRTextureBasisu,
} from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import {
  multiplyMat4,
  transformPointMat4,
  yUpToZUpMatrix4,
  yUpToZUpPoint,
  type Mat4,
  type Vec3,
} from '../math/index.ts';
import type { AttributeTableMap, FeatureAttributeRow } from '../s3m/attributes.ts';
import { extractStructuralMetadataFromGlb } from './metadataExt.ts';

export type Tiles3dPayloadKind = 'glb' | 'b3dm' | 'i3dm' | 'pnts';

export interface Parsed3dTileTexture {
  readonly id: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface Parsed3dTileMaterial {
  readonly id: string;
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
  readonly diffuseTextureId?: string;
  readonly occlusionTextureId?: string;
  readonly occlusionTexCoord?: number;
  readonly occlusionStrength?: number;
}

export interface Parsed3dTilePrimitive {
  readonly name: string;
  readonly mode: 'TRIANGLES' | 'LINES' | 'POINTS';
  /** Packed XYZ coordinates in S3M Z-up local tile frame (meters). */
  readonly positions: Float32Array;
  /** Optional packed XYZ normals in S3M Z-up local tile frame. */
  readonly normals?: Float32Array;
  /** Optional packed RGBA8 vertex colors (4 bytes/vertex). */
  readonly colors?: Uint8Array;
  readonly uv0?: Float32Array;
  readonly uv1?: Float32Array;
  readonly indices?: Uint16Array | Uint32Array;
  readonly materialId: string;
  /** Optional per-vertex SmID (non-instanced) or per-instance SmID (instanced). */
  readonly smIds?: Int32Array;
  /** Optional per-instance 4x4 column-major matrices in S3M Z-up frame. */
  readonly instanceMatrices?: readonly Mat4[];
}

export interface Parsed3dTile {
  readonly kind: Tiles3dPayloadKind;
  readonly primitives: readonly Parsed3dTilePrimitive[];
  readonly textures: readonly Parsed3dTileTexture[];
  readonly materials: readonly Parsed3dTileMaterial[];
  readonly attributes: AttributeTableMap;
}

export interface UnpackedB3dm {
  readonly featureTable: Record<string, unknown>;
  readonly batchTable: Record<string, unknown>;
  readonly rtcCenter?: Vec3;
  readonly glb: Uint8Array;
}

export interface UnpackedI3dm {
  readonly featureTable: Record<string, unknown>;
  readonly batchTable: Record<string, unknown>;
  readonly rtcCenter?: Vec3;
  readonly instanceMatrices: readonly Mat4[];
  readonly glb: Uint8Array;
}

export interface UnpackedPnts {
  readonly featureTable: Record<string, unknown>;
  readonly batchTable: Record<string, unknown>;
  readonly rtcCenter?: Vec3;
  readonly positions: Float32Array;
  readonly colors?: Uint8Array;
  readonly normals?: Float32Array;
}

interface TextDecoderCtor {
  new (label?: string): { decode(input?: Uint8Array): string };
}

function decodeUtf8(bytes: Uint8Array): string {
  const TD = (globalThis as unknown as { TextDecoder: TextDecoderCtor }).TextDecoder;
  return new TD('utf-8').decode(bytes);
}

function parseJsonSafe(bytes: Uint8Array): Record<string, unknown> {
  if (bytes.byteLength === 0) return {};
  const str = decodeUtf8(bytes).replace(/\0+$/, '').trim();
  if (!str) return {};
  try {
    const v = JSON.parse(str);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readVec3Prop(obj: Record<string, unknown>, key: string): Vec3 | undefined {
  const v = obj[key];
  if (Array.isArray(v) && v.length >= 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return [Number(v[0]), Number(v[1]), Number(v[2])];
  }
  return undefined;
}

function readMagic(bytes: Uint8Array): string {
  if (bytes.byteLength < 4) return '';
  return String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
}

/** Unpack a 3D Tiles 1.0 `.b3dm` (Batched 3D Model) container. */
export function unpackB3dm(bytes: Uint8Array): UnpackedB3dm {
  if (bytes.byteLength < 28 || readMagic(bytes) !== 'b3dm') {
    throw new Error('Invalid b3dm header');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ftJsonLen = dv.getUint32(12, true);
  const ftBinLen = dv.getUint32(16, true);
  const btJsonLen = dv.getUint32(20, true);
  const btBinLen = dv.getUint32(24, true);

  let off = 28;
  const featureTable = parseJsonSafe(bytes.subarray(off, off + ftJsonLen));
  off += ftJsonLen + ftBinLen;
  const batchTable = parseJsonSafe(bytes.subarray(off, off + btJsonLen));
  off += btJsonLen + btBinLen;
  const glb = bytes.subarray(off);
  const rtcCenter = readVec3Prop(featureTable, 'RTC_CENTER');

  return {
    featureTable,
    batchTable,
    ...(rtcCenter ? { rtcCenter } : {}),
    glb,
  };
}

/** Unpack a 3D Tiles 1.0 `.i3dm` (Instanced 3D Model) container. */
export function unpackI3dm(bytes: Uint8Array): UnpackedI3dm {
  if (bytes.byteLength < 32 || readMagic(bytes) !== 'i3dm') {
    throw new Error('Invalid i3dm header');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ftJsonLen = dv.getUint32(12, true);
  const ftBinLen = dv.getUint32(16, true);
  const btJsonLen = dv.getUint32(20, true);
  const btBinLen = dv.getUint32(24, true);
  const gltfFormat = dv.getUint32(28, true);
  if (gltfFormat !== 1) {
    throw new Error(`Unsupported i3dm gltfFormat=${gltfFormat}; only embedded binary GLB (1) is supported`);
  }

  let off = 32;
  const featureTable = parseJsonSafe(bytes.subarray(off, off + ftJsonLen));
  off += ftJsonLen;
  const ftBin = bytes.subarray(off, off + ftBinLen);
  off += ftBinLen;
  const batchTable = parseJsonSafe(bytes.subarray(off, off + btJsonLen));
  off += btJsonLen + btBinLen;
  const glb = bytes.subarray(off);

  const count = Number(featureTable.INSTANCES_LENGTH ?? 0);
  const rtcCenter = readVec3Prop(featureTable, 'RTC_CENTER');
  const posRef = featureTable.POSITION as { byteOffset?: number } | undefined;
  const scaleRef = featureTable.SCALE as { byteOffset?: number } | undefined;
  const scaleNonUniformRef = featureTable.SCALE_NON_UNIFORM as { byteOffset?: number } | undefined;
  const normalUpRef = featureTable.NORMAL_UP as { byteOffset?: number } | undefined;
  const normalRightRef = featureTable.NORMAL_RIGHT as { byteOffset?: number } | undefined;

  const ftDv = new DataView(ftBin.buffer, ftBin.byteOffset, ftBin.byteLength);
  const matrices: Mat4[] = [];

  for (let i = 0; i < count; i++) {
    let tx = 0, ty = 0, tz = 0;
    if (posRef && typeof posRef.byteOffset === 'number') {
      const o = posRef.byteOffset + i * 12;
      tx = ftDv.getFloat32(o, true);
      ty = ftDv.getFloat32(o + 4, true);
      tz = ftDv.getFloat32(o + 8, true);
    }
    if (rtcCenter) {
      tx += rtcCenter[0];
      ty += rtcCenter[1];
      tz += rtcCenter[2];
    }
    let sx = 1, sy = 1, sz = 1;
    if (scaleRef && typeof scaleRef.byteOffset === 'number') {
      const s = ftDv.getFloat32(scaleRef.byteOffset + i * 4, true);
      sx = sy = sz = s;
    }
    if (scaleNonUniformRef && typeof scaleNonUniformRef.byteOffset === 'number') {
      const o = scaleNonUniformRef.byteOffset + i * 12;
      sx = ftDv.getFloat32(o, true);
      sy = ftDv.getFloat32(o + 4, true);
      sz = ftDv.getFloat32(o + 8, true);
    }
    let rx = 1, ry = 0, rz = 0;
    let ux = 0, uy = 0, uz = 1;
    let fx = 0, fy = 1, fz = 0;
    if (
      normalUpRef &&
      normalRightRef &&
      typeof normalUpRef.byteOffset === 'number' &&
      typeof normalRightRef.byteOffset === 'number'
    ) {
      const ou = normalUpRef.byteOffset + i * 12;
      const or = normalRightRef.byteOffset + i * 12;
      ux = ftDv.getFloat32(ou, true);
      uy = ftDv.getFloat32(ou + 4, true);
      uz = ftDv.getFloat32(ou + 8, true);
      rx = ftDv.getFloat32(or, true);
      ry = ftDv.getFloat32(or + 4, true);
      rz = ftDv.getFloat32(or + 8, true);
      // forward = up x right
      fx = uy * rz - uz * ry;
      fy = uz * rx - ux * rz;
      fz = ux * ry - uy * rx;
    }

    matrices.push([
      rx * sx, ry * sx, rz * sx, 0,
      fx * sy, fy * sy, fz * sy, 0,
      ux * sz, uy * sz, uz * sz, 0,
      tx, ty, tz, 1,
    ]);
  }

  return {
    featureTable,
    batchTable,
    ...(rtcCenter ? { rtcCenter } : {}),
    instanceMatrices: matrices,
    glb,
  };
}

/** Unpack a 3D Tiles 1.0 `.pnts` (Point Cloud) container. */
export function unpackPnts(bytes: Uint8Array): UnpackedPnts {
  if (bytes.byteLength < 28 || readMagic(bytes) !== 'pnts') {
    throw new Error('Invalid pnts header');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ftJsonLen = dv.getUint32(12, true);
  const ftBinLen = dv.getUint32(16, true);
  const btJsonLen = dv.getUint32(20, true);

  let off = 28;
  const featureTable = parseJsonSafe(bytes.subarray(off, off + ftJsonLen));
  off += ftJsonLen;
  const ftBin = bytes.subarray(off, off + ftBinLen);
  off += ftBinLen;
  const batchTable = parseJsonSafe(bytes.subarray(off, off + btJsonLen));

  const count = Number(featureTable.POINTS_LENGTH ?? 0);
  const rtcCenter = readVec3Prop(featureTable, 'RTC_CENTER');
  const posRef = featureTable.POSITION as { byteOffset?: number } | undefined;
  const rgbRef = featureTable.RGB as { byteOffset?: number } | undefined;
  const rgbaRef = featureTable.RGBA as { byteOffset?: number } | undefined;
  const normalRef = featureTable.NORMAL as { byteOffset?: number } | undefined;

  const ftDv = new DataView(ftBin.buffer, ftBin.byteOffset, ftBin.byteLength);
  const positions = new Float32Array(count * 3);
  if (posRef && typeof posRef.byteOffset === 'number') {
    for (let i = 0; i < count; i++) {
      const o = posRef.byteOffset + i * 12;
      positions[i * 3] = ftDv.getFloat32(o, true) + (rtcCenter?.[0] ?? 0);
      positions[i * 3 + 1] = ftDv.getFloat32(o + 4, true) + (rtcCenter?.[1] ?? 0);
      positions[i * 3 + 2] = ftDv.getFloat32(o + 8, true) + (rtcCenter?.[2] ?? 0);
    }
  }

  let colors: Uint8Array | undefined;
  if (rgbaRef && typeof rgbaRef.byteOffset === 'number') {
    colors = ftBin.slice(rgbaRef.byteOffset, rgbaRef.byteOffset + count * 4);
  } else if (rgbRef && typeof rgbRef.byteOffset === 'number') {
    colors = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const o = rgbRef.byteOffset + i * 3;
      colors[i * 4] = ftBin[o]!;
      colors[i * 4 + 1] = ftBin[o + 1]!;
      colors[i * 4 + 2] = ftBin[o + 2]!;
      colors[i * 4 + 3] = 255;
    }
  }

  let normals: Float32Array | undefined;
  if (normalRef && typeof normalRef.byteOffset === 'number') {
    normals = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const o = normalRef.byteOffset + i * 12;
      normals[i * 3] = ftDv.getFloat32(o, true);
      normals[i * 3 + 1] = ftDv.getFloat32(o + 4, true);
      normals[i * 3 + 2] = ftDv.getFloat32(o + 8, true);
    }
  }

  return {
    featureTable,
    batchTable,
    ...(rtcCenter ? { rtcCenter } : {}),
    positions,
    ...(colors ? { colors } : {}),
    ...(normals ? { normals } : {}),
  };
}

let cachedWebIo: Promise<WebIO> | null = null;
async function getReaderWebIo(): Promise<WebIO> {
  if (!cachedWebIo) {
    cachedWebIo = (async () => {
      await MeshoptDecoder.ready;
      return new WebIO()
        .setLogger(new Logger(Logger.Verbosity.SILENT))
        .registerExtensions([
          EXTMeshGPUInstancing,
          EXTMeshoptCompression,
          EXTTextureWebP,
          KHRMeshQuantization,
          KHRTextureBasisu,
        ])
        .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
    })();
  }
  return cachedWebIo;
}

const IDENTITY_MAT4: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

function nodeLocalMatrix(node: GltfNode): Mat4 {
  const m = node.getMatrix();
  if (m && m.length === 16) return m as unknown as Mat4;
  return IDENTITY_MAT4;
}

function extractBatchAttributes(batchTable: Record<string, unknown>): {
  batchIndexToSmid: number[];
  attributes: AttributeTableMap;
} {
  const attributes: AttributeTableMap = new Map();
  const keys = Object.keys(batchTable).filter((k) => Array.isArray(batchTable[k]));
  if (keys.length === 0) return { batchIndexToSmid: [], attributes };

  const smidKey = keys.find((k) => /^smid$/i.test(k) || /^id$/i.test(k));
  const rowCount = (batchTable[keys[0]!] as unknown[]).length;
  const batchIndexToSmid: number[] = new Array(rowCount);

  for (let i = 0; i < rowCount; i++) {
    const rawId = smidKey ? Number((batchTable[smidKey] as unknown[])[i]) : i;
    const smid = Number.isFinite(rawId) ? Math.round(rawId) : i;
    batchIndexToSmid[i] = smid;
    const rec: FeatureAttributeRow = {};
    for (const k of keys) {
      const val = (batchTable[k] as unknown[])[i];
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        rec[k] = val;
      }
    }
    attributes.set(smid, rec);
  }
  return { batchIndexToSmid, attributes };
}

function readAccessorFloat32(acc: Accessor, components: number): Float32Array {
  const count = acc.getCount();
  const out = new Float32Array(count * components);
  const tmp = new Array<number>(components);
  for (let i = 0; i < count; i++) {
    acc.getElement(i, tmp);
    for (let c = 0; c < components; c++) {
      out[i * components + c] = tmp[c] ?? 0;
    }
  }
  return out;
}

function readAccessorColorsU8(acc: Accessor): Uint8Array {
  const count = acc.getCount();
  const size = acc.getElementSize();
  const out = new Uint8Array(count * 4);
  const tmp = new Array<number>(size);
  for (let i = 0; i < count; i++) {
    acc.getElement(i, tmp);
    const scale = acc.getComponentType() === 5121 ? 1 : 255;
    out[i * 4] = Math.max(0, Math.min(255, Math.round((tmp[0] ?? 1) * scale)));
    out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round((tmp[1] ?? 1) * scale)));
    out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round((tmp[2] ?? 1) * scale)));
    out[i * 4 + 3] = size >= 4 ? Math.max(0, Math.min(255, Math.round((tmp[3] ?? 1) * scale))) : 255;
  }
  return out;
}

function trsToMat4(t: Vec3, q: readonly [number, number, number, number], s: Vec3): Mat4 {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}

function readNodeGpuInstancesYUp(node: GltfNode): Mat4[] | null {
  const inst = node.getExtension('EXT_mesh_gpu_instancing') as unknown as {
    getAttribute?(name: string): Accessor | null;
  } | null;
  if (!inst || typeof inst.getAttribute !== 'function') return null;

  const tAcc = inst.getAttribute('TRANSLATION');
  const rAcc = inst.getAttribute('ROTATION');
  const sAcc = inst.getAttribute('SCALE');
  const count = tAcc?.getCount() ?? rAcc?.getCount() ?? sAcc?.getCount() ?? 0;
  if (count === 0) return null;

  const mats: Mat4[] = [];
  const tv = [0, 0, 0];
  const rv = [0, 0, 0, 1];
  const sv = [1, 1, 1];
  for (let i = 0; i < count; i++) {
    if (tAcc) tAcc.getElement(i, tv);
    if (rAcc) rAcc.getElement(i, rv);
    if (sAcc) sAcc.getElement(i, sv);
    mats.push(
      trsToMat4(
        [tv[0]!, tv[1]!, tv[2]!],
        [rv[0]!, rv[1]!, rv[2]!, rv[3]!],
        [sv[0]!, sv[1]!, sv[2]!],
      ),
    );
  }
  return mats;
}

export interface ReadTiles3dOptions {
  /** Optional extra 4x4 column-major transform applied in Z-up tile space (e.g. tile -> root ENU offset). */
  readonly tileToRootZUp?: Mat4;
}

/**
 * Read a 3D Tiles 1.1 (`.glb`) or 3D Tiles 1.0 (`.b3dm` / `.i3dm` / `.pnts`) binary payload
 * into host-agnostic Z-up S3M-ready geometry, PBR materials, textures, GPU instances, and SmID attributes.
 */
export async function readTiles3dPayload(
  bytes: Uint8Array,
  options: ReadTiles3dOptions = {},
): Promise<Parsed3dTile> {
  const magic = readMagic(bytes);
  const tileToRoot = options.tileToRootZUp ?? IDENTITY_MAT4;

  if (magic === 'pnts') {
    const pnts = unpackPnts(bytes);
    const { batchIndexToSmid, attributes } = extractBatchAttributes(pnts.batchTable);
    const count = pnts.positions.length / 3;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const pt = transformPointMat4(tileToRoot, [
        pnts.positions[i * 3]!,
        pnts.positions[i * 3 + 1]!,
        pnts.positions[i * 3 + 2]!,
      ]);
      positions[i * 3] = pt[0];
      positions[i * 3 + 1] = pt[1];
      positions[i * 3 + 2] = pt[2];
    }
    const smIds = batchIndexToSmid.length === count ? Int32Array.from(batchIndexToSmid) : undefined;
    return {
      kind: 'pnts',
      primitives: [
        {
          name: 'PointCloud_0',
          mode: 'POINTS',
          positions,
          ...(pnts.normals ? { normals: pnts.normals } : {}),
          ...(pnts.colors ? { colors: pnts.colors } : {}),
          materialId: 'Mat_PointCloud',
          ...(smIds ? { smIds } : {}),
        },
      ],
      textures: [],
      materials: [
        {
          id: 'Mat_PointCloud',
          baseColorFactor: [1, 1, 1, 1],
          metallicFactor: 0,
          roughnessFactor: 1,
          alphaMode: 'OPAQUE',
          alphaCutoff: 0.5,
          doubleSided: true,
        },
      ],
      attributes,
    };
  }

  let kind: Tiles3dPayloadKind = 'glb';
  let glbBytes = bytes;
  let rtcCenterZUp: Vec3 | undefined;
  let batchTable: Record<string, unknown> = {};
  let i3dmMatricesZUp: readonly Mat4[] | undefined;

  if (magic === 'b3dm') {
    kind = 'b3dm';
    const b3dm = unpackB3dm(bytes);
    glbBytes = b3dm.glb;
    rtcCenterZUp = b3dm.rtcCenter;
    batchTable = b3dm.batchTable;
  } else if (magic === 'i3dm') {
    kind = 'i3dm';
    const i3dm = unpackI3dm(bytes);
    glbBytes = i3dm.glb;
    rtcCenterZUp = i3dm.rtcCenter;
    batchTable = i3dm.batchTable;
    i3dmMatricesZUp = i3dm.instanceMatrices;
  }

  const { batchIndexToSmid, attributes } = extractBatchAttributes(batchTable);
  const meta = extractStructuralMetadataFromGlb(glbBytes);
  const featureIdMap =
    meta.featureIndexToSmid.length > 0 ? meta.featureIndexToSmid : batchIndexToSmid;
  for (const [id, rec] of meta.attributes) {
    attributes.set(id, { ...(attributes.get(id) ?? {}), ...rec });
  }
  const io = await getReaderWebIo();
  const doc: Document = await io.readBinary(glbBytes);

  // Extract textures
  const texIdMap = new Map<Texture, string>();
  const textures: Parsed3dTileTexture[] = [];
  doc.getRoot().listTextures().forEach((tex, idx) => {
    const img = tex.getImage();
    if (!img) return;
    const id = tex.getName() || `tex_${idx}`;
    texIdMap.set(tex, id);
    textures.push({
      id,
      mimeType: tex.getMimeType() || 'image/png',
      bytes: new Uint8Array(img),
    });
  });

  // Extract materials
  const matIdMap = new Map<Material, string>();
  const materials: Parsed3dTileMaterial[] = [];
  doc.getRoot().listMaterials().forEach((mat, idx) => {
    const id = mat.getName() || `mat_${idx}`;
    matIdMap.set(mat, id);
    const bc = mat.getBaseColorFactor();
    const diffTex = mat.getBaseColorTexture();
    const occTex = mat.getOcclusionTexture();
    const occInfo = mat.getOcclusionTextureInfo();
    const alphaModeRaw = mat.getAlphaMode();
    const alphaMode: 'OPAQUE' | 'MASK' | 'BLEND' =
      alphaModeRaw === 'BLEND' ? 'BLEND' : alphaModeRaw === 'MASK' ? 'MASK' : 'OPAQUE';

    materials.push({
      id,
      baseColorFactor: [bc[0] ?? 1, bc[1] ?? 1, bc[2] ?? 1, bc[3] ?? 1],
      metallicFactor: mat.getMetallicFactor(),
      roughnessFactor: mat.getRoughnessFactor(),
      alphaMode,
      alphaCutoff: mat.getAlphaCutoff(),
      doubleSided: mat.getDoubleSided(),
      ...(diffTex && texIdMap.has(diffTex) ? { diffuseTextureId: texIdMap.get(diffTex)! } : {}),
      ...(occTex && texIdMap.has(occTex)
        ? {
            occlusionTextureId: texIdMap.get(occTex)!,
            occlusionTexCoord: occInfo?.getTexCoord() ?? 0,
            occlusionStrength: mat.getOcclusionStrength(),
          }
        : {}),
    });
  });

  const defaultMatId = materials[0]?.id ?? 'mat_default';
  if (materials.length === 0) {
    materials.push({
      id: defaultMatId,
      baseColorFactor: [1, 1, 1, 1],
      metallicFactor: 0,
      roughnessFactor: 0.9,
      alphaMode: 'OPAQUE',
      alphaCutoff: 0.5,
      doubleSided: true,
    });
  }

  // Traverse scenes/nodes to bake node transforms in Y-up -> convert cleanly to Z-up ENU
  const primitives: Parsed3dTilePrimitive[] = [];
  let primCounter = 0;

  const visitNode = (node: GltfNode, parentMatYUp: Mat4): void => {
    const worldYUp = multiplyMat4(parentMatYUp, nodeLocalMatrix(node));
    const mesh = node.getMesh();
    const gpuInstYUp = readNodeGpuInstancesYUp(node);

    if (mesh) {
      for (const prim of mesh.listPrimitives()) {
        const posAcc = prim.getAttribute('POSITION');
        if (!posAcc) continue;
        const vCount = posAcc.getCount();
        const rawPos = readAccessorFloat32(posAcc, 3);
        const rawNormAcc = prim.getAttribute('NORMAL');
        const rawNorm = rawNormAcc ? readAccessorFloat32(rawNormAcc, 3) : undefined;
        const colorAcc = prim.getAttribute('COLOR_0');
        const colors = colorAcc ? readAccessorColorsU8(colorAcc) : undefined;
        const uv0Acc = prim.getAttribute('TEXCOORD_0');
        const uv0 = uv0Acc ? readAccessorFloat32(uv0Acc, 2) : undefined;
        const uv1Acc = prim.getAttribute('TEXCOORD_1');
        const uv1 = uv1Acc ? readAccessorFloat32(uv1Acc, 2) : undefined;

        const idxAcc = prim.getIndices();
        let indices: Uint16Array | Uint32Array | undefined;
        if (idxAcc) {
          const arr = idxAcc.getArray();
          if (arr) {
            indices = vCount > 65535 ? Uint32Array.from(arr) : Uint16Array.from(arr);
          }
        }

        // Feature ID / SmID extraction
        const featAcc = prim.getAttribute('_FEATURE_ID_0') ?? prim.getAttribute('_BATCHID');
        let smIds: Int32Array | undefined;
        if (featAcc) {
          const arr = featAcc.getArray();
          if (arr) {
            smIds = new Int32Array(arr.length);
            for (let i = 0; i < arr.length; i++) {
              const rawId = Math.round(arr[i]!);
              smIds[i] = featureIdMap[rawId] !== undefined ? featureIdMap[rawId]! : rawId;
            }
          }
        }

        const modeNum = prim.getMode();
        const mode: 'TRIANGLES' | 'LINES' | 'POINTS' =
          modeNum === 0 ? 'POINTS' : modeNum === 1 ? 'LINES' : 'TRIANGLES';

        const isInstanced = (gpuInstYUp && gpuInstYUp.length > 0) || (i3dmMatricesZUp && i3dmMatricesZUp.length > 0);
        const positions = new Float32Array(vCount * 3);
        const normals = rawNorm ? new Float32Array(vCount * 3) : undefined;

        if (isInstanced) {
          // Keep base geometry in local Z-up and pass per-instance matrices in Z-up tile frame!
          for (let i = 0; i < vCount; i++) {
            const pZ = yUpToZUpPoint([rawPos[i * 3]!, rawPos[i * 3 + 1]!, rawPos[i * 3 + 2]!]);
            positions[i * 3] = pZ[0];
            positions[i * 3 + 1] = pZ[1];
            positions[i * 3 + 2] = pZ[2];
            if (rawNorm && normals) {
              const nZ = yUpToZUpPoint([rawNorm[i * 3]!, rawNorm[i * 3 + 1]!, rawNorm[i * 3 + 2]!]);
              normals[i * 3] = nZ[0];
              normals[i * 3 + 1] = nZ[1];
              normals[i * 3 + 2] = nZ[2];
            }
          }

          let instanceMatrices: Mat4[];
          if (gpuInstYUp && gpuInstYUp.length > 0) {
            instanceMatrices = gpuInstYUp.map((im) => {
              const combinedYUp = multiplyMat4(worldYUp, im);
              const zMat = yUpToZUpMatrix4(combinedYUp);
              return multiplyMat4(tileToRoot, zMat);
            });
          } else {
            instanceMatrices = (i3dmMatricesZUp ?? []).map((im) => multiplyMat4(tileToRoot, im));
          }

          const mat = prim.getMaterial();
          primitives.push({
            name: `${mesh.getName() || 'InstMesh'}_${primCounter++}`,
            mode,
            positions,
            ...(normals ? { normals } : {}),
            ...(colors ? { colors } : {}),
            ...(uv0 ? { uv0 } : {}),
            ...(uv1 ? { uv1 } : {}),
            ...(indices ? { indices } : {}),
            materialId: (mat && matIdMap.get(mat)) || defaultMatId,
            ...(smIds ? { smIds } : {}),
            instanceMatrices,
          });
        } else {
          // Bake node transform in Y-up -> convert to Z-up -> add RTC_CENTER -> apply tileToRootZUp
          for (let i = 0; i < vCount; i++) {
            const pY = transformPointMat4(worldYUp, [rawPos[i * 3]!, rawPos[i * 3 + 1]!, rawPos[i * 3 + 2]!]);
            const pZ = yUpToZUpPoint(pY);
            const withRtc: Vec3 = rtcCenterZUp
              ? [pZ[0] + rtcCenterZUp[0], pZ[1] + rtcCenterZUp[1], pZ[2] + rtcCenterZUp[2]]
              : pZ;
            const finalP = transformPointMat4(tileToRoot, withRtc);
            positions[i * 3] = finalP[0];
            positions[i * 3 + 1] = finalP[1];
            positions[i * 3 + 2] = finalP[2];

            if (rawNorm && normals) {
              const nx = worldYUp[0] * rawNorm[i * 3]! + worldYUp[4] * rawNorm[i * 3 + 1]! + worldYUp[8] * rawNorm[i * 3 + 2]!;
              const ny = worldYUp[1] * rawNorm[i * 3]! + worldYUp[5] * rawNorm[i * 3 + 1]! + worldYUp[9] * rawNorm[i * 3 + 2]!;
              const nz = worldYUp[2] * rawNorm[i * 3]! + worldYUp[6] * rawNorm[i * 3 + 1]! + worldYUp[10] * rawNorm[i * 3 + 2]!;
              const nZ = yUpToZUpPoint([nx, ny, nz]);
              const len = Math.hypot(nZ[0], nZ[1], nZ[2]) || 1;
              normals[i * 3] = nZ[0] / len;
              normals[i * 3 + 1] = nZ[1] / len;
              normals[i * 3 + 2] = nZ[2] / len;
            }
          }

          const mat = prim.getMaterial();
          primitives.push({
            name: `${mesh.getName() || 'Mesh'}_${primCounter++}`,
            mode,
            positions,
            ...(normals ? { normals } : {}),
            ...(colors ? { colors } : {}),
            ...(uv0 ? { uv0 } : {}),
            ...(uv1 ? { uv1 } : {}),
            ...(indices ? { indices } : {}),
            materialId: (mat && matIdMap.get(mat)) || defaultMatId,
            ...(smIds ? { smIds } : {}),
          });
        }
      }
    }

    for (const child of node.listChildren()) {
      visitNode(child, worldYUp);
    }
  };

  for (const scene of doc.getRoot().listScenes()) {
    for (const child of scene.listChildren()) {
      visitNode(child, IDENTITY_MAT4);
    }
  }

  return {
    kind,
    primitives,
    textures,
    materials,
    attributes,
  };
}
