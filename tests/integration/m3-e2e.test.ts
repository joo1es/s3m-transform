import { describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  convertS3mTo3dTiles,
  encodeUtf8,
  exportS3mToGlb,
  parseS3mdAttributes,
  readGlbDocument,
  verify3dTilesOutput,
  writeAuditReports,
} from '../../packages/core/src/index.ts';
import { NodeTileFS } from '../../packages/cli/src/nodeFs.ts';
import { SharpImageCodec } from '../../packages/cli/src/nodeCodec.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const CBD_V3_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/CBD');
const COM_MODEL_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/comModel');

describe('M3 real-world E2E: audit --verify (gltf-validator 0 errors), --resume, --to glb [--smid]', () => {
  test('CBD v3.0 passes full audit --verify gate with 0 gltf-validator errors, writes HTML/JSON reports, and resumes cleanly', async () => {
    const outDir = path.join(REPO_ROOT, 'out-cbd-v3-verified');
    rmSync(outDir, { recursive: true, force: true });
    const inputFs = new NodeTileFS(CBD_V3_DIR);
    const outputFs = new NodeTileFS(outDir);
    const codec = new SharpImageCodec();

    const sampleAttrs = parseS3mdAttributes(
      encodeUtf8(JSON.stringify([{ SmID: 0, Name: 'CCTV Main Tower', District: 'Chaoyang' }])),
    );

    // 1. Fresh run with --resume checkpointing enabled + attribute table
    const summary = await convertS3mTo3dTiles({
      inputFs,
      outputFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
      attributeTable: sampleAttrs,
      concurrency: 4,
      resume: true,
      locale: 'zh-CN',
    });

    expect(summary.tilesConverted).toBe(7);

    // 2. Audit-grade --verify gate (OGC 3D Tiles 1.1 Schema + Khronos gltf-validator across ALL 7 GLBs)
    const report = await verify3dTilesOutput({
      outputFs,
      summary,
      expectedRootBox: summary.rootBoundingBox,
      expectedSmIds: summary.uniqueSmIds,
      locale: 'zh-CN',
    });

    if (!report.passed) {
      console.error('Verify failed:', JSON.stringify({ schemaIssues: report.schemaIssues, tiles: report.tiles, diagnostics: report.diagnostics }, null, 2));
    }
    expect(report.passed).toBe(true);
    expect(report.tilesVerified).toBe(7);
    expect(report.schemaErrors).toBe(0);
    expect(report.totalGltfErrors).toBe(0);

    await writeAuditReports(outputFs, report, 'zh-CN');
    expect(await outputFs.exists('verify-report.json')).toBe(true);
    expect(await outputFs.exists('verify-report.html')).toBe(true);

    // 3. Re-run with --resume: all 7 tiles MUST be resumed with 0 re-conversions!
    const resumedSummary = await convertS3mTo3dTiles({
      inputFs,
      outputFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
      resume: true,
      locale: 'en-US',
    });
    expect(resumedSummary.tilesConverted).toBe(0);
    expect(resumedSummary.tilesResumed).toBe(7);
    expect(resumedSummary.totalTriangles).toBe(summary.totalTriangles);
  });

  test('exports standalone merged GLB and surgical single-SmID GLB from CBD v3.0', async () => {
    const inputFs = new NodeTileFS(CBD_V3_DIR);
    const codec = new SharpImageCodec();

    const fullGlb = await exportS3mToGlb({
      inputFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
    });
    expect(fullGlb.leafTilesProcessed).toBe(3);
    expect(fullGlb.totalTriangles).toBe(4815);
    expect(fullGlb.smIds.length).toBeGreaterThan(0);

    const doc = await readGlbDocument(fullGlb.glb);
    expect(doc.getRoot().listMeshes().length).toBeGreaterThanOrEqual(1);

    // Surgical SmID filter
    const targetSmid = fullGlb.smIds[0]!;
    const singleGlb = await exportS3mToGlb({
      inputFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate: (d) => new Uint8Array(inflateSync(d)),
      smidFilter: targetSmid,
      textureFormat: 'webp',
    });
    expect(singleGlb.totalTriangles).toBeGreaterThan(0);
    expect(singleGlb.totalTriangles).toBeLessThanOrEqual(fullGlb.totalTriangles);
    expect(singleGlb.smIds).toEqual([targetSmid]);
  });

  test('comModel (GPU instancing) passes gltf-validator with 0 errors', async () => {
    const outDir = path.join(REPO_ROOT, 'out-commodel-verified');
    const inputFs = new NodeTileFS(COM_MODEL_DIR);
    const outputFs = new NodeTileFS(outDir);

    const summary = await convertS3mTo3dTiles({
      inputFs,
      outputFs,
      configPath: 'comModel.scp',
      imageCodec: new SharpImageCodec(),
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
      locale: 'en-US',
    });

    const report = await verify3dTilesOutput({
      outputFs,
      summary,
      locale: 'en-US',
    });
    if (!report.passed) {
      console.error('comModel verify failed:', JSON.stringify(report.tiles, null, 2));
    }
    expect(report.passed).toBe(true);
    expect(report.totalGltfErrors).toBe(0);
    expect(report.schemaErrors).toBe(0);
  });
});
