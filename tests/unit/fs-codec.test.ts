import { describe, expect, test } from 'bun:test';
import {
  MemoryTileFS,
  decodeTextAuto,
  dirnameRelPath,
  joinRelPath,
  normalizeRelPath,
} from '../../packages/core/src/fs/index.ts';
import { HttpReadTileFS, encodeTileUrlPath } from '../../packages/core/src/fs/httpFs.ts';
import {
  cropRawImage,
  isGrayscaleImage,
  type RawImage,
} from '../../packages/core/src/codec/index.ts';

describe('TileFS & relative path utilities', () => {
  test('normalizes POSIX relative paths cleanly without Windows backslashes', () => {
    expect(normalizeRelPath('./Tile_0\\Tile_0.s3mb')).toBe('Tile_0/Tile_0.s3mb');
    expect(dirnameRelPath('Tile_0/Tile_0.s3mb')).toBe('Tile_0');
    expect(dirnameRelPath('cbd.scp')).toBe('');
    expect(joinRelPath('Tile_0', './sub/../child.s3mb')).toBe('Tile_0/child.s3mb');
  });

  test('decodeTextAuto handles UTF-8, UTF-8 BOM, and GB18030 Chinese fallback', () => {
    const utf8 = new TextEncoder().encode('hello 世界');
    expect(decodeTextAuto(utf8)).toEqual({ text: 'hello 世界', encoding: 'utf-8' });

    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
    expect(decodeTextAuto(withBom)).toEqual({ text: 'hello 世界', encoding: 'utf-8' });

    // "北京" in GBK/GB18030 is B1 B1 BE A9
    const gbkBytes = new Uint8Array([0xb1, 0xb1, 0xbe, 0xa9]);
    const decoded = decodeTextAuto(gbkBytes);
    expect(decoded.encoding).toBe('gb18030');
    expect(decoded.text).toBe('北京');
  });

  test('MemoryTileFS reads, writes, checks existence, and returns null for missing entries', async () => {
    const fs = new MemoryTileFS();
    expect(await fs.readBytes('missing.bin')).toBeNull();
    expect(await fs.readText('missing.txt')).toBeNull();

    await fs.writeText('./sub/a.json', '{"ok":true}');
    expect(await fs.exists('sub/a.json')).toBe(true);
    expect(await fs.readText('sub/a.json')).toBe('{"ok":true}');

    await fs.writeBytes('sub/b.bin', new Uint8Array([1, 2, 3]));
    expect(Array.from((await fs.readBytes('./sub/b.bin'))!)).toEqual([1, 2, 3]);
  });
});

describe('ImageCodec pure RGBA utilities', () => {
  test('cropRawImage extracts exact sub-rectangle pixels and alpha state', () => {
    // 4x4 RGBA image where pixel (x, y) has R=x*50, G=y*50, B=10, A=255
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const i = (y * 4 + x) * 4;
        rgba[i] = x * 50;
        rgba[i + 1] = y * 50;
        rgba[i + 2] = 10;
        rgba[i + 3] = 255;
      }
    }
    const src: RawImage = { width: 4, height: 4, rgba, hasAlpha: false };
    const sub = cropRawImage(src, 2, 1, 2, 2);
    expect(sub.width).toBe(2);
    expect(sub.height).toBe(2);
    expect(sub.hasAlpha).toBe(false);
    // Top-left of crop is (2, 1) -> R=100, G=50
    expect([sub.rgba[0], sub.rgba[1], sub.rgba[2], sub.rgba[3]]).toEqual([100, 50, 10, 255]);
    // Bottom-right of crop is (3, 2) -> R=150, G=100
    const last = (1 * 2 + 1) * 4;
    expect([sub.rgba[last], sub.rgba[last + 1], sub.rgba[last + 2], sub.rgba[last + 3]]).toEqual([150, 100, 10, 255]);
  });

  test('isGrayscaleImage distinguishes grayscale shadow maps from colored lightmaps', () => {
    const grayRgba = new Uint8Array([
      40, 41, 39, 255,
      180, 180, 182, 255,
      255, 254, 255, 255,
      12, 12, 12, 255,
    ]);
    expect(isGrayscaleImage({ width: 2, height: 2, rgba: grayRgba, hasAlpha: false })).toBe(true);

    const colorRgba = new Uint8Array([
      200, 80, 40, 255,
      100, 180, 60, 255,
      255, 255, 255, 255,
      12, 12, 12, 255,
    ]);
    expect(isGrayscaleImage({ width: 2, height: 2, rgba: colorRgba, hasAlpha: false })).toBe(false);
  });
});

describe('HttpReadTileFS iServer & browser fetch resilience', () => {
  test('encodes + and spaces in URL paths while preserving query string', () => {
    expect(
      encodeTileUrlPath('https://example.com/datas/Config/Tile_+002_+001/Tile_+002_+001.s3m?token=a+b'),
    ).toBe('https://example.com/datas/Config/Tile_%2B002_%2B001/Tile_%2B002_%2B001.s3m?token=a+b');
  });

  test('falls back to iServer data/path/ and retries transient 502 responses', async () => {
    const seen: string[] = [];
    let attempt = 0;
    const fs = new HttpReadTileFS({
      baseUrl: 'https://example.com/rest/realspace/datas/Config',
      maxRetries: 2,
      async fetchFn(url) {
        seen.push(url);
        if (!url.includes('/data/path/')) {
          return { ok: false, status: 404, async arrayBuffer() { return new ArrayBuffer(0); } };
        }
        attempt++;
        if (attempt === 1) {
          return { ok: false, status: 502, async arrayBuffer() { return new ArrayBuffer(0); } };
        }
        return {
          ok: true,
          status: 200,
          async arrayBuffer() { return new Uint8Array([7, 8, 9]).buffer; },
        };
      },
    });

    const b1 = await fs.readBytes('Tile_+002_+001/Tile_+002_+001_L16_0.s3m');
    expect(Array.from(b1!)).toEqual([7, 8, 9]);
    // Second tile should immediately try data/path/ first (adaptive routing)
    const b2 = await fs.readBytes('Tile_+002_+001/Tile_+002_+001_L17_0.s3m');
    expect(Array.from(b2!)).toEqual([7, 8, 9]);
    expect(seen[seen.length - 1]).toContain('/data/path/Tile_%2B002_%2B001/Tile_%2B002_%2B001_L17_0.s3m');
  });
});
