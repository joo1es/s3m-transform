import type { ImageCodec } from '../codec/index.ts';
import { TransformError, type DiagnosticRecord } from '../errors/index.ts';
import { dirnameRelPath, joinRelPath, normalizeRelPath, type TileFS } from '../fs/index.ts';
import type { Locale } from '../i18n/index.ts';
import type { GeoAnchor } from '../inspect/index.ts';
import {
  ecefToGeodetic,
  fixedFrameToEastNorthUp,
  geometricErrorToPixelSize,
  mergeObbs,
  multiplyMat4,
  obbCorners,
  obbFromMinMax,
  obbRadius,
  transformPointMat4,
  type Mat4,
  type ObbBox,
} from '../math/index.ts';
import type { AttributeTableMap } from '../s3m/attributes.ts';
import {
  writeS3mbTile,
  writeS3mdAttributes,
  type DeflateFn,
  type S3mbWriteMaterial,
  type S3mbWritePageLod,
  type S3mbWriteSkeleton,
  type S3mbWriteTexture,
} from '../s3m/s3mbWriter.ts';
import { readTiles3dPayload, type Parsed3dTilePrimitive } from '../tiles3d/tiles3dReader.ts';
import { runWithConcurrency } from './concurrency.ts';
import type { TilesetJson, TilesetNodeJson } from './s3mTo3dTiles.ts';

export interface Convert3dTilesToS3mOptions {
  readonly inputFs: TileFS;
  readonly outputFs: TileFS;
  readonly tilesetPath?: string;
  readonly scpFilename?: string;
  readonly imageCodec: ImageCodec;
  readonly deflate: DeflateFn;
  readonly locale?: Locale;
  readonly anchorOverride?: GeoAnchor;
  readonly textureQuality?: number;
  readonly concurrency?: number;
}

export interface ReverseConversionSummary {
  readonly scpPath: string;
  readonly s3mdPath?: string;
  readonly anchor: GeoAnchor;
  readonly tilesConverted: number;
  readonly tilesMissing: readonly string[];
  readonly totalTriangles: number;
  readonly totalPoints: number;
  readonly totalInstancedMeshes: number;
  readonly totalInstances: number;
  readonly uniqueSmIds: readonly number[];
  readonly elapsedMs: number;
  readonly warnings: readonly DiagnosticRecord[];
}

const IDENTITY_MAT4: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

const TEXTURE_COMPRESS_NONE = 0;
const TEXTURE_COMPRESS_WEBP = 38000;
const PIXEL_FORMAT_RGBA8 = 32856;

/** Fast pure-TS WebP header dimension reader (supports VP8X, VP8L, and VP8 chunks). */
function readWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 30) return null;
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
  ) {
    return null;
  }
  const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (chunk === 'VP8X' && bytes.byteLength >= 30) {
    const w = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const h = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return { width: w, height: h };
  }
  if (chunk === 'VP8L' && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
    const b0 = bytes[21]!;
    const b1 = bytes[22]!;
    const b2 = bytes[23]!;
    const b3 = bytes[24]!;
    const w = 1 + (((b1 & 0x3f) << 8) | b0);
    const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width: w, height: h };
  }
  if (chunk === 'VP8 ' && bytes.byteLength >= 30) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const w = dv.getUint16(26, true) & 0x3fff;
    const h = dv.getUint16(28, true) & 0x3fff;
    return { width: w, height: h };
  }
  return null;
}

function computePrimitiveObb(prim: Parsed3dTilePrimitive): ObbBox {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const pos = prim.positions;
  const mats = prim.instanceMatrices;

  if (mats && mats.length > 0) {
    for (const m of mats) {
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const p = transformPointMat4(m, [pos[i]!, pos[i + 1]!, pos[i + 2]!]);
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[2] < minZ) minZ = p[2];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
        if (p[2] > maxZ) maxZ = p[2];
      }
    }
  } else {
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i]!;
      const y = pos[i + 1]!;
      const z = pos[i + 2]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }

  if (!Number.isFinite(minX)) {
    return obbFromMinMax([0, 0, 0], [0, 0, 0]);
  }
  return obbFromMinMax([minX, minY, minZ], [maxX, maxY, maxZ]);
}

function relativePosixPath(fromDir: string, toFile: string): string {
  const fromParts = normalizeRelPath(fromDir).split('/').filter(Boolean);
  const toParts = normalizeRelPath(toFile).split('/').filter(Boolean);
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common++;
  }
  const ups = new Array(fromParts.length - common).fill('..');
  const rel = [...ups, ...toParts.slice(common)].join('/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function deriveAnchorAndInvMatrix(
  root: TilesetNodeJson,
  anchorOverride?: GeoAnchor,
): { anchor: GeoAnchor; ecefToRootEnu: Mat4; hasEcefTransform: boolean } {
  if (anchorOverride) {
    return {
      anchor: anchorOverride,
      ecefToRootEnu: fixedFrameToEastNorthUp(anchorOverride.lon, anchorOverride.lat, anchorOverride.height),
      hasEcefTransform: Boolean(root.transform && root.transform.length === 16),
    };
  }
  if (root.transform && root.transform.length === 16) {
    const m = root.transform;
    const tx = m[12]!;
    const ty = m[13]!;
    const tz = m[14]!;
    if (Math.hypot(tx, ty, tz) > 1_000_000) {
      const [lon, lat, height] = ecefToGeodetic(tx, ty, tz);
      return {
        anchor: { lon, lat, height },
        ecefToRootEnu: fixedFrameToEastNorthUp(lon, lat, height),
        hasEcefTransform: true,
      };
    }
  }
  const box = root.boundingVolume?.box;
  if (box && box.length >= 3 && Math.hypot(box[0]!, box[1]!, box[2]!) > 1_000_000) {
    const [lon, lat, height] = ecefToGeodetic(box[0]!, box[1]!, box[2]!);
    return {
      anchor: { lon, lat, height },
      ecefToRootEnu: fixedFrameToEastNorthUp(lon, lat, height),
      hasEcefTransform: true,
    };
  }
  return {
    anchor: { lon: 0, lat: 0, height: 0 },
    ecefToRootEnu: IDENTITY_MAT4,
    hasEcefTransform: false,
  };
}

interface FlatTileJob {
  readonly id: number;
  readonly contentRelPath: string;
  readonly outS3mbRelPath: string;
  readonly tileToRootEnu: Mat4;
  readonly geometricError: number;
  readonly childIds: number[];
}

function mapContentUriToS3mbPath(contentRelPath: string, fallbackId: number): string {
  const clean = normalizeRelPath(contentRelPath)
    .replace(/^tiles\//i, '')
    .replace(/\.(glb|b3dm|i3dm|pnts)$/i, '.s3mb');
  if (clean && clean.toLowerCase().endsWith('.s3mb')) return clean;
  return `Tile_${fallbackId}/Tile_${fallbackId}.s3mb`;
}

/**
 * Convert an OGC 3D Tiles 1.0 / 1.1 dataset (`tileset.json` + `.glb` / `.b3dm` / `.i3dm` / `.pnts`)
 * into a lossless SuperMap **S3M v3.01** cache (`.scp` + `.s3mb` + optional `.s3md`).
 */
export async function convert3dTilesToS3m(
  options: Convert3dTilesToS3mOptions,
): Promise<ReverseConversionSummary> {
  const startedAt = Date.now();
  const locale: Locale = options.locale ?? 'zh-CN';
  const tilesetPath = normalizeRelPath(options.tilesetPath ?? 'tileset.json');
  const scpFilename = options.scpFilename ?? 'config.scp';
  const quality = options.textureQuality ?? 90;
  const concurrency = Math.max(1, Math.min(16, Math.round(options.concurrency ?? 4)));
  const warnings: DiagnosticRecord[] = [];

  const rootText = await options.inputFs.readText(tilesetPath);
  if (!rootText) {
    throw new TransformError('E1001', { params: { path: tilesetPath } });
  }
  const rootTileset = JSON.parse(rootText) as TilesetJson;
  const { anchor, ecefToRootEnu, hasEcefTransform } = deriveAnchorAndInvMatrix(
    rootTileset.root,
    options.anchorOverride,
  );

  // Flatten tree (expanding external sub-tileset .json files on the fly)
  const jobs: FlatTileJob[] = [];
  const rootJobIds: number[] = [];

  const collectNode = async (
    node: TilesetNodeJson,
    baseDir: string,
    parentWorldMat: Mat4,
  ): Promise<number[]> => {
    const localMat =
      node.transform && node.transform.length === 16
        ? (node.transform as unknown as Mat4)
        : IDENTITY_MAT4;
    const worldMat = multiplyMat4(parentWorldMat, localMat);
    const tileToRootEnu = hasEcefTransform ? multiplyMat4(ecefToRootEnu, worldMat) : worldMat;

    const uri = node.content?.uri;
    // External sub-tileset JSON
    if (uri && /\.json$/i.test(uri)) {
      const subRel = joinRelPath(baseDir, uri);
      const subText = await options.inputFs.readText(subRel);
      if (!subText) {
        warnings.push(new TransformError('E1004', { params: { path: subRel } }).format(locale));
        return [];
      }
      const subTs = JSON.parse(subText) as TilesetJson;
      return collectNode(subTs.root, dirnameRelPath(subRel), worldMat);
    }

    const childJobIds: number[] = [];
    for (const ch of node.children ?? []) {
      const ids = await collectNode(ch, baseDir, worldMat);
      childJobIds.push(...ids);
    }

    if (uri) {
      const id = jobs.length;
      const contentRelPath = joinRelPath(baseDir, uri);
      const outS3mbRelPath = mapContentUriToS3mbPath(contentRelPath, id);
      jobs.push({
        id,
        contentRelPath,
        outS3mbRelPath,
        tileToRootEnu,
        geometricError: node.geometricError ?? 0,
        childIds: childJobIds,
      });
      return [id];
    }

    return childJobIds;
  };

  rootJobIds.push(...(await collectNode(rootTileset.root, dirnameRelPath(tilesetPath), IDENTITY_MAT4)));

  // Convert tiles bottom-up or compute OBBs first in parallel, then serialize S3MBs with exact child OBBs!
  interface PreparedTile {
    readonly job: FlatTileJob;
    readonly skeletons: S3mbWriteSkeleton[];
    readonly textures: S3mbWriteTexture[];
    readonly materials: S3mbWriteMaterial[];
    readonly obb: ObbBox;
    readonly triangles: number;
    readonly points: number;
    readonly instancedMeshes: number;
    readonly instances: number;
    readonly smIds: number[];
  }

  const preparedById = new Map<number, PreparedTile>();
  const tilesMissing: string[] = [];
  const mergedAttributes: AttributeTableMap = new Map();

  await runWithConcurrency(jobs, concurrency, async (job) => {
    const rawBytes = await options.inputFs.readBytes(job.contentRelPath);
    if (!rawBytes) {
      tilesMissing.push(job.contentRelPath);
      warnings.push(new TransformError('E1004', { params: { path: job.contentRelPath } }).format(locale));
      return;
    }

    const parsed = await readTiles3dPayload(rawBytes, { tileToRootZUp: job.tileToRootEnu });
    for (const [id, rec] of parsed.attributes) {
      mergedAttributes.set(id, rec);
    }

    // Track which texture IDs are used by MASK cutout materials so they get PF_RGBA8 (s3mHasAlpha=true)
    const maskTexIds = new Set<string>();
    for (const m of parsed.materials) {
      if (m.alphaMode === 'MASK' && m.diffuseTextureId) {
        maskTexIds.add(m.diffuseTextureId);
      }
    }

    // Encode textures for S3MB v3.01
    const s3mTextures: S3mbWriteTexture[] = [];
    for (const tex of parsed.textures) {
      const needsRawAlpha = maskTexIds.has(tex.id);
      if (!needsRawAlpha && tex.mimeType === 'image/webp') {
        const dims = readWebpDimensions(tex.bytes);
        if (dims) {
          s3mTextures.push({
            code: tex.id,
            width: dims.width,
            height: dims.height,
            compressType: TEXTURE_COMPRESS_WEBP,
            pixelFormat: PIXEL_FORMAT_RGBA8,
            data: tex.bytes,
          });
          continue;
        }
      }
      // Decode & encode via host ImageCodec
      const rawImg = await options.imageCodec.decodeEncoded(tex.bytes, tex.mimeType);
      if (needsRawAlpha) {
        s3mTextures.push({
          code: tex.id,
          width: rawImg.width,
          height: rawImg.height,
          compressType: TEXTURE_COMPRESS_NONE,
          pixelFormat: PIXEL_FORMAT_RGBA8,
          data: rawImg.rgba,
        });
      } else {
        const webp = await options.imageCodec.encode(rawImg, 'webp', quality);
        s3mTextures.push({
          code: tex.id,
          width: rawImg.width,
          height: rawImg.height,
          compressType: TEXTURE_COMPRESS_WEBP,
          pixelFormat: PIXEL_FORMAT_RGBA8,
          data: webp.bytes,
        });
      }
    }

    const s3mMaterials: S3mbWriteMaterial[] = parsed.materials.map((m) => ({
      id: m.id,
      baseColorFactor: m.baseColorFactor,
      metallicFactor: m.metallicFactor,
      roughnessFactor: m.roughnessFactor,
      alphaMode: m.alphaMode,
      alphaCutoff: m.alphaCutoff,
      doubleSided: m.doubleSided,
      ...(m.diffuseTextureId ? { diffuseTextureId: m.diffuseTextureId } : {}),
      ...(m.occlusionTextureId
        ? {
            occlusionTextureId: m.occlusionTextureId,
            occlusionTexCoord: m.occlusionTexCoord ?? 1,
            occlusionStrength: m.occlusionStrength ?? 1.0,
          }
        : {}),
    }));

    const skeletons: S3mbWriteSkeleton[] = [];
    const obbs: ObbBox[] = [];
    let triangles = 0;
    let points = 0;
    let instancedMeshes = 0;
    let instances = 0;
    const smIdSet = new Set<number>();

    for (const prim of parsed.primitives) {
      const obb = computePrimitiveObb(prim);
      obbs.push(obb);
      const vCount = prim.positions.length / 3;
      const mult = prim.instanceMatrices ? prim.instanceMatrices.length : 1;
      if (prim.instanceMatrices && prim.instanceMatrices.length > 0) {
        instancedMeshes++;
        instances += prim.instanceMatrices.length;
      }
      if (prim.mode === 'POINTS') {
        points += vCount * mult;
      } else if (prim.mode === 'TRIANGLES') {
        const triBase = prim.indices ? prim.indices.length / 3 : vCount / 3;
        triangles += Math.round(triBase) * mult;
      }
      if (prim.smIds) {
        for (let i = 0; i < prim.smIds.length; i++) {
          const id = prim.smIds[i]!;
          if (id >= 0) smIdSet.add(id);
        }
      }

      // Ensure non-indexed TRIANGLES get sequential indices (S3M IndexPackage expects indexCount)
      let indices = prim.indices;
      if (!indices && prim.mode === 'TRIANGLES' && vCount > 0) {
        indices = vCount > 65535 ? new Uint32Array(vCount) : new Uint16Array(vCount);
        for (let i = 0; i < vCount; i++) indices[i] = i;
      }

      skeletons.push({
        name: prim.name,
        positions: prim.positions,
        ...(prim.normals ? { normals: prim.normals } : {}),
        ...(prim.colors ? { colors: prim.colors } : {}),
        ...(prim.uv0 ? { uv0: prim.uv0 } : {}),
        ...(prim.uv1 ? { uv1: prim.uv1 } : {}),
        ...(indices ? { indices } : {}),
        materialName: prim.materialId,
        primitiveType: prim.mode === 'POINTS' ? 1 : prim.mode === 'LINES' ? 2 : 4,
        obb,
        ...(prim.smIds ? { smIds: prim.smIds } : {}),
        ...(prim.instanceMatrices ? { instanceMatrices: prim.instanceMatrices } : {}),
      });
    }

    const tileObb = obbs.length > 0 ? mergeObbs(obbs) : obbFromMinMax([0, 0, 0], [0, 0, 0]);
    preparedById.set(job.id, {
      job,
      skeletons,
      textures: s3mTextures,
      materials: s3mMaterials,
      obb: tileObb,
      triangles,
      points,
      instancedMeshes,
      instances,
      smIds: [...smIdSet],
    });
  });

  // Compute enclosing OBB bottom-up so every parent PageLOD encloses its children
  const mergedObbById = new Map<number, ObbBox>();
  const getEnclosingObb = (id: number): ObbBox => {
    const cached = mergedObbById.get(id);
    if (cached) return cached;
    const prep = preparedById.get(id);
    if (!prep) return obbFromMinMax([0, 0, 0], [0, 0, 0]);
    const list: ObbBox[] = [prep.obb];
    for (const cid of prep.job.childIds) {
      if (preparedById.has(cid)) list.push(getEnclosingObb(cid));
    }
    const merged = mergeObbs(list);
    mergedObbById.set(id, merged);
    return merged;
  };

  for (const id of preparedById.keys()) getEnclosingObb(id);

  // Write all .s3mb v3.01 files in parallel
  let tilesConverted = 0;
  let totalTriangles = 0;
  let totalPoints = 0;
  let totalInstancedMeshes = 0;
  let totalInstances = 0;
  const allSmIds = new Set<number>();

  await runWithConcurrency([...preparedById.values()], concurrency, async (prep) => {
    const skelNames = prep.skeletons.map((s) => s.name);
    const parentDir = dirnameRelPath(prep.job.outS3mbRelPath);
    const validChildren = prep.job.childIds.filter((cid) => preparedById.has(cid));
    const tileObb = mergedObbById.get(prep.job.id) ?? prep.obb;
    const tileRadius = obbRadius(tileObb);
    const pageLods: S3mbWritePageLod[] = [];

    if (validChildren.length === 0) {
      pageLods.push({
        rangeValue: 0,
        rangeMode: 1,
        childTile: '',
        boundingSphere: { center: [tileObb[0], tileObb[1], tileObb[2]], radius: tileRadius },
        obb: tileObb,
        geodes: skelNames.length > 0 ? [{ skeletonNames: skelNames }] : [],
      });
    } else {
      for (let i = 0; i < validChildren.length; i++) {
        const cid = validChildren[i]!;
        const childPrep = preparedById.get(cid)!;
        const childObb = mergedObbById.get(cid) ?? childPrep.obb;
        const childRadius = obbRadius(childObb);
        const rangeValue = geometricErrorToPixelSize(prep.job.geometricError, childRadius);
        pageLods.push({
          rangeValue: Number.isFinite(rangeValue) && rangeValue > 0 ? rangeValue : 16,
          rangeMode: 1,
          childTile: relativePosixPath(parentDir, childPrep.job.outS3mbRelPath),
          boundingSphere: { center: [childObb[0], childObb[1], childObb[2]], radius: childRadius },
          obb: childObb,
          // Attach parent geometry to the first PageLOD branch to avoid duplicate draws
          geodes: i === 0 && skelNames.length > 0 ? [{ skeletonNames: skelNames }] : [],
        });
      }
    }

    const s3mbBytes = writeS3mbTile(
      {
        pageLods,
        skeletons: prep.skeletons,
        textures: prep.textures,
        materials: prep.materials,
      },
      options.deflate,
    );
    await options.outputFs.writeBytes(prep.job.outS3mbRelPath, s3mbBytes);

    tilesConverted++;
    totalTriangles += prep.triangles;
    totalPoints += prep.points;
    totalInstancedMeshes += prep.instancedMeshes;
    totalInstances += prep.instances;
    for (const id of prep.smIds) allSmIds.add(id);
  });

  // Compute WGS84 geoBounds and heightRange from root enclosing OBBs
  const rootObbs = rootJobIds.filter((id) => preparedById.has(id)).map((id) => getEnclosingObb(id));
  const sceneObb = rootObbs.length > 0 ? mergeObbs(rootObbs) : obbFromMinMax([0, 0, 0], [0, 0, 0]);
  const corners = obbCorners(sceneObb);
  const latRad = (anchor.lat * Math.PI) / 180;
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.max(0.01, Math.cos(latRad));

  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  let minH = Infinity, maxH = -Infinity;
  for (const c of corners) {
    const lon = anchor.lon + c[0] / mPerDegLon;
    const lat = anchor.lat + c[1] / mPerDegLat;
    const h = anchor.height + c[2];
    if (lon < left) left = lon;
    if (lon > right) right = lon;
    if (lat < bottom) bottom = lat;
    if (lat > top) top = lat;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }

  const rootTiles = rootJobIds
    .filter((id) => preparedById.has(id))
    .map((id) => {
      const prep = preparedById.get(id)!;
      const obb = getEnclosingObb(id);
      const r = obbRadius(obb);
      return {
        url: `./${prep.job.outS3mbRelPath}`,
        boundingbox: {
          center: { x: obb[0], y: obb[1], z: obb[2] },
          xExtent: { x: obb[3], y: obb[4], z: obb[5] },
          yExtent: { x: obb[6], y: obb[7], z: obb[8] },
          zExtent: { x: obb[9], y: obb[10], z: obb[11] },
        },
        boundingSphere: {
          center: { x: obb[0], y: obb[1], z: obb[2] },
          radius: r,
        },
      };
    });

  const scpDoc = {
    asset: 'SuperMap',
    version: 3.01,
    fileType: 'OSGBFile',
    dataType: totalPoints > 0 && totalTriangles === 0 ? 'PointCloud' : 'BIM',
    crs: hasEcefTransform ? 'epsg:4326' : 'epsg:0',
    position: {
      point3D: { x: anchor.lon, y: anchor.lat, z: anchor.height },
      unit: hasEcefTransform ? 'Degree' : 'Meter',
    },
    geoBounds: { left, top, right, bottom },
    heightRange: { min: minH, max: maxH },
    lodType: rootTileset.root.refine === 'ADD' ? 'ADD' : 'REPLACE',
    tiles: rootTiles,
    rootTiles,
  };

  await options.outputFs.writeText(scpFilename, JSON.stringify(scpDoc, null, 2));

  let s3mdPath: string | undefined;
  if (mergedAttributes.size > 0) {
    s3mdPath = scpFilename.replace(/\.scp$/i, '.s3md');
    await options.outputFs.writeBytes(s3mdPath, writeS3mdAttributes(mergedAttributes, options.deflate));
  }

  return {
    scpPath: scpFilename,
    ...(s3mdPath ? { s3mdPath } : {}),
    anchor,
    tilesConverted,
    tilesMissing,
    totalTriangles,
    totalPoints,
    totalInstancedMeshes,
    totalInstances,
    uniqueSmIds: [...allSmIds].sort((a, b) => a - b),
    elapsedMs: Date.now() - startedAt,
    warnings,
  };
}
