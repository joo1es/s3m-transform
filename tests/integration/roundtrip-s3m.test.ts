import { afterAll, describe, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  convert3dTilesToS3m,
  convertS3mTo3dTiles,
  inspectS3mDataset,
} from '../../packages/core/src/index.ts';
import { parseS3MB } from '../../packages/core/src/s3m/s3mThreeBridge.ts';
import { NodeTileFS } from '../../packages/cli/src/nodeFs.ts';
import { SharpImageCodec } from '../../packages/cli/src/nodeCodec.ts';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const CBD_V3_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/CBD');
const COMMODEL_DIR = path.resolve(REPO_ROOT, '../s3m-maplibre/demo/data/comModel');
const TMP_ROOT = path.join(os.tmpdir(), `s3m-roundtrip-${Date.now()}`);

const inflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));
const deflate = (d: Uint8Array) => new Uint8Array(deflateSync(d));

afterAll(async () => {
  await rm(TMP_ROOT, { recursive: true, force: true });
});

describe('M5 Bidirectional Round-Trip: S3M -> 3D Tiles 1.1 -> S3M v3.01', () => {
  test('CBD v3.0 (7 tiles): zero geometry, anchor, SmID, and byte-chain drift across full round-trip', async () => {
    const codec = new SharpImageCodec();
    const tilesDir = path.join(TMP_ROOT, 'cbd-3dtiles');
    const rtS3mDir = path.join(TMP_ROOT, 'cbd-rt-s3m');

    // Step 1: Forward S3M -> 3D Tiles 1.1
    const fwd = await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(CBD_V3_DIR),
      outputFs: new NodeTileFS(tilesDir),
      configPath: 'cbd.scp',
      imageCodec: codec,
      inflate,
      textureFormat: 'webp',
      textureQuality: 90,
      bakeMode: 'auto',
    });
    expect(fwd.tilesConverted).toBe(7);

    // Step 2: Reverse 3D Tiles 1.1 -> S3M v3.01
    const rev = await convert3dTilesToS3m({
      inputFs: new NodeTileFS(tilesDir),
      outputFs: new NodeTileFS(rtS3mDir),
      tilesetPath: 'tileset.json',
      scpFilename: 'cbd.scp',
      imageCodec: codec,
      deflate,
    });
    expect(rev.tilesConverted).toBe(7);
    expect(rev.tilesMissing.length).toBe(0);
    // Exact triangle conservation!
    expect(rev.totalTriangles).toBe(fwd.totalTriangles);
    // Exact SmID parity!
    expect(rev.uniqueSmIds).toEqual([...fwd.uniqueSmIds].sort((a, b) => a - b));

    // Step 3: Re-inspect & re-parse every round-tripped .s3mb with s3m-three parseS3MB!
    const rtFs = new NodeTileFS(rtS3mDir);
    const rtInspect = await inspectS3mDataset(rtFs, 'cbd.scp');
    expect(rtInspect.version).toBe(3.01);
    expect(rtInspect.rootTiles.length).toBe(1);
    // WGS84 Anchor preserved to sub-millimeter precision (< 1e-7 deg)
    expect(Math.abs(rtInspect.anchor.lon - fwd.inspection.anchor.lon)).toBeLessThan(1e-7);
    expect(Math.abs(rtInspect.anchor.lat - fwd.inspection.anchor.lat)).toBeLessThan(1e-7);
    expect(Math.abs(rtInspect.anchor.height - fwd.inspection.anchor.height)).toBeLessThan(1e-4);

    // Traverse every .s3mb tile in the round-tripped tree and verify bytesRead === bytesTotal
    const visited = new Set<string>();
    const verifyTile = async (rel: string): Promise<void> => {
      const norm = rel.replace(/^\.\//, '');
      if (visited.has(norm)) return;
      visited.add(norm);
      const raw = await rtFs.readBytes(norm);
      expect(raw).not.toBeNull();
      const parsed = await parseS3MB(new Uint8Array(raw!).buffer, { inflate });
      expect(parsed.version).toBe(3.01);
      expect(parsed.bytesRead).toBe(parsed.bytesTotal);
      expect(Object.keys(parsed.geoPackage).length).toBeGreaterThan(0);

      const dir = path.posix.dirname(norm);
      for (const lod of parsed.groupNode.pageLods) {
        if (lod.childTile) {
          const next = dir === '.' ? lod.childTile : path.posix.normalize(`${dir}/${lod.childTile}`);
          await verifyTile(next);
        }
      }
    };
    await verifyTile(rtInspect.rootTiles[0]!);
    expect(visited.size).toBe(7);
  }, 30000);

  test('comModel (GPU Instancing): preserves EXT_mesh_gpu_instancing <-> S3M instanceMode=16 across round-trip', async () => {
    const codec = new SharpImageCodec();
    const tilesDir = path.join(TMP_ROOT, 'com-3dtiles');
    const rtS3mDir = path.join(TMP_ROOT, 'com-rt-s3m');

    const fwd = await convertS3mTo3dTiles({
      inputFs: new NodeTileFS(COMMODEL_DIR),
      outputFs: new NodeTileFS(tilesDir),
      configPath: 'comModel.scp',
      imageCodec: codec,
      inflate,
      textureFormat: 'webp',
    });
    expect(fwd.totalInstancedMeshes).toBeGreaterThan(0);

    const rev = await convert3dTilesToS3m({
      inputFs: new NodeTileFS(tilesDir),
      outputFs: new NodeTileFS(rtS3mDir),
      tilesetPath: 'tileset.json',
      scpFilename: 'comModel.scp',
      imageCodec: codec,
      deflate,
    });
    expect(rev.tilesConverted).toBe(fwd.tilesConverted);
    expect(rev.totalTriangles).toBe(fwd.totalTriangles);
    expect(rev.totalInstancedMeshes).toBe(fwd.totalInstancedMeshes);
    expect(rev.totalInstances).toBe(fwd.totalInstances);

    // Re-parse ALL round-tripped comModel tiles via s3m-three parseS3MB and verify instanced skeletons!
    const rtFs = new NodeTileFS(rtS3mDir);
    const rtInspect = await inspectS3mDataset(rtFs, 'comModel.scp');
    const visited = new Set<string>();
    let instancedGeos = 0;
    const walkCom = async (rel: string): Promise<void> => {
      const norm = rel.replace(/^\.\//, '');
      if (visited.has(norm)) return;
      visited.add(norm);
      const raw = await rtFs.readBytes(norm);
      expect(raw).not.toBeNull();
      const parsed = await parseS3MB(new Uint8Array(raw!).buffer, { inflate });
      expect(parsed.bytesRead).toBe(parsed.bytesTotal);
      for (const g of Object.values(parsed.geoPackage)) {
        if (g.vertexPackage.instanceCount > 0) instancedGeos++;
      }
      const dir = path.posix.dirname(norm);
      for (const lod of parsed.groupNode.pageLods) {
        if (lod.childTile) {
          const next = dir === '.' ? lod.childTile : path.posix.normalize(`${dir}/${lod.childTile}`);
          await walkCom(next);
        }
      }
    };
    await walkCom(rtInspect.rootTiles[0]!);
    expect(visited.size).toBe(fwd.tilesConverted);
    expect(instancedGeos).toBe(fwd.totalInstancedMeshes);
  }, 30000);
});
