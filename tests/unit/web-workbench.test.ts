import { describe, expect, test } from 'bun:test';
import {
  ENGINEERING_PROFILES,
  DEFAULT_PIPELINE_CONFIG,
  buildCliCommand,
  parseWorkbenchConfig,
  serializeWorkbenchConfig,
  type WorkbenchPipelineConfig,
} from '../../packages/web/src/config.ts';
import {
  DirectoryHandleTileFS,
  FileListTileFS,
  ZipWriteTileFS,
  unzipSync,
  type FsDirHandleLike,
  type FsFileHandleLike,
} from '../../packages/web/src/browserFs.ts';
import { computePixelDiff } from '../../packages/web/src/diffMetrics.ts';

function createMockDirHandle(): FsDirHandleLike {
  const dirs = new Map<string, FsDirHandleLike>();
  const files = new Map<string, Uint8Array>();

  const makeFileHandle = (name: string): FsFileHandleLike => ({
    kind: 'file',
    name,
    async getFile() {
      const data = files.get(name) ?? new Uint8Array();
      return {
        name,
        async arrayBuffer() {
          return data.slice().buffer;
        },
      };
    },
    async createWritable() {
      let buf = new Uint8Array();
      return {
        async write(data: Uint8Array | ArrayBuffer) {
          buf = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data);
        },
        async close() {
          files.set(name, buf);
        },
      };
    },
  });

  const handle: FsDirHandleLike = {
    kind: 'directory',
    name: 'root',
    async getDirectoryHandle(name: string, options?: { create?: boolean }) {
      const existing = dirs.get(name);
      if (existing) return existing;
      if (!options?.create) throw new Error(`Dir not found: ${name}`);
      const sub = createMockDirHandle();
      dirs.set(name, sub);
      return sub;
    },
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!options?.create) throw new Error(`File not found: ${name}`);
        files.set(name, new Uint8Array());
      }
      return makeFileHandle(name);
    },
    async *entries() {
      for (const [k, d] of dirs) yield [k, d] as const;
      for (const k of files.keys()) yield [k, makeFileHandle(k)] as const;
    },
  };
  return handle;
}

describe('M4 Workbench Config & CLI Command Generator', () => {
  test('provides 4 distinct industrial engineering profiles and serializes config round-trip', () => {
    expect(ENGINEERING_PROFILES.length).toBe(4);
    const ids = new Set(ENGINEERING_PROFILES.map((p) => p.id));
    expect(ids.has('cesium-prod')).toBe(true);
    expect(ids.has('web-webp')).toBe(true);
    expect(ids.has('dcc-glb')).toBe(true);
    expect(ids.has('audit-qa')).toBe(true);

    const cfg: WorkbenchPipelineConfig = {
      ...DEFAULT_PIPELINE_CONFIG,
      to: '3tz',
      textureFormat: 'png',
      meshCompression: 'meshopt',
      bakeMode: 'bake-diffuse',
      heightOffset: 12.5,
      errorPolicy: 'fail',
      concurrency: 6,
      verify: true,
      resume: true,
    };
    const json = serializeWorkbenchConfig(cfg);
    const restored = parseWorkbenchConfig(json);
    expect(restored).toEqual(cfg);
  });

  test('builds exact copy-pasteable CLI command matching pipeline config', () => {
    const cmd = buildCliCommand(
      {
        ...DEFAULT_PIPELINE_CONFIG,
        to: 'glb',
        smidFilter: 42,
        textureFormat: 'webp',
        textureQuality: 85,
        meshCompression: 'quantize',
        bakeMode: 'bake-diffuse',
        heightOffset: 3.5,
        errorPolicy: 'skip',
        concurrency: 8,
        verify: false,
        resume: false,
      },
      { input: './CBD/cbd.scp', output: './out/building_42.glb', locale: 'zh-CN' },
    );
    expect(cmd).toContain('s3m-transform');
    expect(cmd).toContain('--to glb');
    expect(cmd).toContain('--smid 42');
    expect(cmd).toContain('--texture webp');
    expect(cmd).toContain('--quality 85');
    expect(cmd).toContain('--mesh quantize');
    expect(cmd).toContain('--bake-mode bake-diffuse');
    expect(cmd).toContain('--height-offset 3.5');
    expect(cmd).toContain('--on-error skip');
    expect(cmd).toContain('--concurrency 8');
    expect(cmd).toContain('--lang zh');
  });
});

describe('M4 Browser TileFS Adapters', () => {
  test('FileListTileFS strips shared root directory prefix and serves files', async () => {
    const enc = new TextEncoder();
    const fs = new FileListTileFS([
      {
        relativePath: 'CBD/cbd.scp',
        async arrayBuffer() {
          return enc.encode('{"version":3}').buffer;
        },
      },
      {
        relativePath: 'CBD/Tile_+000/Tile_+000.s3mb',
        async arrayBuffer() {
          return new Uint8Array([1, 2, 3, 4]).buffer;
        },
      },
    ]);
    expect(fs.findEntryScp()).toBe('cbd.scp');
    expect(await fs.exists('cbd.scp')).toBe(true);
    expect(await fs.exists('Tile_+000/Tile_+000.s3mb')).toBe(true);
    expect(Array.from((await fs.readBytes('Tile_+000/Tile_+000.s3mb'))!)).toEqual([1, 2, 3, 4]);
    expect(fs.list('Tile_+000').sort()).toEqual(['Tile_+000/Tile_+000.s3mb']);
  });

  test('DirectoryHandleTileFS supports nested write, read, exists, and recursive list', async () => {
    const dir = createMockDirHandle();
    const fs = new DirectoryHandleTileFS(dir);
    await fs.writeText('tileset.json', '{"asset":{"version":"1.1"}}');
    await fs.writeBytes('tiles/a/b.glb', new Uint8Array([0x67, 0x6c, 0x54, 0x46]));
    expect(await fs.exists('tileset.json')).toBe(true);
    expect(await fs.exists('tiles/a/b.glb')).toBe(true);
    expect(await fs.exists('tiles/missing.glb')).toBe(false);
    expect(Array.from((await fs.readBytes('tiles/a/b.glb'))!)).toEqual([0x67, 0x6c, 0x54, 0x46]);
    expect((await fs.list()).sort()).toEqual(['tiles/a/b.glb', 'tileset.json']);
  });

  test('ZipWriteTileFS packages all written files into a valid offline ZIP archive', async () => {
    const zipFs = new ZipWriteTileFS();
    await zipFs.writeText('tileset.json', '{"ok":true}');
    await zipFs.writeBytes('tiles/0.glb', new Uint8Array([9, 8, 7]));
    const zipBytes = zipFs.finalize();
    // ZIP magic PK\x03\x04
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    const extracted = unzipSync(zipBytes);
    expect(new TextDecoder().decode(extracted['tileset.json'])).toBe('{"ok":true}');
    expect(Array.from(extracted['tiles/0.glb']!)).toEqual([9, 8, 7]);
  });
});

describe('M4 Pixel Diff Heatmap Metrics (PSNR / SSIM)', () => {
  test('reports infinite/99.9 dB PSNR and SSIM=1.0 for identical frames, and lower metrics for differing frames', () => {
    const a = new Uint8ClampedArray([
      100, 120, 140, 255,
      100, 120, 140, 255,
      50, 60, 70, 255,
      50, 60, 70, 255,
    ]);
    const same = computePixelDiff(a, new Uint8ClampedArray(a), 2, 2);
    expect(same.psnr).toBeGreaterThanOrEqual(99);
    expect(same.ssim).toBeCloseTo(1, 4);
    expect(same.meanDeltaRgb).toBe(0);
    expect(same.heatmap.length).toBe(a.length);

    const b = new Uint8ClampedArray([
      250, 240, 230, 255,
      10, 15, 20, 255,
      240, 230, 220, 255,
      15, 10, 5, 255,
    ]);
    const diff = computePixelDiff(a, b, 2, 2);
    expect(diff.psnr).toBeLessThan(20);
    expect(diff.ssim).toBeLessThan(0.5);
    expect(diff.meanDeltaRgb).toBeGreaterThan(20);
    // Heatmap pixel 0 has large diff -> bright warm color (high R)
    expect(diff.heatmap[0]!).toBeGreaterThan(180);
    expect(diff.heatmap[3]!).toBe(255);
  });
});
