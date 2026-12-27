import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startStudioServer, type RunningStudioServer } from '../../packages/cli/src/studio.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const WEB_DIST = path.join(REPO_ROOT, 'packages/web/dist');
const TMP_JOBS = path.join(os.tmpdir(), `s3m-studio-test-${Date.now()}`);

let studio: RunningStudioServer | null = null;

afterAll(async () => {
  studio?.stop();
  await rm(TMP_JOBS, { recursive: true, force: true });
});

describe('M4 Offline Bundle & Local Studio Server', () => {
  test('built web bundle is 100% air-gapped with zero external CDN requests', async () => {
    expect(existsSync(path.join(WEB_DIST, 'index.html'))).toBe(true);
    expect(existsSync(path.join(WEB_DIST, 'app.js'))).toBe(true);
    expect(existsSync(path.join(WEB_DIST, 'app.css'))).toBe(true);

    const html = await readFile(path.join(WEB_DIST, 'index.html'), 'utf8');
    const css = await readFile(path.join(WEB_DIST, 'app.css'), 'utf8');
    expect(html).not.toMatch(/https?:\/\/[^\s"']+\.(js|css|woff2?|ttf|png|svg)/i);
    expect(css).not.toMatch(/@import\s+url\(['"]?https?:\/\//i);
    expect(css).not.toMatch(/fonts\.googleapis\.com|cdn\.jsdelivr|unpkg\.com/i);
  });

  test('Studio server handles /api/studio/info, /api/inspect, and /api/convert with --verify PASS', async () => {
    studio = startStudioServer({ port: 0, jobsRootDir: TMP_JOBS });

    const infoRes = await fetch(`${studio.url}api/studio/info`);
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as {
      sharpAvailable: boolean;
      samples: Array<{ id: string }>;
    };
    expect(info.sharpAvailable).toBe(true);
    expect(info.samples.some((s) => s.id === 'cbd-v3')).toBe(true);

    const inspectRes = await fetch(`${studio.url}api/inspect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        source: { kind: 'sample', sampleId: 'cbd-v3', label: 'cbd-v3' },
        locale: 'zh-CN',
      }),
    });
    expect(inspectRes.status).toBe(200);
    const report = (await inspectRes.json()) as { version: number; rootTiles: string[] };
    expect(report.version).toBe(3);
    expect(report.rootTiles.length).toBeGreaterThan(0);

    const convertRes = await fetch(`${studio.url}api/convert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        source: { kind: 'sample', sampleId: 'cbd-v3', label: 'cbd-v3' },
        config: {
          to: '3dtiles',
          textureFormat: 'webp',
          textureQuality: 85,
          meshCompression: 'none',
          bakeMode: 'auto',
          verify: true,
        },
        locale: 'en-US',
      }),
    });
    expect(convertRes.status).toBe(200);
    const conv = (await convertRes.json()) as {
      metrics: { tilesConverted: number; totalTriangles: number };
      verifyReport: { passed: boolean; totalGltfErrors: number; schemaErrors: number };
      tilesBaseUrl: string;
      htmlReportUrl: string;
    };
    expect(conv.metrics.tilesConverted).toBe(7);
    expect(conv.metrics.totalTriangles).toBeGreaterThan(10000);
    expect(conv.verifyReport.passed).toBe(true);
    expect(conv.verifyReport.totalGltfErrors).toBe(0);
    expect(conv.verifyReport.schemaErrors).toBe(0);

    const tsRes = await fetch(`${studio.url}${conv.tilesBaseUrl.replace(/^\//, '')}tileset.json`);
    expect(tsRes.status).toBe(200);
    const htmlRes = await fetch(`${studio.url}${conv.htmlReportUrl.replace(/^\//, '')}`);
    expect(htmlRes.status).toBe(200);
    const htmlBody = await htmlRes.text();
    expect(htmlBody).toContain('PASS');
  }, 30000);
});
