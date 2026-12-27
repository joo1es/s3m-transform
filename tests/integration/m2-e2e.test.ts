import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  Archive3tzTileFS,
  MemoryTileFS,
  convertS3mTo3dTiles,
  ecefToGeodetic,
  read3tzArchive,
  readGlbDocument,
  type DiagnosticRecord,
} from '../../packages/core/src/index.ts';
import { NodeTileFS } from '../../packages/cli/src/nodeFs.ts';
import { SharpImageCodec } from '../../packages/cli/src/nodeCodec.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const CBD_V3_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/CBD');
const COM_MODEL_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/comModel');

describe('M2 real-world E2E: comModel GPU instancing, MeshOpt .3tz, alpha MASK, height-offset, subtree split', () => {
  test('converts comModel with EXT_mesh_gpu_instancing and E3004 anchor auto-correction', async () => {
    const outDir = path.join(REPO_ROOT, 'out-commodel');
    const summary = await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(COM_MODEL_DIR),
      outputFs: new NodeTileFS(outDir),
      configPath: 'comModel.scp',
      imageCodec: new SharpImageCodec(),
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
      locale: 'zh-CN',
    });

    expect(summary.tilesConverted).toBe(5);
    expect(summary.tilesMissing.length).toBe(0);
    expect(summary.totalInstancedMeshes).toBeGreaterThan(100);
    expect(summary.totalInstances).toBeGreaterThan(500);
    expect(summary.warnings.some((w) => w.code === 'E3004')).toBe(true);

    // Verify leaf GLB declares EXT_mesh_gpu_instancing
    const outFs = new NodeTileFS(outDir);
    const leafGlb = await outFs.readBytes('tiles/Tile_-166159_525382_0000/Tile_-166159_525382_0000_0000_0000.glb');
    expect(leafGlb).not.toBeNull();
    const doc = await readGlbDocument(leafGlb!);
    const extNames = doc.getRoot().listExtensionsUsed().map((e) => e.extensionName);
    expect(extNames).toContain('EXT_mesh_gpu_instancing');
  });

  test('packs CBD v3.0 with MeshOpt compression + height-offset + alpha MASK into single .3tz archive', async () => {
    const archiveFs = new Archive3tzTileFS();
    const summary = await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(CBD_V3_DIR),
      outputFs: archiveFs,
      configPath: 'cbd.scp',
      imageCodec: new SharpImageCodec(),
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'webp',
      meshCompression: 'meshopt',
      heightOffset: 10,
      locale: 'en-US',
    });

    expect(summary.tilesConverted).toBe(7);

    // Verify --height-offset +10m reflected accurately in ECEF root transform
    const [, , h] = ecefToGeodetic(
      summary.rootTransform[12],
      summary.rootTransform[13],
      summary.rootTransform[14],
    );
    expect(h).toBeCloseTo(10, 3);

    // Verify .3tz archive integrity & @3dtilesIndex1@ index
    const archiveBytes = archiveFs.finalize();
    const parsed3tz = read3tzArchive(archiveBytes);
    expect(parsed3tz.indexEntries).toBe(8); // tileset.json + 7 GLBs
    expect(parsed3tz.files.has('tileset.json')).toBe(true);

    // Verify leaf GLB uses EXT_meshopt_compression AND preserves MASK alpha cutouts for railings
    const leafBytes = parsed3tz.files.get('tiles/Tile_-14624_42667_0000/Tile_-14624_42667_0000_-0001_0000.glb');
    expect(leafBytes).not.toBeNull();
    const doc = await readGlbDocument(leafBytes!);
    const extNames = doc.getRoot().listExtensionsUsed().map((e) => e.extensionName);
    expect(extNames).toContain('EXT_meshopt_compression');

    // Check across all 3 leaves that at least one MASK cutout material exists (railings/grates!)
    let maskMaterials = 0;
    for (const [k, bytes] of parsed3tz.files.entries()) {
      if (!k.endsWith('.glb')) continue;
      const d = await readGlbDocument(bytes);
      for (const m of d.getRoot().listMaterials()) {
        if (m.getAlphaMode() === 'MASK') maskMaterials++;
      }
    }
    expect(maskMaterials).toBeGreaterThan(0);
  });

  test('splits external subtree tileset.json when node count exceeds maxTilesPerTileset and emits E4002 on missing toktx', async () => {
    const outFs = new MemoryTileFS();
    const codecWarnings: DiagnosticRecord[] = [];
    const codec = new SharpImageCodec({
      toktxBin: 'nonexistent-toktx-binary-for-test',
      locale: 'zh-CN',
      onWarning: (d) => codecWarnings.push(d),
    });

    const summary = await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(CBD_V3_DIR),
      outputFs: outFs,
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate: (d) => new Uint8Array(inflateSync(d)),
      textureFormat: 'ktx2-uastc',
      maxTilesPerTileset: 2,
      locale: 'zh-CN',
    });

    expect(summary.externalSubtreesWritten).toBeGreaterThanOrEqual(1);
    expect(await outFs.exists('subtrees/subtree_0.json')).toBe(true);
    expect(codecWarnings.some((w) => w.code === 'E4002')).toBe(true);
  });
});
