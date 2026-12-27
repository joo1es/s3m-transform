import { describe, expect, test } from 'bun:test';
import {
  Archive3tzTileFS,
  HttpReadTileFS,
  TransformError,
  crc32,
  eastNorthUpToFixedFrame,
  encodeUtf8,
  md5Bytes,
  obbFromMinMax,
  obbIntersectsRoi,
  parseRoiGeoJson,
  pointInRoi,
  read3tzArchive,
} from '../../packages/core/src/index.ts';

describe('OGC 3D Tiles 1.1 .3tz Archive (CRC-32, MD5, @3dtilesIndex1@)', () => {
  test('matches standard IEEE CRC-32 and RFC 1321 MD5 test vectors', () => {
    expect(crc32(encodeUtf8('123456789'))).toBe(0xcbf43926);

    const emptyMd5 = Array.from(md5Bytes(new Uint8Array(0)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(emptyMd5).toBe('d41d8cd98f00b204e9800998ecf8427e');
  });

  test('Archive3tzTileFS packs tileset.json + GLBs with valid @3dtilesIndex1@ offsets', async () => {
    const fs = new Archive3tzTileFS();
    await fs.writeText('tileset.json', '{"asset":{"version":"1.1"}}');
    await fs.writeBytes('tiles/a.glb', new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]));
    await fs.writeBytes('tiles/b.glb', new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 99]));

    const archive = fs.finalize();
    const parsed = read3tzArchive(archive);
    expect(parsed.indexEntries).toBe(3);
    expect(parsed.files.has('@3dtilesIndex1@')).toBe(true);
    expect(parsed.files.has('tileset.json')).toBe(true);
    expect(parsed.files.get('tiles/b.glb')![8]).toBe(99);
  });
});

describe('HttpReadTileFS (online iServer / HTTP source)', () => {
  test('reads 200 OK, returns null on 404, throws E1010 on 401, and appends token', async () => {
    const seenUrls: string[] = [];
    const fs = new HttpReadTileFS({
      baseUrl: 'https://example.com/datas/CBD/',
      token: 'secret123',
      fetchFn: async (url) => {
        seenUrls.push(url);
        if (url.includes('missing')) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
        if (url.includes('auth')) return { ok: false, status: 401, arrayBuffer: async () => new ArrayBuffer(0) };
        const bytes = encodeUtf8('{"ok":true}');
        return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(bytes).buffer };
      },
    });

    expect(await fs.readText('config')).toBe('{"ok":true}');
    expect(seenUrls[0]).toBe('https://example.com/datas/CBD/config?token=secret123');
    expect(await fs.readBytes('missing.s3mb')).toBeNull();
    await expect(fs.readBytes('auth.s3mb')).rejects.toBeInstanceOf(TransformError);
  });
});

describe('Spatial GeoJSON ROI & OBB intersection filter', () => {
  test('filters points and ENU OBBs accurately against GeoJSON Polygon & BBOX', () => {
    const roi = parseRoiGeoJson({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [116.45, 39.90],
            [116.47, 39.90],
            [116.47, 39.92],
            [116.45, 39.92],
            [116.45, 39.90],
          ],
        ],
      },
    });

    expect(pointInRoi(116.458, 39.912, roi)).toBe(true);
    expect(pointInRoi(116.40, 39.912, roi)).toBe(false);

    const rootTransform = eastNorthUpToFixedFrame(116.458, 39.912, 0);
    const insideTile = obbFromMinMax([-100, -100, 0], [100, 100, 50]);
    const farOutsideTile = obbFromMinMax([5000, 5000, 0], [5100, 5100, 50]);

    expect(obbIntersectsRoi(insideTile, rootTransform, roi)).toBe(true);
    expect(obbIntersectsRoi(farOutsideTile, rootTransform, roi)).toBe(false);
  });
});
