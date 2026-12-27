import { TransformError, type DiagnosticRecord } from '../errors/index.ts';
import { dirnameRelPath, joinRelPath, type TileFS } from '../fs/index.ts';
import type { Locale } from '../i18n/index.ts';
import {
  classifyDatasetKind,
  parseConfigText,
  readSpatialReference,
  reprojectConfigToGeographic,
  usableGeoBounds,
  type SpatialReference,
} from '../s3m/s3mThreeBridge.ts';

export interface GeoAnchor {
  readonly lon: number;
  readonly lat: number;
  readonly height: number;
}

export interface DatasetInspectionReport {
  readonly configPath: string;
  readonly encoding: 'utf-8' | 'gb18030';
  readonly datasetKind: 'model' | 'terrain' | 'imagery';
  readonly version: number | null;
  readonly dataType: string | null;
  readonly lodType: 'REPLACE' | 'ADD';
  readonly spatialRef: SpatialReference;
  readonly anchor: GeoAnchor;
  readonly geoBounds: { left: number; bottom: number; right: number; top: number } | null;
  readonly heightRange: { min: number; max: number } | null;
  readonly rootTiles: readonly string[];
  readonly warnings: readonly DiagnosticRecord[];
  readonly rawConfig: Record<string, unknown>;
}

export interface InspectOptions {
  readonly locale?: Locale;
  readonly anchorOverride?: GeoAnchor;
}

/**
 * Pre-flight S3M dataset inspection: parses .scp / XML config, detects encoding,
 * resolves authoritative geodetic anchor, checks CRS/bounds anomalies, and lists root tiles.
 */
export async function inspectS3mDataset(
  fs: TileFS,
  configRelPath: string,
  options: InspectOptions = {},
): Promise<DatasetInspectionReport> {
  const locale = options.locale ?? 'en-US';
  const warnings: DiagnosticRecord[] = [];

  let text: string;
  let encoding: 'utf-8' | 'gb18030' = 'utf-8';
  if (fs.readTextWithEncoding) {
    const res = await fs.readTextWithEncoding(configRelPath);
    if (!res) {
      throw new TransformError('E1001', { params: { path: configRelPath } });
    }
    text = res.text;
    encoding = res.encoding;
  } else {
    const rawText = await fs.readText(configRelPath);
    if (rawText === null) {
      throw new TransformError('E1001', { params: { path: configRelPath } });
    }
    text = rawText;
  }

  if (encoding !== 'utf-8') {
    warnings.push(
      new TransformError('E2001', {
        params: { path: configRelPath, encoding },
      }).format(locale),
    );
  }

  let config = parseConfigText(text);
  const datasetKind = classifyDatasetKind(config);
  const reprojected = reprojectConfigToGeographic(config);
  if (reprojected) {
    config = reprojected;
  }

  const spatialRef = readSpatialReference(config);
  if (!spatialRef.isGeographic && !options.anchorOverride) {
    warnings.push(
      new TransformError('E3001', {
        params: { crs: spatialRef.crs ?? 'epsg:0' },
      }).format(locale),
    );
  }

  const bounds = usableGeoBounds(config.geoBounds);
  const rawPos = config.position as
    | { point3D?: { x: number; y: number; z?: number }; x?: number; y?: number; z?: number }
    | undefined;
  const p = rawPos?.point3D ?? rawPos;
  const okP = !!p && typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y);
  const posZ = typeof p?.z === 'number' && Number.isFinite(p.z) ? p.z : 0;

  let anchor: GeoAnchor;
  if (options.anchorOverride) {
    anchor = options.anchorOverride;
  } else if (okP && spatialRef.isGeographic && bounds) {
    const centerLon = (bounds.left + bounds.right) * 0.5;
    const centerLat = (bounds.bottom + bounds.top) * 0.5;
    const deltaDeg = Math.max(Math.abs(p.x! - centerLon), Math.abs(p.y! - centerLat));
    if (deltaDeg > 0.5) {
      warnings.push(
        new TransformError('E3004', {
          params: { deltaDeg: deltaDeg.toFixed(3) },
        }).format(locale),
      );
      anchor = { lon: centerLon, lat: centerLat, height: posZ };
    } else {
      anchor = { lon: p.x!, lat: p.y!, height: posZ };
    }
  } else if (okP) {
    anchor = { lon: p.x!, lat: p.y!, height: posZ };
  } else if (bounds) {
    anchor = {
      lon: (bounds.left + bounds.right) * 0.5,
      lat: (bounds.bottom + bounds.top) * 0.5,
      height: 0,
    };
  } else {
    anchor = { lon: 0, lat: 0, height: 0 };
  }

  const baseDir = dirnameRelPath(configRelPath);
  const rawTiles = (config.rootTiles ?? config.tiles ?? []) as Array<{ url?: string }>;
  const rootTiles: string[] = [];
  for (const entry of rawTiles) {
    if (entry && typeof entry.url === 'string' && entry.url.trim()) {
      rootTiles.push(joinRelPath(baseDir, entry.url.trim()));
    }
  }

  const rawLodType = String(config.lodType ?? 'Replace').trim().toUpperCase();
  const lodType: 'REPLACE' | 'ADD' = rawLodType === 'ADD' ? 'ADD' : 'REPLACE';
  const version = typeof config.version === 'number' && Number.isFinite(config.version) ? config.version : null;
  const dataType = typeof config.dataType === 'string' && config.dataType.trim() ? config.dataType.trim() : null;
  const rawHr = config.heightRange as { min?: number; max?: number } | undefined;
  const heightRange =
    rawHr && typeof rawHr.min === 'number' && typeof rawHr.max === 'number'
      ? { min: rawHr.min, max: rawHr.max }
      : null;

  return {
    configPath: configRelPath,
    encoding,
    datasetKind,
    version,
    dataType,
    lodType,
    spatialRef,
    anchor,
    geoBounds: bounds,
    heightRange,
    rootTiles,
    warnings,
    rawConfig: config,
  };
}
