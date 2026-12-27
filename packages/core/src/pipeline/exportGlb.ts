import { Document, WebIO } from '@gltf-transform/core';
import {
  EXTMeshGPUInstancing,
  EXTMeshoptCompression,
  EXTTextureWebP,
  KHRMeshQuantization,
  KHRTextureBasisu,
} from '@gltf-transform/extensions';
import { mergeDocuments } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import type { ImageCodec, TargetTextureFormat } from '../codec/index.ts';
import { dirnameRelPath, joinRelPath, normalizeRelPath, type TileFS } from '../fs/index.ts';
import { inspectS3mDataset } from '../inspect/index.ts';
import type { AttributeTableMap } from '../s3m/attributes.ts';
import { parseS3mBlockWithExternalAtlases } from '../s3m/blockAdapter.ts';
import { parseS3MB, type InflateFn, type ParsedTile } from '../s3m/s3mThreeBridge.ts';
import {
  convertS3mTileToGlb,
  readGlbDocument,
  type BakeMode,
  type MeshCompressionMode,
} from '../tiles3d/glbWriter.ts';

export interface ExportS3mToGlbOptions {
  readonly inputFs: TileFS;
  readonly configPath: string;
  readonly imageCodec: ImageCodec;
  readonly inflate?: InflateFn;
  readonly smidFilter?: number;
  readonly textureFormat?: TargetTextureFormat;
  readonly textureQuality?: number;
  readonly bakeMode?: BakeMode;
  readonly meshCompression?: MeshCompressionMode;
  readonly attributeTable?: AttributeTableMap;
  /** Recenter exported model around local origin (default true for DCC editing). */
  readonly recenter?: boolean;
}

export interface ExportGlbSummary {
  readonly glb: Uint8Array;
  readonly leafTilesProcessed: number;
  readonly totalTriangles: number;
  readonly totalPoints: number;
  readonly smIds: readonly number[];
  readonly elapsedMs: number;
}

/**
 * Export finest leaf tiles of an S3M dataset (or a single building/feature via `smidFilter`)
 * into a single standalone glTF 2.0 `.glb` ready for Blender / Three.js / Unreal / Unity.
 */
export async function exportS3mToGlb(options: ExportS3mToGlbOptions): Promise<ExportGlbSummary> {
  const startedAt = Date.now();
  const inspection = await inspectS3mDataset(options.inputFs, options.configPath);

  const visited = new Set<string>();
  const leafTiles: Array<{ path: string; tile: ParsedTile }> = [];

  const collectLeaves = async (rawPath: string): Promise<void> => {
    const norm = normalizeRelPath(rawPath).replace(/\.osgb$/i, '.s3m');
    if (visited.has(norm)) return;
    visited.add(norm);

    const bytes = await options.inputFs.readBytes(norm);
    if (!bytes) return;

    const ab = new Uint8Array(bytes).buffer;
    const parsed = /\.s3mblock$/i.test(norm)
      ? await parseS3mBlockWithExternalAtlases(ab, norm, options.inputFs, options.inflate)
      : await parseS3MB(ab, options.inflate ? { inflate: options.inflate } : undefined);

    const tileDir = dirnameRelPath(norm);
    const childPaths: string[] = [];
    for (const pl of parsed.groupNode?.pageLods ?? []) {
      const c = pl.childTile?.trim();
      if (c) {
        const resolved = joinRelPath(tileDir, c).replace(/\.osgb$/i, '.s3m');
        if (await options.inputFs.exists?.(resolved) ?? (await options.inputFs.readBytes(resolved)) !== null) {
          childPaths.push(resolved);
        }
      }
    }

    if (childPaths.length === 0) {
      leafTiles.push({ path: norm, tile: parsed });
    } else {
      for (const cp of childPaths) await collectLeaves(cp);
    }
  };

  for (const r of inspection.rootTiles) {
    await collectLeaves(r);
  }

  let mergedDoc: Document | null = null;
  let totalTriangles = 0;
  let totalPoints = 0;
  const smIdSet = new Set<number>();

  for (const { tile } of leafTiles) {
    const res = await convertS3mTileToGlb(tile, options.imageCodec, {
      ...(options.textureFormat ? { textureFormat: options.textureFormat } : {}),
      ...(options.textureQuality !== undefined ? { textureQuality: options.textureQuality } : {}),
      ...(options.bakeMode ? { bakeMode: options.bakeMode } : {}),
      ...(options.attributeTable ? { attributeTable: options.attributeTable } : {}),
      ...(options.smidFilter !== undefined ? { smidFilter: options.smidFilter } : {}),
      // Keep uncompressed during merge, apply compression once at the end
      meshCompression: 'none',
    });

    if (res.triangleCount === 0 && res.pointCount === 0) continue;
    totalTriangles += res.triangleCount;
    totalPoints += res.pointCount;
    for (const id of res.smIds) smIdSet.add(id);

    const tileDoc = await readGlbDocument(res.glb);
    if (!mergedDoc) {
      mergedDoc = tileDoc;
    } else {
      mergeDocuments(mergedDoc, tileDoc);
    }
  }

  if (!mergedDoc) {
    mergedDoc = new Document();
    mergedDoc.createScene('Scene');
  }

  // Combine multiple scenes produced by mergeDocuments into a single root scene
  const scenes = mergedDoc.getRoot().listScenes();
  const mainScene = scenes[0] ?? mergedDoc.createScene('Scene');
  for (let i = 1; i < scenes.length; i++) {
    const extra = scenes[i]!;
    for (const child of extra.listChildren()) {
      mainScene.addChild(child);
    }
    extra.dispose();
  }

  // Optional recentering for standalone DCC editing
  if (options.recenter !== false) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const node of mainScene.listChildren()) {
      const [tx, ty, tz] = node.getTranslation();
      const mesh = node.getMesh();
      if (!mesh) continue;
      for (const prim of mesh.listPrimitives()) {
        const pos = prim.getAttribute('POSITION');
        if (!pos) continue;
        const arr = pos.getArray();
        if (!arr) continue;
        for (let i = 0; i + 2 < arr.length; i += 3) {
          const x = arr[i]! + tx, y = arr[i + 1]! + ty, z = arr[i + 2]! + tz;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    if (Number.isFinite(minX) && Number.isFinite(maxX)) {
      const cx = (minX + maxX) * 0.5;
      const cy = minY; // rest on Y=0 ground plane!
      const cz = (minZ + maxZ) * 0.5;
      for (const node of mainScene.listChildren()) {
        const [tx, ty, tz] = node.getTranslation();
        node.setTranslation([tx - cx, ty - cy, tz - cz]);
      }
    }
  }

  // Consolidate all accessors into a single Buffer (required by GLB 2.0 specification)
  const buffers = mergedDoc.getRoot().listBuffers();
  if (buffers.length > 1) {
    const primaryBuf = buffers[0]!;
    for (const acc of mergedDoc.getRoot().listAccessors()) {
      acc.setBuffer(primaryBuf);
    }
    for (let i = 1; i < buffers.length; i++) {
      buffers[i]!.dispose();
    }
  }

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

  if (options.meshCompression === 'meshopt') {
    await MeshoptEncoder.ready;
    mergedDoc.createExtension(EXTMeshoptCompression).setRequired(true);
    io.registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  }

  const glb = await io.writeBinary(mergedDoc);
  return {
    glb,
    leafTilesProcessed: leafTiles.length,
    totalTriangles,
    totalPoints,
    smIds: Array.from(smIdSet).sort((a, b) => a - b),
    elapsedMs: Date.now() - startedAt,
  };
}
