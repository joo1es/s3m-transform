import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  convertS3mTo3dTiles,
  ecefToGeodetic,
  obbCorners,
  readGlbDocument,
  type ObbBox,
} from '../../packages/core/src/index.ts';
import { NodeTileFS } from '../../packages/cli/src/nodeFs.ts';
import { SharpImageCodec } from '../../packages/cli/src/nodeCodec.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const CBD_V3_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/CBD');
const CBD_V1_DIR = path.resolve(REPO_ROOT, '../s3m-spec/S3M_SDK/S3M_JS/data/CBD');

describe('Real-world CBD v3.0 & CBD v1.0 E2E conversion to 3D Tiles 1.1', () => {
  test('converts CBD v3.0 (7 tiles, 2-component TextureCoordMatrix + dual-texture baked shadows)', async () => {
    const outDir = path.join(REPO_ROOT, 'out-cbd-v3');
    const inputFs = new NodeTileFS(CBD_V3_DIR);
    const outputFs = new NodeTileFS(outDir);
    const codec = new SharpImageCodec();

    const summary = await convertS3mTo3dTiles({
      inputFs,
      outputFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
      bakeMode: 'auto',
      locale: 'zh-CN',
    });

    expect(summary.tilesConverted).toBe(7);
    expect(summary.tilesMissing.length).toBe(0);
    expect(summary.totalTriangles).toBeGreaterThan(15000);
    expect(summary.totalSubAtlasSplits).toBeGreaterThan(0);
    expect(summary.uniqueSmIds.length).toBeGreaterThan(0);

    // Verify root ECEF transform lands on Beijing CBD (< 1mm deviation)
    const tx = summary.rootTransform[12];
    const ty = summary.rootTransform[13];
    const tz = summary.rootTransform[14];
    const [lon, lat, h] = ecefToGeodetic(tx, ty, tz);
    expect(lon).toBeCloseTo(116.4581104772965, 6);
    expect(lat).toBeCloseTo(39.91229850123048, 6);
    expect(Math.abs(h)).toBeLessThan(0.001);

    // Verify OGC 3D Tiles 1.1 tileset.json invariants: parent encloses child & monotonic GE
    const tilesetText = await outputFs.readText('tileset.json');
    expect(tilesetText).not.toBeNull();
    const tileset = JSON.parse(tilesetText!);
    expect(tileset.asset.version).toBe('1.1');
    expect(tileset.root.refine).toBe('REPLACE');

    let glbChecked = 0;
    let occlusionMaterialsFound = 0;
    const verifyNode = async (node: typeof summary.tileset.root): Promise<void> => {
      if (node.content?.uri) {
        const glbBytes = await outputFs.readBytes(node.content.uri);
        expect(glbBytes).not.toBeNull();
        const doc = await readGlbDocument(glbBytes!);
        glbChecked++;
        for (const mat of doc.getRoot().listMaterials()) {
          if (mat.getOcclusionTexture()) occlusionMaterialsFound++;
        }
      }
      if (!node.children || node.children.length === 0) {
        expect(node.geometricError).toBe(0);
      } else {
        const pBox = node.boundingVolume.box as unknown as ObbBox;
        const [pcx, pcy, pcz, phx, , , , phy, , , , phz] = pBox;
        for (const child of node.children) {
          expect(node.geometricError).toBeGreaterThanOrEqual(child.geometricError);
          for (const [cx, cy, cz] of obbCorners(child.boundingVolume.box as unknown as ObbBox)) {
            expect(Math.abs(cx - pcx)).toBeLessThanOrEqual(phx + 1e-6);
            expect(Math.abs(cy - pcy)).toBeLessThanOrEqual(phy + 1e-6);
            expect(Math.abs(cz - pcz)).toBeLessThanOrEqual(phz + 1e-6);
          }
          await verifyNode(child);
        }
      }
    };
    await verifyNode(summary.tileset.root);
    expect(glbChecked).toBe(7);
    expect(occlusionMaterialsFound).toBeGreaterThan(0);
  });

  test('converts CBD v1.0 (classic non-atlas dual-texture baked shadows)', async () => {
    const outDir = path.join(REPO_ROOT, 'out-cbd-v1');
    const inputFs = new NodeTileFS(CBD_V1_DIR);
    const outputFs = new NodeTileFS(outDir);
    const codec = new SharpImageCodec();

    const summary = await convertS3mTo3dTiles({
      inputFs,
      outputFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
      bakeMode: 'auto',
      locale: 'en-US',
    });

    expect(summary.tilesConverted).toBeGreaterThanOrEqual(1);
    expect(summary.totalTriangles).toBeGreaterThan(1000);
    const tilesetText = await outputFs.readText('tileset.json');
    expect(tilesetText).not.toBeNull();
  });
});
