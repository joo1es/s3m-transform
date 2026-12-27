import type { ImageCodec, TargetTextureFormat } from '../codec/index.ts';
import { TransformError, type DiagnosticRecord } from '../errors/index.ts';
import { dirnameRelPath, joinRelPath, normalizeRelPath, type TileFS } from '../fs/index.ts';
import type { Locale } from '../i18n/index.ts';
import { inspectS3mDataset, type DatasetInspectionReport, type GeoAnchor } from '../inspect/index.ts';
import {
  eastNorthUpToFixedFrame,
  enforceMonotonicGeometricError,
  mergeObbs,
  obbFromMinMax,
  obbRadius,
  rangeToGeometricError,
  type Mat4,
  type ObbBox,
} from '../math/index.ts';
import type { AttributeTableMap } from '../s3m/attributes.ts';
import { parseS3mBlockWithExternalAtlases } from '../s3m/blockAdapter.ts';
import { runWithConcurrency } from './concurrency.ts';
import {
  parseS3MB,
  type InflateFn,
  type ParsedTile,
  type S3MBlockAtlasImage,
  type S3mBoundingBox,
} from '../s3m/s3mThreeBridge.ts';
import {
  convertS3mTileToGlb,
  type BakeMode,
  type ErrorPolicy,
  type MeshCompressionMode,
} from '../tiles3d/glbWriter.ts';
import { obbIntersectsRoi, type SpatialRoi } from '../transforms/spatial.ts';

export interface TilesetNodeJson {
  boundingVolume: { box: number[] };
  geometricError: number;
  refine?: 'REPLACE' | 'ADD';
  transform?: number[];
  content?: { uri: string };
  children?: TilesetNodeJson[];
}

export interface TilesetJson {
  asset: {
    version: '1.1';
    generator: string;
  };
  geometricError: number;
  root: TilesetNodeJson;
}

export interface ConvertS3mTo3dTilesOptions {
  readonly inputFs: TileFS;
  readonly outputFs: TileFS;
  readonly configPath: string;
  readonly imageCodec: ImageCodec;
  readonly inflate?: InflateFn;
  readonly locale?: Locale;
  readonly textureFormat?: TargetTextureFormat;
  readonly textureQuality?: number;
  readonly bakeMode?: BakeMode;
  readonly meshCompression?: MeshCompressionMode;
  readonly errorPolicy?: ErrorPolicy;
  readonly anchorOverride?: GeoAnchor;
  /** Vertical datum height offset in meters added to the anchor elevation. */
  readonly heightOffset?: number;
  /** Optional WGS84 GeoJSON / BBOX spatial region of interest filter. */
  readonly roi?: SpatialRoi;
  /** Split subtrees into external sub-tileset.json files when node count exceeds this threshold (default 5000). */
  readonly maxTilesPerTileset?: number;
  /** Optional `.s3md` / REST feature attribute table embedded via `EXT_structural_metadata`. */
  readonly attributeTable?: AttributeTableMap;
  /** Bounded child-tile conversion concurrency (default 4). */
  readonly concurrency?: number;
  /** Resume interrupted conversions using `.s3m-transform.state.json` checkpoint manifest. */
  readonly resume?: boolean;
  readonly onProgress?: (event: ConversionProgressEvent) => void;
}

export interface ConversionProgressEvent {
  readonly tilePath: string;
  readonly status: 'converted' | 'resumed' | 'missing' | 'skipped';
  readonly convertedCount: number;
  readonly triangles: number;
}

export interface ConversionSummary {
  readonly inspection: DatasetInspectionReport;
  readonly tileset: TilesetJson;
  readonly tilesConverted: number;
  readonly tilesResumed: number;
  readonly tilesMissing: readonly string[];
  readonly tilesPrunedByRoi: number;
  readonly externalSubtreesWritten: number;
  readonly totalTriangles: number;
  readonly totalVertices: number;
  readonly totalInstancedMeshes: number;
  readonly totalInstances: number;
  readonly totalSubAtlasSplits: number;
  readonly totalTexturesEncoded: number;
  readonly totalRepairedPrimitives: number;
  readonly uniqueSmIds: readonly number[];
  readonly rootTransform: Mat4;
  readonly rootBoundingBox: ObbBox;
  readonly warnings: readonly DiagnosticRecord[];
  readonly elapsedMs: number;
}

function s3mObbToBox(obb: S3mBoundingBox): ObbBox {
  return [
    obb.center.x, obb.center.y, obb.center.z,
    obb.xExtent.x, obb.xExtent.y, obb.xExtent.z,
    obb.yExtent.x, obb.yExtent.y, obb.yExtent.z,
    obb.zExtent.x, obb.zExtent.y, obb.zExtent.z,
  ];
}

function normalizeS3mTilePath(raw: string): string {
  // Legacy S3M 1.x XML configs reference `.osgb`, while actual served files are `.s3m`
  const norm = normalizeRelPath(raw);
  return /\.osgb$/i.test(norm) ? norm.replace(/\.osgb$/i, '.s3m') : norm;
}

function sanitizeGlbRelPath(s3mRelPath: string): string {
  const norm = normalizeRelPath(s3mRelPath).replace(/\.(s3mblock|s3mb|s3m)$/i, '');
  const safe = norm.replace(/[^a-zA-Z0-9._/-]/g, '_');
  return `tiles/${safe}.glb`;
}

function countSubtreeNodes(node: TilesetNodeJson): number {
  let total = 1;
  for (const c of node.children ?? []) {
    total += countSubtreeNodes(c);
  }
  return total;
}

/**
 * End-to-end host-agnostic S3M -> OGC 3D Tiles 1.1 conversion pipeline.
 * Supports S3M v1.x (.s3m), v2/v3/v3.01 (.s3mb), .s3mblock+.texblock, GPU instancing,
 * MeshOpt/Quantize, GeoJSON ROI pruning, height offset, error resilience, and subtree splitting.
 */
export async function convertS3mTo3dTiles(options: ConvertS3mTo3dTilesOptions): Promise<ConversionSummary> {
  const startedAt = Date.now();
  const locale = options.locale ?? 'en-US';
  const errorPolicy: ErrorPolicy = options.errorPolicy ?? 'repair';
  const heightOffset = options.heightOffset ?? 0;
  const maxTilesPerTileset = options.maxTilesPerTileset ?? 5000;
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const resumeEnabled = options.resume === true;

  interface CheckpointTileRecord {
    readonly outUri: string;
    readonly enuBounds: ObbBox | null;
    readonly triangleCount: number;
    readonly vertexCount: number;
    readonly instancedMeshes: number;
    readonly totalInstances: number;
    readonly smIds: readonly number[];
    readonly childPaths: readonly string[];
    readonly tileGeometricError: number;
    readonly pageLodObbs: readonly ObbBox[];
  }
  interface CheckpointState {
    version: 1;
    completed: Record<string, CheckpointTileRecord>;
  }
  const STATE_FILE = '.s3m-transform.state.json';
  const checkpoint: CheckpointState = { version: 1, completed: {} };
  if (resumeEnabled) {
    try {
      const stateText = await options.outputFs.readText(STATE_FILE);
      if (stateText) {
        const parsedState = JSON.parse(stateText) as CheckpointState;
        if (parsedState && parsedState.completed && typeof parsedState.completed === 'object') {
          Object.assign(checkpoint.completed, parsedState.completed);
        }
      }
    } catch {
      // Ignore corrupt checkpoint and rebuild cleanly
    }
  }

  const inspection = await inspectS3mDataset(options.inputFs, options.configPath, {
    locale,
    ...(options.anchorOverride ? { anchorOverride: options.anchorOverride } : {}),
  });

  const effectiveAnchor: GeoAnchor = {
    lon: inspection.anchor.lon,
    lat: inspection.anchor.lat,
    height: inspection.anchor.height + heightOffset,
  };
  const rootTransform = eastNorthUpToFixedFrame(
    effectiveAnchor.lon,
    effectiveAnchor.lat,
    effectiveAnchor.height,
  );

  const warnings: DiagnosticRecord[] = [...inspection.warnings];
  const visited = new Set<string>();
  const tilesMissing: string[] = [];
  const allSmIds = new Set<number>();
  const texblockCache = new Map<string, S3MBlockAtlasImage[] | null>();

  let tilesConverted = 0;
  let tilesResumed = 0;
  let tilesPrunedByRoi = 0;
  let totalTriangles = 0;
  let totalVertices = 0;
  let totalInstancedMeshes = 0;
  let totalInstances = 0;
  let totalSubAtlasSplits = 0;
  let totalTexturesEncoded = 0;
  let totalRepairedPrimitives = 0;

  interface BuiltTileNode {
    node: TilesetNodeJson;
    box: ObbBox;
  }

  const processTile = async (tileRelPath: string): Promise<BuiltTileNode | null> => {
    const normPath = normalizeS3mTilePath(tileRelPath);
    if (visited.has(normPath)) return null;
    visited.add(normPath);

    // Fast --resume checkpoint hit if output GLB already exists
    if (resumeEnabled) {
      const cached = checkpoint.completed[normPath];
      if (cached) {
        const exists = options.outputFs.exists
          ? await options.outputFs.exists(cached.outUri)
          : (await options.outputFs.readBytes(cached.outUri)) !== null;
        if (exists) {
          tilesResumed++;
          totalTriangles += cached.triangleCount;
          totalVertices += cached.vertexCount;
          totalInstancedMeshes += cached.instancedMeshes;
          totalInstances += cached.totalInstances;
          for (const id of cached.smIds) allSmIds.add(id);

          options.onProgress?.({
            tilePath: normPath,
            status: 'resumed',
            convertedCount: tilesConverted + tilesResumed,
            triangles: cached.triangleCount,
          });

          const childResults = await runWithConcurrency(cached.childPaths, concurrency, processTile);
          const childNodes: TilesetNodeJson[] = [];
          const childBoxes: ObbBox[] = [];
          for (const c of childResults) {
            if (c) {
              childNodes.push(c.node);
              childBoxes.push(c.box);
            }
          }
          const candidateBoxes: ObbBox[] = [];
          if (cached.enuBounds) candidateBoxes.push(cached.enuBounds);
          else if (cached.pageLodObbs.length > 0) candidateBoxes.push(...cached.pageLodObbs);
          candidateBoxes.push(...childBoxes);
          const finalBox: ObbBox =
            candidateBoxes.length > 0
              ? candidateBoxes.length === 1
                ? candidateBoxes[0]!
                : mergeObbs(candidateBoxes)
              : obbFromMinMax([-1, -1, -1], [1, 1, 1]);
          return {
            node: {
              boundingVolume: { box: Array.from(finalBox) },
              geometricError: childNodes.length > 0 ? cached.tileGeometricError : 0,
              content: { uri: cached.outUri },
              ...(childNodes.length > 0 ? { children: childNodes } : {}),
            },
            box: finalBox,
          };
        }
      }
    }

    const bytes = await options.inputFs.readBytes(normPath);
    if (!bytes) {
      tilesMissing.push(normPath);
      warnings.push(
        new TransformError('E1004', { params: { path: normPath }, tilePath: normPath }).format(locale),
      );
      options.onProgress?.({
        tilePath: normPath,
        status: 'missing',
        convertedCount: tilesConverted,
        triangles: 0,
      });
      return null;
    }

    let parsed: ParsedTile;
    try {
      const ab = new Uint8Array(bytes).buffer;
      if (/\.s3mblock$/i.test(normPath)) {
        parsed = await parseS3mBlockWithExternalAtlases(
          ab,
          normPath,
          options.inputFs,
          options.inflate,
          texblockCache,
        );
      } else {
        parsed = await parseS3MB(ab, options.inflate ? { inflate: options.inflate } : undefined);
      }
    } catch (err) {
      if (errorPolicy === 'fail') throw err;
      warnings.push(
        new TransformError('E2005', {
          params: { path: normPath, expected: 'valid', actual: String(bytes.byteLength) },
          tilePath: normPath,
          severity: 'warning',
          cause: err,
        }).format(locale),
      );
      options.onProgress?.({
        tilePath: normPath,
        status: 'skipped',
        convertedCount: tilesConverted,
        triangles: 0,
      });
      return null;
    }

    let glbRes: Awaited<ReturnType<typeof convertS3mTileToGlb>>;
    try {
      glbRes = await convertS3mTileToGlb(parsed, options.imageCodec, {
        ...(options.textureFormat ? { textureFormat: options.textureFormat } : {}),
        ...(options.textureQuality !== undefined ? { textureQuality: options.textureQuality } : {}),
        ...(options.bakeMode ? { bakeMode: options.bakeMode } : {}),
        ...(options.meshCompression ? { meshCompression: options.meshCompression } : {}),
        ...(options.attributeTable ? { attributeTable: options.attributeTable } : {}),
        errorPolicy,
      });
    } catch (err) {
      if (errorPolicy === 'fail') throw err;
      warnings.push(
        new TransformError('E2005', {
          params: { path: normPath, expected: 'mesh', actual: String(bytes.byteLength) },
          tilePath: normPath,
          severity: 'warning',
          cause: err,
        }).format(locale),
      );
      return null;
    }

    // Spatial ROI pruning (after computing accurate ENU bounds)
    if (options.roi && glbRes.enuBounds && !obbIntersectsRoi(glbRes.enuBounds, rootTransform, options.roi)) {
      tilesPrunedByRoi++;
      options.onProgress?.({
        tilePath: normPath,
        status: 'skipped',
        convertedCount: tilesConverted,
        triangles: 0,
      });
      return null;
    }

    if (glbRes.repairedPrimitives > 0) {
      totalRepairedPrimitives += glbRes.repairedPrimitives;
      warnings.push(
        new TransformError('E2012', {
          params: { count: glbRes.repairedPrimitives, path: normPath },
          tilePath: normPath,
        }).format(locale),
      );
    }

    const outUri = sanitizeGlbRelPath(normPath);
    await options.outputFs.writeBytes(outUri, glbRes.glb);

    tilesConverted++;
    totalTriangles += glbRes.triangleCount;
    totalVertices += glbRes.vertexCount;
    totalInstancedMeshes += glbRes.instancedMeshes;
    totalInstances += glbRes.totalInstances;
    totalSubAtlasSplits += glbRes.subAtlasSplits;
    totalTexturesEncoded += glbRes.texturesEncoded;
    for (const id of glbRes.smIds) allSmIds.add(id);

    options.onProgress?.({
      tilePath: normPath,
      status: 'converted',
      convertedCount: tilesConverted,
      triangles: glbRes.triangleCount,
    });

    const tileDir = dirnameRelPath(normPath);
    const childPaths: string[] = [];
    const pageLodObbs: ObbBox[] = [];
    let tileGeometricError = 0;

    for (const pageLod of parsed.groupNode?.pageLods ?? []) {
      if (pageLod.obb) {
        pageLodObbs.push(s3mObbToBox(pageLod.obb));
      } else if (pageLod.boundingSphere && pageLod.boundingSphere.radius > 0) {
        const { center, radius } = pageLod.boundingSphere;
        pageLodObbs.push(
          obbFromMinMax(
            [center.x - radius, center.y - radius, center.z - radius],
            [center.x + radius, center.y + radius, center.z + radius],
          ),
        );
      }

      const rawChild = pageLod.childTile?.trim();
      if (rawChild) {
        childPaths.push(joinRelPath(tileDir, rawChild));
        const rm = pageLod.rangeMode === 0 || pageLod.rangeMode === 2 ? pageLod.rangeMode : 1;
        const radius =
          pageLod.boundingSphere?.radius > 0
            ? pageLod.boundingSphere.radius
            : glbRes.enuBounds
              ? obbRadius(glbRes.enuBounds)
              : 100;
        const ge = rangeToGeometricError({
          rangeMode: rm,
          rangeValue: pageLod.rangeValue,
          radius,
        });
        if (ge > tileGeometricError) tileGeometricError = ge;
      }
    }

    checkpoint.completed[normPath] = {
      outUri,
      enuBounds: glbRes.enuBounds,
      triangleCount: glbRes.triangleCount,
      vertexCount: glbRes.vertexCount,
      instancedMeshes: glbRes.instancedMeshes,
      totalInstances: glbRes.totalInstances,
      smIds: glbRes.smIds,
      childPaths,
      tileGeometricError,
      pageLodObbs,
    };

    const childBuiltList = await runWithConcurrency(childPaths, concurrency, processTile);
    const childNodes: TilesetNodeJson[] = [];
    const childBoxes: ObbBox[] = [];
    for (const childBuilt of childBuiltList) {
      if (childBuilt) {
        childNodes.push(childBuilt.node);
        childBoxes.push(childBuilt.box);
      }
    }

    const candidateBoxes: ObbBox[] = [];
    if (glbRes.enuBounds) candidateBoxes.push(glbRes.enuBounds);
    else if (pageLodObbs.length > 0) candidateBoxes.push(...pageLodObbs);
    candidateBoxes.push(...childBoxes);

    const finalBox: ObbBox =
      candidateBoxes.length > 0
        ? candidateBoxes.length === 1
          ? candidateBoxes[0]!
          : mergeObbs(candidateBoxes)
        : obbFromMinMax([-1, -1, -1], [1, 1, 1]);

    const node: TilesetNodeJson = {
      boundingVolume: { box: Array.from(finalBox) },
      geometricError: childNodes.length > 0 ? tileGeometricError : 0,
      content: { uri: outUri },
      ...(childNodes.length > 0 ? { children: childNodes } : {}),
    };

    return { node, box: finalBox };
  };

  const builtRoots: BuiltTileNode[] = [];
  for (const rootRel of inspection.rootTiles) {
    const built = await processTile(rootRel);
    if (built) builtRoots.push(built);
  }

  let rootNode: TilesetNodeJson;
  let rootBoundingBox: ObbBox;

  if (builtRoots.length === 1) {
    rootBoundingBox = builtRoots[0]!.box;
    rootNode = {
      ...builtRoots[0]!.node,
      refine: inspection.lodType,
      transform: Array.from(rootTransform),
    };
  } else {
    rootBoundingBox =
      builtRoots.length > 0
        ? mergeObbs(builtRoots.map((b) => b.box))
        : obbFromMinMax([-1, -1, -1], [1, 1, 1]);
    rootNode = {
      boundingVolume: { box: Array.from(rootBoundingBox) },
      geometricError: Math.max(
        ...builtRoots.map((b) => b.node.geometricError),
        obbRadius(rootBoundingBox),
      ),
      refine: inspection.lodType,
      transform: Array.from(rootTransform),
      children: builtRoots.map((b) => b.node),
    };
  }

  interface LodTreeWrap {
    geometricError: number;
    children: LodTreeWrap[];
    ref: TilesetNodeJson;
  }
  const toLodTree = (n: TilesetNodeJson): LodTreeWrap => ({
    geometricError: n.geometricError,
    children: (n.children ?? []).map(toLodTree),
    ref: n,
  });
  const applyLodTree = (t: LodTreeWrap): void => {
    t.ref.geometricError = t.geometricError;
    for (const c of t.children) applyLodTree(c);
  };
  const lodTree = toLodTree(rootNode);
  enforceMonotonicGeometricError(lodTree);
  applyLodTree(lodTree);

  // External subtree tileset.json splitting for massive scenes (> maxTilesPerTileset)
  let externalSubtreesWritten = 0;
  if (countSubtreeNodes(rootNode) > maxTilesPerTileset && rootNode.children && rootNode.children.length > 0) {
    const newChildren: TilesetNodeJson[] = [];
    for (let i = 0; i < rootNode.children.length; i++) {
      const child = rootNode.children[i]!;
      const subName = `subtrees/subtree_${i}.json`;
      const subTileset: TilesetJson = {
        asset: { version: '1.1', generator: 's3m-transform' },
        geometricError: child.geometricError,
        root: child,
      };
      await options.outputFs.writeText(subName, `${JSON.stringify(subTileset, null, 2)}\n`);
      externalSubtreesWritten++;
      newChildren.push({
        boundingVolume: child.boundingVolume,
        geometricError: child.geometricError,
        content: { uri: subName },
      });
    }
    rootNode.children = newChildren;
  }

  const tileset: TilesetJson = {
    asset: {
      version: '1.1',
      generator: 's3m-transform',
    },
    geometricError: Math.max(rootNode.geometricError * 2, obbRadius(rootBoundingBox)),
    root: rootNode,
  };

  await options.outputFs.writeText('tileset.json', `${JSON.stringify(tileset, null, 2)}\n`);
  if (resumeEnabled) {
    await options.outputFs.writeText(STATE_FILE, `${JSON.stringify(checkpoint, null, 2)}\n`);
  }

  return {
    inspection,
    tileset,
    tilesConverted,
    tilesResumed,
    tilesMissing,
    tilesPrunedByRoi,
    externalSubtreesWritten,
    totalTriangles,
    totalVertices,
    totalInstancedMeshes,
    totalInstances,
    totalSubAtlasSplits,
    totalTexturesEncoded,
    totalRepairedPrimitives,
    uniqueSmIds: Array.from(allSmIds).sort((a, b) => a - b),
    rootTransform,
    rootBoundingBox,
    warnings,
    elapsedMs: Date.now() - startedAt,
  };
}
