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
import { parseS3MB, type InflateFn, type S3mBoundingBox } from '../s3m/s3mThreeBridge.ts';
import { convertS3mTileToGlb, type BakeMode } from '../tiles3d/glbWriter.ts';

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
  readonly anchorOverride?: GeoAnchor;
  readonly onProgress?: (event: ConversionProgressEvent) => void;
}

export interface ConversionProgressEvent {
  readonly tilePath: string;
  readonly status: 'converted' | 'missing' | 'skipped';
  readonly convertedCount: number;
  readonly triangles: number;
}

export interface ConversionSummary {
  readonly inspection: DatasetInspectionReport;
  readonly tileset: TilesetJson;
  readonly tilesConverted: number;
  readonly tilesMissing: readonly string[];
  readonly totalTriangles: number;
  readonly totalVertices: number;
  readonly totalSubAtlasSplits: number;
  readonly totalTexturesEncoded: number;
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

function sanitizeGlbRelPath(s3mRelPath: string): string {
  const norm = normalizeRelPath(s3mRelPath).replace(/\.s3mb?$/i, '');
  const safe = norm.replace(/[^a-zA-Z0-9._/-]/g, '_');
  return `tiles/${safe}.glb`;
}

/**
 * End-to-end host-agnostic S3M -> OGC 3D Tiles 1.1 conversion pipeline.
 */
export async function convertS3mTo3dTiles(options: ConvertS3mTo3dTilesOptions): Promise<ConversionSummary> {
  const startedAt = Date.now();
  const locale = options.locale ?? 'en-US';
  const inspection = await inspectS3mDataset(options.inputFs, options.configPath, {
    locale,
    ...(options.anchorOverride ? { anchorOverride: options.anchorOverride } : {}),
  });

  const warnings: DiagnosticRecord[] = [...inspection.warnings];
  const visited = new Set<string>();
  const tilesMissing: string[] = [];
  const allSmIds = new Set<number>();

  let tilesConverted = 0;
  let totalTriangles = 0;
  let totalVertices = 0;
  let totalSubAtlasSplits = 0;
  let totalTexturesEncoded = 0;

  interface BuiltTileNode {
    node: TilesetNodeJson;
    box: ObbBox;
  }

  const processTile = async (tileRelPath: string): Promise<BuiltTileNode | null> => {
    const normPath = normalizeRelPath(tileRelPath);
    if (visited.has(normPath)) return null;
    visited.add(normPath);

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

    const ab = new Uint8Array(bytes).buffer;
    const parsed = await parseS3MB(ab, options.inflate ? { inflate: options.inflate } : undefined);
    const glbRes = await convertS3mTileToGlb(parsed, options.imageCodec, {
      ...(options.textureFormat ? { textureFormat: options.textureFormat } : {}),
      ...(options.textureQuality !== undefined ? { textureQuality: options.textureQuality } : {}),
      ...(options.bakeMode ? { bakeMode: options.bakeMode } : {}),
    });

    const outUri = sanitizeGlbRelPath(normPath);
    await options.outputFs.writeBytes(outUri, glbRes.glb);

    tilesConverted++;
    totalTriangles += glbRes.triangleCount;
    totalVertices += glbRes.vertexCount;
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
    const childNodes: TilesetNodeJson[] = [];
    const childBoxes: ObbBox[] = [];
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
        const childPath = joinRelPath(tileDir, rawChild);
        const childBuilt = await processTile(childPath);
        if (childBuilt) {
          childNodes.push(childBuilt.node);
          childBoxes.push(childBuilt.box);
        }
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

  const rootTransform = eastNorthUpToFixedFrame(
    inspection.anchor.lon,
    inspection.anchor.lat,
    inspection.anchor.height,
  );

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

  // Enforce bottom-up OGC 3D Tiles 1.1 monotonic geometricError invariant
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

  const tileset: TilesetJson = {
    asset: {
      version: '1.1',
      generator: 's3m-transform',
    },
    geometricError: Math.max(rootNode.geometricError * 2, obbRadius(rootBoundingBox)),
    root: rootNode,
  };

  await options.outputFs.writeText('tileset.json', `${JSON.stringify(tileset, null, 2)}\n`);

  return {
    inspection,
    tileset,
    tilesConverted,
    tilesMissing,
    totalTriangles,
    totalVertices,
    totalSubAtlasSplits,
    totalTexturesEncoded,
    uniqueSmIds: Array.from(allSmIds).sort((a, b) => a - b),
    rootTransform,
    rootBoundingBox,
    warnings,
    elapsedMs: Date.now() - startedAt,
  };
}
