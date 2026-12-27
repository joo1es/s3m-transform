import {
  Archive3tzTileFS,
  HttpReadTileFS,
  convertS3mTo3dTiles,
  exportS3mToGlb,
  inspectS3mDataset,
  renderAuditReportHtml,
  verify3dTilesOutput,
  writeAuditReports,
  type AuditVerificationReport,
  type DatasetInspectionReport,
  type DiagnosticRecord,
  type Locale,
  type TileFS,
} from '@s3m-transform/core';
import { BrowserImageCodec } from './browserCodec.ts';
import {
  DirectoryHandleTileFS,
  FileListTileFS,
  ZipWriteTileFS,
  unzlibSync,
} from './browserFs.ts';
import type { WorkbenchPipelineConfig } from './config.ts';

export interface StudioSampleInfo {
  readonly id: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly scpPath: string;
  readonly description: string;
}

export interface StudioInfo {
  readonly mode: 'studio' | 'browser';
  readonly version: string;
  readonly cores: number;
  readonly sharpAvailable: boolean;
  readonly toktxAvailable: boolean;
  readonly samples: readonly StudioSampleInfo[];
}

export type SourceInputSpec =
  | { readonly kind: 'sample'; readonly sampleId: string; readonly label: string }
  | { readonly kind: 'localPath'; readonly scpPath: string; readonly label: string }
  | { readonly kind: 'url'; readonly configUrl: string; readonly token?: string; readonly label: string }
  | {
      readonly kind: 'browserFs';
      readonly fs: FileListTileFS | DirectoryHandleTileFS;
      readonly configRel: string;
      readonly label: string;
      readonly fileCount: number;
    };

export interface TileSourceProvider {
  readonly label: string;
  readonly anchor: { readonly lon: number; readonly lat: number; readonly height: number };
  readonly singleGlbMode?: boolean;
  readTilesetJson(): Promise<Record<string, unknown> | null>;
  readS3mBytes(relPath: string): Promise<ArrayBuffer>;
  readGlbBytes(relUri: string): Promise<ArrayBuffer>;
}

export interface WorkbenchConvertMetrics {
  readonly tilesConverted: number;
  readonly tilesResumed: number;
  readonly tilesMissing: number;
  readonly totalTriangles: number;
  readonly totalVertices: number;
  readonly totalInstancedMeshes: number;
  readonly totalInstances: number;
  readonly totalSubAtlasSplits: number;
  readonly totalTexturesEncoded: number;
  readonly uniqueSmIds: number;
  readonly elapsedMs: number;
}

export interface WorkbenchConvertResult {
  readonly metrics: WorkbenchConvertMetrics;
  readonly warnings: readonly DiagnosticRecord[];
  readonly verifyReport: AuditVerificationReport | null;
  readonly htmlReportContent?: string;
  readonly htmlReportUrl?: string;
  readonly jsonReportContent?: string;
  readonly jsonReportUrl?: string;
  readonly artifactDownload?: {
    readonly filename: string;
    readonly url?: string;
    readonly bytes?: Uint8Array;
    readonly mimeType: string;
  };
  readonly viewportSource: TileSourceProvider;
}

export async function probeStudioEngine(): Promise<StudioInfo> {
  try {
    const res = await fetch('/api/studio/info', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as Omit<StudioInfo, 'mode'>;
      return { ...data, mode: 'studio' };
    }
  } catch {
    // Static air-gapped browser deployment (no Studio server)
  }
  return {
    mode: 'browser',
    version: '0.1.0',
    cores: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4,
    sharpAvailable: false,
    toktxAvailable: false,
    samples: [],
  };
}

function inflateBrowser(data: Uint8Array): Uint8Array {
  return unzlibSync(data);
}

function openUrlInput(configUrl: string, token?: string): { inputFs: TileFS; configRel: string } {
  const u = new URL(configUrl);
  const parts = u.pathname.split('/');
  const configRel = parts.pop() || 'config';
  u.pathname = parts.join('/');
  return {
    inputFs: new HttpReadTileFS({ baseUrl: u.toString(), ...(token ? { token } : {}) }),
    configRel,
  };
}

export async function runInspect(
  engineMode: 'studio' | 'browser',
  source: SourceInputSpec,
  locale: Locale,
): Promise<DatasetInspectionReport> {
  if (engineMode === 'studio' && source.kind !== 'browserFs') {
    const res = await fetch('/api/inspect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source, locale }),
    });
    if (!res.ok) {
      throw new Error(await res.text());
    }
    return (await res.json()) as DatasetInspectionReport;
  }

  if (source.kind === 'browserFs') {
    return inspectS3mDataset(source.fs, source.configRel, { locale });
  }
  if (source.kind === 'url') {
    const { inputFs, configRel } = openUrlInput(source.configUrl, source.token);
    return inspectS3mDataset(inputFs, configRel, { locale });
  }
  throw new Error('Selected source requires Native Studio Engine.');
}

interface StudioConvertApiResponse {
  readonly jobId: string;
  readonly metrics: WorkbenchConvertMetrics;
  readonly warnings: readonly DiagnosticRecord[];
  readonly verifyReport: AuditVerificationReport | null;
  readonly anchor: { readonly lon: number; readonly lat: number; readonly height: number };
  readonly s3mBaseUrl: string;
  readonly tilesBaseUrl: string;
  readonly singleGlbUrl?: string;
  readonly htmlReportUrl?: string;
  readonly jsonReportUrl?: string;
  readonly artifactDownloadUrl?: string;
  readonly artifactFilename?: string;
  readonly artifactMimeType?: string;
}

export async function runConvert(
  engineMode: 'studio' | 'browser',
  source: SourceInputSpec,
  config: WorkbenchPipelineConfig,
  locale: Locale,
  outputDirHandle?: DirectoryHandleTileFS | null,
): Promise<WorkbenchConvertResult> {
  if (engineMode === 'studio' && source.kind !== 'browserFs') {
    const res = await fetch('/api/convert', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source, config, locale }),
    });
    if (!res.ok) {
      throw new Error(await res.text());
    }
    const payload = (await res.json()) as StudioConvertApiResponse;

    const viewportSource: TileSourceProvider = {
      label: source.label,
      anchor: payload.anchor,
      ...(payload.singleGlbUrl ? { singleGlbMode: true } : {}),
      async readTilesetJson() {
        if (payload.singleGlbUrl) return null;
        const r = await fetch(`${payload.tilesBaseUrl}tileset.json`, { cache: 'no-store' });
        if (!r.ok) return null;
        return (await r.json()) as Record<string, unknown>;
      },
      async readS3mBytes(relPath: string) {
        const r = await fetch(`${payload.s3mBaseUrl}${relPath.replace(/^\/+/, '')}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status} fetching S3M ${relPath}`);
        return r.arrayBuffer();
      },
      async readGlbBytes(relUri: string) {
        const url = payload.singleGlbUrl ?? `${payload.tilesBaseUrl}${relUri.replace(/^\/+/, '')}`;
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status} fetching GLB ${relUri}`);
        return r.arrayBuffer();
      },
    };

    return {
      metrics: payload.metrics,
      warnings: payload.warnings,
      verifyReport: payload.verifyReport,
      ...(payload.htmlReportUrl ? { htmlReportUrl: payload.htmlReportUrl } : {}),
      ...(payload.jsonReportUrl ? { jsonReportUrl: payload.jsonReportUrl } : {}),
      ...(payload.artifactDownloadUrl && payload.artifactFilename
        ? {
            artifactDownload: {
              filename: payload.artifactFilename,
              url: payload.artifactDownloadUrl,
              mimeType: payload.artifactMimeType ?? 'application/octet-stream',
            },
          }
        : {}),
      viewportSource,
    };
  }

  // Pure Browser Local (Air-Gapped) execution using @s3m-transform/core + BrowserImageCodec + fflate
  let inputFs: TileFS;
  let configRel: string;
  if (source.kind === 'browserFs') {
    inputFs = source.fs;
    configRel = source.configRel;
  } else if (source.kind === 'url') {
    const opened = openUrlInput(source.configUrl, source.token);
    inputFs = opened.inputFs;
    configRel = opened.configRel;
  } else {
    throw new Error('Selected source requires Native Studio Engine.');
  }

  const codec = new BrowserImageCodec();
  const inspected = await inspectS3mDataset(inputFs, configRel, { locale });
  const anchor = inspected.anchor;

  if (config.to === 'glb') {
    const t0 = performance.now();
    const glbSummary = await exportS3mToGlb({
      inputFs,
      configPath: configRel,
      imageCodec: codec,
      inflate: inflateBrowser,
      textureFormat: config.textureFormat,
      textureQuality: config.textureQuality,
      bakeMode: config.bakeMode,
      meshCompression: config.meshCompression,
      ...(config.smidFilter !== undefined ? { smidFilter: config.smidFilter } : {}),
    });
    const elapsedMs = performance.now() - t0;
    const glbBytes = glbSummary.glb;
    const filename =
      config.smidFilter !== undefined
        ? `${source.label}_smid_${config.smidFilter}.glb`
        : `${source.label}.glb`;

    return {
      metrics: {
        tilesConverted: glbSummary.leafTilesProcessed,
        tilesResumed: 0,
        tilesMissing: 0,
        totalTriangles: glbSummary.totalTriangles,
        totalVertices: glbSummary.totalPoints,
        totalInstancedMeshes: 0,
        totalInstances: 0,
        totalSubAtlasSplits: 0,
        totalTexturesEncoded: 0,
        uniqueSmIds: glbSummary.smIds.length,
        elapsedMs,
      },
      warnings: [],
      verifyReport: null,
      artifactDownload: {
        filename,
        bytes: glbBytes,
        mimeType: 'model/gltf-binary',
      },
      viewportSource: {
        label: source.label,
        anchor,
        singleGlbMode: true,
        async readTilesetJson() {
          return null;
        },
        async readS3mBytes(relPath: string) {
          const b = await inputFs.readBytes(relPath);
          if (!b) throw new Error(`Missing S3M tile: ${relPath}`);
          return b.slice().buffer;
        },
        async readGlbBytes() {
          return glbBytes.slice().buffer;
        },
      },
    };
  }

  const archiveFs = config.to === '3tz' ? new Archive3tzTileFS() : null;
  const zipFs = !archiveFs && !outputDirHandle ? new ZipWriteTileFS() : null;
  const outputFs: TileFS = archiveFs ?? outputDirHandle ?? zipFs!;

  const summary = await convertS3mTo3dTiles({
    inputFs,
    outputFs,
    configPath: configRel,
    imageCodec: codec,
    inflate: inflateBrowser,
    locale,
    textureFormat: config.textureFormat,
    textureQuality: config.textureQuality,
    bakeMode: config.bakeMode,
    meshCompression: config.meshCompression,
    errorPolicy: config.errorPolicy,
    heightOffset: config.heightOffset,
    concurrency: config.concurrency,
    resume: config.resume,
  });

  let verifyReport: AuditVerificationReport | null = null;
  let htmlReportContent: string | undefined;
  let jsonReportContent: string | undefined;

  if (config.verify) {
    verifyReport = await verify3dTilesOutput({ outputFs, summary, locale });
    await writeAuditReports(outputFs, verifyReport, locale);
    htmlReportContent = renderAuditReportHtml(verifyReport, locale);
    jsonReportContent = JSON.stringify(verifyReport, null, 2);
  }

  const artifactDownload = archiveFs
    ? {
        filename: `${source.label}.3tz`,
        bytes: archiveFs.finalize(),
        mimeType: 'application/octet-stream',
      }
    : zipFs
      ? {
          filename: `${source.label}-3dtiles.zip`,
          bytes: zipFs.finalize(),
          mimeType: 'application/zip',
        }
      : undefined;

  const viewportSource: TileSourceProvider = {
    label: source.label,
    anchor,
    async readTilesetJson() {
      const txt = await outputFs.readText('tileset.json');
      return txt ? (JSON.parse(txt) as Record<string, unknown>) : null;
    },
    async readS3mBytes(relPath: string) {
      const b = await inputFs.readBytes(relPath);
      if (!b) throw new Error(`Missing S3M tile: ${relPath}`);
      return b.slice().buffer;
    },
    async readGlbBytes(relUri: string) {
      const b = await outputFs.readBytes(relUri);
      if (!b) throw new Error(`Missing GLB tile: ${relUri}`);
      return b.slice().buffer;
    },
  };

  return {
    metrics: {
      tilesConverted: summary.tilesConverted,
      tilesResumed: summary.tilesResumed,
      tilesMissing: summary.tilesMissing.length,
      totalTriangles: summary.totalTriangles,
      totalVertices: summary.totalVertices,
      totalInstancedMeshes: summary.totalInstancedMeshes,
      totalInstances: summary.totalInstances,
      totalSubAtlasSplits: summary.totalSubAtlasSplits,
      totalTexturesEncoded: summary.totalTexturesEncoded,
      uniqueSmIds: summary.uniqueSmIds.length,
      elapsedMs: summary.elapsedMs,
    },
    warnings: summary.warnings,
    verifyReport,
    ...(htmlReportContent ? { htmlReportContent } : {}),
    ...(jsonReportContent ? { jsonReportContent } : {}),
    ...(artifactDownload ? { artifactDownload } : {}),
    viewportSource,
  };
}
