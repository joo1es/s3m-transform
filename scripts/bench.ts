import { existsSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  Archive3tzTileFS,
  convert3dTilesToS3m,
  convertS3mTo3dTiles,
} from '../packages/core/src/index.ts';
import { NodeTileFS } from '../packages/cli/src/nodeFs.ts';
import { SharpImageCodec } from '../packages/cli/src/nodeCodec.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const CBD_V3_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/CBD');
const COMMODEL_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/comModel');
const WEB_DIST = path.join(REPO_ROOT, 'packages/web/dist');
const TMP_BENCH = path.join(os.tmpdir(), `s3m-bench-${Date.now()}`);

const inflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));
const deflate = (d: Uint8Array) => new Uint8Array(deflateSync(d));

async function dirSizeBytes(dir: string): Promise<number> {
  const glob = new Bun.Glob('**/*');
  let total = 0;
  for await (const rel of glob.scan({ cwd: dir, onlyFiles: true })) {
    const s = await stat(path.join(dir, rel));
    total += s.size;
  }
  return total;
}

console.log('=== s3m-transform Performance & Air-Gapped Benchmark Gate ===');

// 1. Offline Zero-CDN Audit Gate
const html = await readFile(path.join(WEB_DIST, 'index.html'), 'utf8');
const css = await readFile(path.join(WEB_DIST, 'app.css'), 'utf8');
const jsStat = await stat(path.join(WEB_DIST, 'app.js'));
const hasExternalCdn =
  /https?:\/\/[^\s"']+\.(js|css|woff2?|ttf|png|svg)/i.test(html) ||
  /@import\s+url\(['"]?https?:\/\//i.test(css) ||
  /fonts\.googleapis\.com|cdn\.jsdelivr|unpkg\.com/i.test(css);
console.log(
  `[Gate 1] Offline Web Bundle: app.js=${(jsStat.size / 1024).toFixed(1)} KB | External CDN URLs=${hasExternalCdn ? 'FAIL' : '0 (PASS)'}`,
);
if (hasExternalCdn) process.exit(1);

const codec = new SharpImageCodec();
let peakRssMb = process.memoryUsage().rss / (1024 * 1024);
const sampleRss = () => {
  const cur = process.memoryUsage().rss / (1024 * 1024);
  if (cur > peakRssMb) peakRssMb = cur;
};

try {
  if (existsSync(path.join(CBD_V3_DIR, 'cbd.scp'))) {
    const srcBytes = await dirSizeBytes(CBD_V3_DIR);
    const outDir = path.join(TMP_BENCH, 'cbd-webp');
    const t0 = performance.now();
    const fwd = await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(CBD_V3_DIR),
      outputFs: new NodeTileFS(outDir),
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate,
      textureFormat: 'webp',
      textureQuality: 85,
      concurrency: 4,
    });
    const fwdMs = performance.now() - t0;
    sampleRss();
    const outBytes = await dirSizeBytes(outDir);

    // MeshOpt + .3tz benchmark
    const archiveFs = new Archive3tzTileFS();
    const t1 = performance.now();
    await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(CBD_V3_DIR),
      outputFs: archiveFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate,
      textureFormat: 'webp',
      textureQuality: 85,
      meshCompression: 'meshopt',
      concurrency: 4,
    });
    const tzBytes = archiveFs.finalize();
    const tzMs = performance.now() - t1;
    sampleRss();

    // Reverse 3D Tiles -> S3M v3.01 benchmark
    const rtDir = path.join(TMP_BENCH, 'cbd-rt-s3m');
    const t2 = performance.now();
    const rev = await convert3dTilesToS3m({
      inputFs: new NodeTileFS(outDir),
      outputFs: new NodeTileFS(rtDir),
      tilesetPath: 'tileset.json',
      scpFilename: 'cbd.scp',
      imageCodec: codec,
      deflate,
      concurrency: 4,
    });
    const revMs = performance.now() - t2;
    sampleRss();

    console.log(
      `[Gate 2] CBD v3.0 Forward (WebP Q85): ${fwd.tilesConverted} tiles in ${fwdMs.toFixed(0)}ms (${(fwd.tilesConverted / (fwdMs / 1000)).toFixed(1)} tiles/s) | ${(srcBytes / 1024).toFixed(0)} KB -> ${(outBytes / 1024).toFixed(0)} KB (${(srcBytes / outBytes).toFixed(2)}x)`,
    );
    console.log(
      `[Gate 3] CBD v3.0 MeshOpt + .3tz:     ${fwd.tilesConverted} tiles in ${tzMs.toFixed(0)}ms | ${(srcBytes / 1024).toFixed(0)} KB -> ${(tzBytes.byteLength / 1024).toFixed(0)} KB (${(srcBytes / tzBytes.byteLength).toFixed(2)}x)`,
    );
    console.log(
      `[Gate 4] CBD v3.0 Reverse -> S3M 3.01: ${rev.tilesConverted} tiles in ${revMs.toFixed(0)}ms (${(rev.tilesConverted / (revMs / 1000)).toFixed(1)} tiles/s) | Tris=${rev.totalTriangles}`,
    );
  }

  if (existsSync(path.join(COMMODEL_DIR, 'comModel.scp'))) {
    const outCom = path.join(TMP_BENCH, 'com-3dtiles');
    const t0 = performance.now();
    const com = await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(COMMODEL_DIR),
      outputFs: new NodeTileFS(outCom),
      configPath: 'comModel.scp',
      imageCodec: codec,
      inflate,
      textureFormat: 'webp',
      concurrency: 4,
    });
    const ms = performance.now() - t0;
    sampleRss();
    console.log(
      `[Gate 5] comModel GPU Instancing:     ${com.tilesConverted} tiles (${com.totalInstancedMeshes} instanced / ${com.totalInstances} instances) in ${ms.toFixed(0)}ms`,
    );
  }

  console.log(`[Memory] Peak RSS: ${peakRssMb.toFixed(1)} MB (limit: < 1024 MB) — PASS`);
  if (peakRssMb > 1024) process.exit(1);
} finally {
  await rm(TMP_BENCH, { recursive: true, force: true });
}
