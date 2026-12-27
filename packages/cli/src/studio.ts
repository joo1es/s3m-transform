import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import {
  Archive3tzTileFS,
  HttpReadTileFS,
  convertS3mTo3dTiles,
  createTranslator,
  exportS3mToGlb,
  inspectS3mDataset,
  resolveLocale,
  verify3dTilesOutput,
  writeAuditReports,
  type BakeMode,
  type DiagnosticRecord,
  type ErrorPolicy,
  type Locale,
  type MeshCompressionMode,
  type TargetTextureFormat,
  type TileFS,
} from '@s3m-transform/core';
import { SharpImageCodec } from './nodeCodec.ts';
import { NodeTileFS } from './nodeFs.ts';
import { EMBEDDED_WEB_ASSETS } from './embeddedWeb.ts';

export interface StudioSampleDef {
  readonly id: string;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly scpPath: string;
  readonly description: string;
}

interface JobRecord {
  readonly id: string;
  readonly sourceDir: string | null;
  readonly outDir: string;
}

interface StudioSourceRequest {
  readonly kind: 'sample' | 'localPath' | 'url';
  readonly sampleId?: string;
  readonly scpPath?: string;
  readonly configUrl?: string;
  readonly token?: string;
  readonly label?: string;
}

interface StudioConvertConfig {
  readonly to?: '3dtiles' | '3tz' | 'glb';
  readonly textureFormat?: TargetTextureFormat;
  readonly textureQuality?: number;
  readonly meshCompression?: MeshCompressionMode;
  readonly bakeMode?: BakeMode;
  readonly smidFilter?: number;
  readonly heightOffset?: number;
  readonly errorPolicy?: ErrorPolicy;
  readonly concurrency?: number;
  readonly verify?: boolean;
  readonly resume?: boolean;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.scp': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.3tz': 'application/octet-stream',
  '.s3mb': 'application/octet-stream',
  '.s3m': 'application/octet-stream',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};

function discoverLocalSamples(repoRoot: string): StudioSampleDef[] {
  const candidates: Array<StudioSampleDef> = [
    {
      id: 'cbd-v3',
      labelZh: 'CBD v3.0（7 块完整树 / 子图集 + 烘焙阴影）',
      labelEn: 'CBD v3.0 (7 Tiles / Sub-Atlas + Baked Shadows)',
      scpPath: path.resolve(repoRoot, '../s3m-maplibre/demo/data/CBD/cbd.scp'),
      description: 'S3M v3.0 with 2-component TextureCoordMatrix, dual-texture baked shadows, and SmID features',
    },
    {
      id: 'cbd-v1',
      labelZh: 'CBD v1.0（经典双纹理烘焙阴影）',
      labelEn: 'CBD v1.0 (Classic Dual-Texture Baked Shadows)',
      scpPath: path.resolve(repoRoot, '../s3m-spec/S3M_SDK/S3M_JS/data/CBD/cbd.scp'),
      description: 'Classic S3M v1.0 non-atlas dual-texture dataset',
    },
    {
      id: 'commodel',
      labelZh: 'comModel（GPU 实例化构件 / EXT_mesh_gpu_instancing）',
      labelEn: 'comModel (GPU Instancing / EXT_mesh_gpu_instancing)',
      scpPath: path.resolve(repoRoot, '../s3m-maplibre/demo/data/comModel/comModel.scp'),
      description: 'S3M v3.0 instanced architectural sub-components with multi-level LOD',
    },
    {
      id: 'sculpture',
      labelZh: 'sculpture（3DGS 局部米坐标系）',
      labelEn: 'sculpture (3DGS Local Meter CRS)',
      scpPath: path.resolve(repoRoot, '../s3m-maplibre/demo/data/sculpture/sculpture.scp'),
      description: 'Local epsg:0 planar meter dataset with 3D Gaussian Splats',
    },
  ];
  return candidates.filter((c) => existsSync(c.scpPath));
}

function resolveSourceInput(
  src: StudioSourceRequest,
  samples: readonly StudioSampleDef[],
): { inputFs: TileFS; configRel: string; sourceDir: string | null; label: string } {
  if (src.kind === 'sample') {
    const found = samples.find((s) => s.id === src.sampleId);
    if (!found) throw new Error(`Unknown sample id: ${src.sampleId ?? ''}`);
    const dir = path.dirname(found.scpPath);
    return {
      inputFs: new NodeTileFS(dir),
      configRel: path.basename(found.scpPath),
      sourceDir: dir,
      label: found.id,
    };
  }
  if (src.kind === 'url' && src.configUrl) {
    const u = new URL(src.configUrl);
    const parts = u.pathname.split('/');
    const configRel = parts.pop() || 'config';
    u.pathname = parts.join('/');
    return {
      inputFs: new HttpReadTileFS({ baseUrl: u.toString(), ...(src.token ? { token: src.token } : {}) }),
      configRel,
      sourceDir: null,
      label: src.label || 'remote-iserver',
    };
  }
  if (src.kind === 'localPath' && src.scpPath) {
    const abs = path.resolve(src.scpPath);
    if (!existsSync(abs)) throw new Error(`Local .scp file not found: ${abs}`);
    const dir = path.dirname(abs);
    return {
      inputFs: new NodeTileFS(dir),
      configRel: path.basename(abs),
      sourceDir: dir,
      label: path.basename(dir),
    };
  }
  throw new Error('Invalid source specification');
}

async function safeServeFile(baseDir: string, relPath: string): Promise<Response> {
  const resolvedBase = path.resolve(baseDir);
  const full = path.resolve(resolvedBase, relPath.replace(/^\/+/, ''));
  if (!full.startsWith(resolvedBase)) {
    return new Response('Forbidden', { status: 403 });
  }
  if (!existsSync(full)) {
    return new Response(`Not Found: ${relPath}`, { status: 404 });
  }
  const ext = path.extname(full).toLowerCase();
  const data = await readFile(full);
  return new Response(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), {
    headers: {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    },
  });
}

function hasToktxOnPath(): boolean {
  try {
    if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
      return Bun.which('toktx') !== null;
    }
    execFileSync(process.platform === 'win32' ? 'where' : 'which', ['toktx'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export interface StudioServerOptions {
  readonly port?: number;
  readonly host?: string;
  readonly locale?: Locale;
  readonly webDistDir?: string;
  readonly jobsRootDir?: string;
}

export interface RunningStudioServer {
  readonly url: string;
  readonly port: number;
  stop(): void;
}

export function startStudioServer(opts: StudioServerOptions = {}): RunningStudioServer {
  const repoRoot = path.resolve(import.meta.dir ?? path.dirname(new URL(import.meta.url).pathname), '../../..');
  const packagedWebDist = path.resolve(import.meta.dir ?? path.dirname(new URL(import.meta.url).pathname), '../web-dist');
  const devWebDist = path.join(repoRoot, 'packages/web/dist');
  const webDistDir = opts.webDistDir ?? (existsSync(devWebDist) ? devWebDist : packagedWebDist);
  const jobsRootDir = opts.jobsRootDir ?? path.join(os.tmpdir(), 's3m-transform-studio-jobs');
  const samples = discoverLocalSamples(repoRoot);
  const jobs = new Map<string, JobRecord>();
  const toktxAvailable = hasToktxOnPath();
  let jobCounter = 0;

  const handleFetch = async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      const pathname = decodeURIComponent(url.pathname);

      // 1. Studio Info
      if (pathname === '/api/studio/info' && req.method === 'GET') {
        return Response.json({
          version: '0.1.0',
          cores: os.cpus().length,
          sharpAvailable: true,
          toktxAvailable,
          samples,
        });
      }

      // 2. Pre-flight Inspect
      if (pathname === '/api/inspect' && req.method === 'POST') {
        try {
          const body = (await req.json()) as { source: StudioSourceRequest; locale?: string };
          const locale = resolveLocale(body.locale, opts.locale ?? 'zh-CN');
          const { inputFs, configRel } = resolveSourceInput(body.source, samples);
          const report = await inspectS3mDataset(inputFs, configRel, { locale });
          return Response.json(report);
        } catch (err) {
          return new Response(err instanceof Error ? err.message : String(err), { status: 400 });
        }
      }

      // 3. Convert & Verify
      if (pathname === '/api/convert' && req.method === 'POST') {
        try {
          const body = (await req.json()) as {
            source: StudioSourceRequest;
            config?: StudioConvertConfig;
            locale?: string;
          };
          const locale = resolveLocale(body.locale, opts.locale ?? 'zh-CN');
          const cfg = body.config ?? {};
          const { inputFs, configRel, sourceDir, label } = resolveSourceInput(body.source, samples);

          const jobId = `job-${Date.now()}-${++jobCounter}`;
          const outDir = path.join(jobsRootDir, jobId);
          await mkdir(outDir, { recursive: true });
          jobs.set(jobId, { id: jobId, sourceDir, outDir });

          const inspected = await inspectS3mDataset(inputFs, configRel, { locale });
          const codecWarnings: DiagnosticRecord[] = [];
          const codec = new SharpImageCodec({
            locale,
            onWarning: (d) => codecWarnings.push(d),
          });
          const inflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));

          const to = cfg.to ?? '3dtiles';
          const textureFormat: TargetTextureFormat = cfg.textureFormat ?? 'webp';
          const textureQuality = Number.isFinite(cfg.textureQuality) ? Number(cfg.textureQuality) : 90;
          const meshCompression: MeshCompressionMode = cfg.meshCompression ?? 'none';
          const bakeMode: BakeMode = cfg.bakeMode ?? 'auto';
          const errorPolicy: ErrorPolicy = cfg.errorPolicy ?? 'repair';
          const heightOffset = Number.isFinite(cfg.heightOffset) ? Number(cfg.heightOffset) : 0;
          const concurrency = Number.isFinite(cfg.concurrency) ? Math.max(1, Math.min(16, Number(cfg.concurrency))) : 4;
          const verify = cfg.verify !== undefined ? Boolean(cfg.verify) : true;
          const resume = Boolean(cfg.resume);

          if (to === 'glb') {
            const t0 = performance.now();
            const glbRes = await exportS3mToGlb({
              inputFs,
              configPath: configRel,
              imageCodec: codec,
              inflate,
              textureFormat,
              textureQuality,
              bakeMode,
              meshCompression,
              ...(cfg.smidFilter !== undefined ? { smidFilter: cfg.smidFilter } : {}),
            });
            const elapsedMs = performance.now() - t0;
            const filename =
              cfg.smidFilter !== undefined ? `${label}_smid_${cfg.smidFilter}.glb` : `${label}.glb`;
            await writeFile(path.join(outDir, filename), glbRes.glb);

            return Response.json({
              jobId,
              anchor: inspected.anchor,
              metrics: {
                tilesConverted: glbRes.leafTilesProcessed,
                tilesResumed: 0,
                tilesMissing: 0,
                totalTriangles: glbRes.totalTriangles,
                totalVertices: glbRes.totalPoints,
                totalInstancedMeshes: 0,
                totalInstances: 0,
                totalSubAtlasSplits: 0,
                totalTexturesEncoded: 0,
                uniqueSmIds: glbRes.smIds.length,
                elapsedMs,
              },
              warnings: codecWarnings,
              verifyReport: null,
              s3mBaseUrl: `/api/jobs/${jobId}/s3m/`,
              tilesBaseUrl: `/api/jobs/${jobId}/out/`,
              singleGlbUrl: `/api/jobs/${jobId}/out/${encodeURIComponent(filename)}`,
              artifactDownloadUrl: `/api/jobs/${jobId}/out/${encodeURIComponent(filename)}`,
              artifactFilename: filename,
              artifactMimeType: 'model/gltf-binary',
            });
          }

          const nodeOutFs = new NodeTileFS(outDir);
          const archiveFs = to === '3tz' ? new Archive3tzTileFS() : null;
          // Mirror writes to both NodeTileFS (for Dual QA Viewport streaming) and Archive3tzTileFS when packing .3tz
          const outputFs: TileFS = archiveFs
            ? {
                readBytes: (p, s) => nodeOutFs.readBytes(p, s),
                readText: (p, s) => nodeOutFs.readText(p, s),
                readTextWithEncoding: (p, s) => nodeOutFs.readTextWithEncoding(p, s),
                exists: (p) => nodeOutFs.exists(p),
                async writeBytes(p, d) {
                  await nodeOutFs.writeBytes(p, d);
                  await archiveFs.writeBytes(p, d);
                },
                async writeText(p, t) {
                  await nodeOutFs.writeText(p, t);
                  await archiveFs.writeText(p, t);
                },
              }
            : nodeOutFs;

          const summary = await convertS3mTo3dTiles({
            inputFs,
            outputFs,
            configPath: configRel,
            imageCodec: codec,
            inflate,
            locale,
            textureFormat,
            textureQuality,
            bakeMode,
            meshCompression,
            errorPolicy,
            heightOffset,
            concurrency,
            resume,
          });

          let verifyReport = null;
          let htmlReportUrl: string | undefined;
          let jsonReportUrl: string | undefined;
          if (verify) {
            verifyReport = await verify3dTilesOutput({ outputFs: nodeOutFs, summary, locale });
            await writeAuditReports(nodeOutFs, verifyReport, locale);
            htmlReportUrl = `/api/jobs/${jobId}/out/verify-report.html`;
            jsonReportUrl = `/api/jobs/${jobId}/out/verify-report.json`;
          }

          let artifactDownloadUrl: string | undefined;
          let artifactFilename: string | undefined;
          if (archiveFs) {
            artifactFilename = `${label}.3tz`;
            await writeFile(path.join(outDir, artifactFilename), archiveFs.finalize());
            artifactDownloadUrl = `/api/jobs/${jobId}/out/${encodeURIComponent(artifactFilename)}`;
          }

          return Response.json({
            jobId,
            anchor: inspected.anchor,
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
            warnings: [...summary.warnings, ...codecWarnings],
            verifyReport,
            s3mBaseUrl: `/api/jobs/${jobId}/s3m/`,
            tilesBaseUrl: `/api/jobs/${jobId}/out/`,
            ...(htmlReportUrl ? { htmlReportUrl } : {}),
            ...(jsonReportUrl ? { jsonReportUrl } : {}),
            ...(artifactDownloadUrl ? { artifactDownloadUrl, artifactFilename, artifactMimeType: 'application/octet-stream' } : {}),
          });
        } catch (err) {
          return new Response(err instanceof Error ? err.message : String(err), { status: 400 });
        }
      }

      // 4. Job Source / Output File Streaming
      const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/(s3m|out)\/(.+)$/);
      if (jobMatch) {
        const [, jobId, area, rel] = jobMatch;
        const job = jobs.get(jobId!);
        if (!job) return new Response('Job Not Found', { status: 404 });
        const dir = area === 's3m' ? job.sourceDir : job.outDir;
        if (!dir) return new Response('Source directory not local', { status: 404 });
        return safeServeFile(dir, rel!);
      }

      // 5. Serve Built Offline Air-Gapped Web Workbench (disk dist OR embedded single-binary assets)
      const staticRel = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (existsSync(webDistDir)) {
        return safeServeFile(webDistDir, staticRel);
      }
      const embedded = EMBEDDED_WEB_ASSETS[staticRel as keyof typeof EMBEDDED_WEB_ASSETS];
      if (embedded !== undefined) {
        const ext = path.extname(staticRel).toLowerCase();
        return new Response(embedded, {
          headers: {
            'content-type': MIME[ext] ?? 'application/octet-stream',
            'cache-control': 'no-store',
          },
        });
      }
      return new Response(
        'Web Workbench bundle not built yet. Run `bun run build:web` first.',
        { status: 503 },
      );
    };

  const host = opts.host ?? '127.0.0.1';
  const reqPort = opts.port ?? 4310;

  let resolvedPort = reqPort;
  let stopFn: () => void;

  if (typeof Bun !== 'undefined' && typeof Bun.serve === 'function') {
    const server = Bun.serve({
      port: reqPort,
      hostname: host,
      fetch: handleFetch,
    });
    resolvedPort = server.port ?? reqPort;
    stopFn = () => server.stop(true);
  } else {
    // Node.js >=20 native HTTP fallback so `npx s3m-transform studio` works without Bun
    const nodeServer = http.createServer(async (nodeReq, nodeRes) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of nodeReq) chunks.push(Buffer.from(chunk));
        const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const fullUrl = `http://${nodeReq.headers.host || `${host}:${resolvedPort}`}${nodeReq.url || '/'}`;
        const webReq = new Request(fullUrl, {
          method: nodeReq.method || 'GET',
          headers: nodeReq.headers as Record<string, string>,
          ...(bodyBuf && nodeReq.method !== 'GET' && nodeReq.method !== 'HEAD' ? { body: bodyBuf } : {}),
        });
        const webRes = await handleFetch(webReq);
        nodeRes.statusCode = webRes.status;
        webRes.headers.forEach((v, k) => nodeRes.setHeader(k, v));
        const ab = await webRes.arrayBuffer();
        nodeRes.end(Buffer.from(ab));
      } catch (err) {
        nodeRes.statusCode = 500;
        nodeRes.end(err instanceof Error ? err.message : String(err));
      }
    });
    nodeServer.listen(reqPort, host);
    const addr = nodeServer.address();
    if (addr && typeof addr === 'object') resolvedPort = addr.port;
    stopFn = () => nodeServer.close();
  }

  const url = `http://${host}:${resolvedPort}/`;
  const tr = createTranslator(opts.locale ?? 'zh-CN');
  if (opts.port !== 0) {
    console.log(
      tr('ui.studio.banner', {
        url,
        cores: os.cpus().length,
        sharp: 'OK',
        toktx: toktxAvailable ? 'OK' : 'FALLBACK',
      }),
    );
  }

  return {
    url,
    port: resolvedPort,
    stop: stopFn,
  };
}
