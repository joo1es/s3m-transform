import { describe, expect, test } from 'bun:test';
import { MemoryTileFS } from '../../packages/core/src/fs/index.ts';
import { inspectS3mDataset } from '../../packages/core/src/inspect/index.ts';

describe('Pre-flight S3M dataset inspector', () => {
  test('inspects standard WGS84 CBD-like .scp metadata cleanly', async () => {
    const fs = new MemoryTileFS();
    await fs.writeText(
      'cbd.scp',
      JSON.stringify({
        asset: 'SuperMap',
        crs: 'epsg:4326',
        dataType: 'BIM',
        version: 3.0,
        lodType: 'Replace',
        position: { units: 'Degree', x: 116.4581, y: 39.9123, z: 0 },
        geoBounds: { left: 116.44, right: 116.47, bottom: 39.90, top: 39.92 },
        heightRange: { min: 3.8, max: 335.5 },
        tiles: [{ url: './Tile_0/Tile_0.s3mb' }],
      }),
    );

    const report = await inspectS3mDataset(fs, 'cbd.scp');
    expect(report.version).toBe(3.0);
    expect(report.dataType).toBe('BIM');
    expect(report.lodType).toBe('REPLACE');
    expect(report.anchor.lon).toBeCloseTo(116.4581, 4);
    expect(report.anchor.lat).toBeCloseTo(39.9123, 4);
    expect(report.rootTiles).toEqual(['Tile_0/Tile_0.s3mb']);
    expect(report.warnings.length).toBe(0);
  });

  test('emits E3001 warning for local planar meter datasets (epsg:0)', async () => {
    const fs = new MemoryTileFS();
    await fs.writeText(
      'sculpture.scp',
      JSON.stringify({
        crs: 'epsg:0',
        dataType: '3DGaussianSplatting',
        version: 3.01,
        position: { unit: 'Meter', point3D: { x: -2.5, y: 5.5, z: 678.9 } },
        tiles: [{ url: './root.s3mb' }],
      }),
    );

    const report = await inspectS3mDataset(fs, 'sculpture.scp');
    expect(report.spatialRef.isGeographic).toBe(false);
    expect(report.warnings.some((w) => w.code === 'E3001')).toBe(true);
  });

  test('emits E3004 warning and falls back to geoBounds center when position deviates > 0.5°', async () => {
    const fs = new MemoryTileFS();
    await fs.writeText(
      'comModel.scp',
      JSON.stringify({
        crs: 'epsg:4326',
        version: 2.0,
        position: { units: 'Degree', x: 119.0, y: 41.0, z: 0 },
        geoBounds: { left: 114.0, right: 114.2, bottom: 36.0, top: 36.2 },
        tiles: [{ url: './root.s3mb' }],
      }),
    );

    const report = await inspectS3mDataset(fs, 'comModel.scp');
    expect(report.warnings.some((w) => w.code === 'E3004')).toBe(true);
    expect(report.anchor.lon).toBeCloseTo(114.1, 4);
    expect(report.anchor.lat).toBeCloseTo(36.1, 4);
  });
});
