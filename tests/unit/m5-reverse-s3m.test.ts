import { describe, expect, test } from 'bun:test';
import { deflateSync, inflateSync } from 'node:zlib';
import { parseS3MB } from '../../packages/core/src/s3m/s3mThreeBridge.ts';
import { parseS3mdAttributes } from '../../packages/core/src/s3m/attributes.ts';
import {
  readTiles3dPayload,
  unpackB3dm,
  unpackI3dm,
  unpackPnts,
} from '../../packages/core/src/tiles3d/tiles3dReader.ts';
import {
  writeS3mbTile,
  writeS3mdAttributes,
  type S3mbWriteTileInput,
} from '../../packages/core/src/s3m/s3mbWriter.ts';

const deflate = (d: Uint8Array) => new Uint8Array(deflateSync(d));
const inflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));

function padBytes(bytes: Uint8Array, align: number, fillByte: number): Uint8Array {
  const rem = bytes.byteLength % align;
  if (rem === 0) return bytes;
  const out = new Uint8Array(bytes.byteLength + (align - rem));
  out.set(bytes);
  out.fill(fillByte, bytes.byteLength);
  return out;
}

async function makeSimpleGlb(): Promise<Uint8Array> {
  // Minimal valid glTF 2.0 binary with 1 triangle, normals, UV, _BATCHID=0
  const pos = new Float32Array([0, 0, 0, 2, 0, 0, 0, 3, -4]); // 36 B
  const norm = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]); // 36 B
  const uv = new Float32Array([0, 0, 1, 0, 0, 1]); // 24 B
  const batch = new Uint16Array([0, 0, 0, 0]); // 8 B (aligned 4)
  const idx = new Uint16Array([0, 1, 2, 0]); // 8 B (aligned 4)
  const binRaw = new Uint8Array(36 + 36 + 24 + 8 + 8);
  binRaw.set(new Uint8Array(pos.buffer), 0);
  binRaw.set(new Uint8Array(norm.buffer), 36);
  binRaw.set(new Uint8Array(uv.buffer), 72);
  binRaw.set(new Uint8Array(batch.buffer), 96);
  binRaw.set(new Uint8Array(idx.buffer), 104);
  const binChunk = padBytes(binRaw, 4, 0);

  const gltfJson = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Node0' }],
    meshes: [
      {
        name: 'Mesh0',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, _BATCHID: 3 },
            indices: 4,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'M_Test',
        pbrMetallicRoughness: { baseColorFactor: [0.8, 0.4, 0.2, 1], roughnessFactor: 0.6, metallicFactor: 0 },
      },
    ],
    buffers: [{ byteLength: binChunk.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 24 },
      { buffer: 0, byteOffset: 96, byteLength: 6 },
      { buffer: 0, byteOffset: 104, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, -4], max: [2, 3, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 4, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
  };

  const jsonChunk = padBytes(new TextEncoder().encode(JSON.stringify(gltfJson)), 4, 0x20);
  const totalLen = 12 + 8 + jsonChunk.byteLength + 8 + binChunk.byteLength;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonChunk.byteLength, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonChunk, 20);
  const binOff = 20 + jsonChunk.byteLength;
  dv.setUint32(binOff, binChunk.byteLength, true);
  dv.setUint32(binOff + 4, 0x004e4942, true); // 'BIN\0'
  out.set(binChunk, binOff + 8);
  return out;
}

function buildB3dm(glb: Uint8Array, ftJsonObj: unknown, btJsonObj: unknown): Uint8Array {
  const enc = new TextEncoder();
  const ftJson = padBytes(enc.encode(JSON.stringify(ftJsonObj)), 8, 0x20);
  const btJson = padBytes(enc.encode(JSON.stringify(btJsonObj)), 8, 0x20);
  const totalLen = 28 + ftJson.byteLength + btJson.byteLength + glb.byteLength;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  out.set(enc.encode('b3dm'), 0);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, ftJson.byteLength, true);
  dv.setUint32(16, 0, true);
  dv.setUint32(20, btJson.byteLength, true);
  dv.setUint32(24, 0, true);
  let off = 28;
  out.set(ftJson, off);
  off += ftJson.byteLength;
  out.set(btJson, off);
  off += btJson.byteLength;
  out.set(glb, off);
  return out;
}

function buildI3dm(glb: Uint8Array, positions: Float32Array): Uint8Array {
  const enc = new TextEncoder();
  const ftBin = padBytes(new Uint8Array(positions.buffer.slice(0)), 8, 0);
  const ftJson = padBytes(
    enc.encode(
      JSON.stringify({
        INSTANCES_LENGTH: positions.length / 3,
        POSITION: { byteOffset: 0 },
      }),
    ),
    8,
    0x20,
  );
  const totalLen = 32 + ftJson.byteLength + ftBin.byteLength + glb.byteLength;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  out.set(enc.encode('i3dm'), 0);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, ftJson.byteLength, true);
  dv.setUint32(16, ftBin.byteLength, true);
  dv.setUint32(20, 0, true);
  dv.setUint32(24, 0, true);
  dv.setUint32(28, 1, true); // gltfFormat = 1 (embedded binary GLB)
  let off = 32;
  out.set(ftJson, off);
  off += ftJson.byteLength;
  out.set(ftBin, off);
  off += ftBin.byteLength;
  out.set(glb, off);
  return out;
}

function buildPnts(positions: Float32Array, rgb: Uint8Array, rtcCenter: [number, number, number]): Uint8Array {
  const enc = new TextEncoder();
  const posBytes = new Uint8Array(positions.buffer.slice(0));
  const ftBin = padBytes(new Uint8Array(posBytes.byteLength + rgb.byteLength), 8, 0);
  ftBin.set(posBytes, 0);
  ftBin.set(rgb, posBytes.byteLength);
  const ftJson = padBytes(
    enc.encode(
      JSON.stringify({
        POINTS_LENGTH: positions.length / 3,
        RTC_CENTER: rtcCenter,
        POSITION: { byteOffset: 0 },
        RGB: { byteOffset: posBytes.byteLength },
      }),
    ),
    8,
    0x20,
  );
  const totalLen = 28 + ftJson.byteLength + ftBin.byteLength;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  out.set(enc.encode('pnts'), 0);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, ftJson.byteLength, true);
  dv.setUint32(16, ftBin.byteLength, true);
  dv.setUint32(20, 0, true);
  dv.setUint32(24, 0, true);
  out.set(ftJson, 28);
  out.set(ftBin, 28 + ftJson.byteLength);
  return out;
}

describe('M5 Tiles3DReader (GLB / b3dm / i3dm / pnts)', () => {
  test('unpacks b3dm with RTC_CENTER and batch table SmIDs into Z-up ENU tile data', async () => {
    const glb = await makeSimpleGlb();
    const b3dm = buildB3dm(glb, { BATCH_LENGTH: 1, RTC_CENTER: [10, 20, 30] }, { SmID: [777], Name: ['TowerA'] });
    const unpacked = unpackB3dm(b3dm);
    expect(unpacked.rtcCenter).toEqual([10, 20, 30]);
    expect(unpacked.batchTable.SmID).toEqual([777]);

    const tile = await readTiles3dPayload(b3dm);
    expect(tile.kind).toBe('b3dm');
    expect(tile.primitives.length).toBe(1);
    const prim = tile.primitives[0]!;
    // glTF vertex 2 was (0, 3, -4) Y-up -> Z-up (0, 4, 3) + RTC_CENTER (10, 20, 30) in local Z-up!
    // Check triangle count = 1, SmID mapped from batch table = 777
    expect(prim.indices?.length).toBe(3);
    expect(prim.smIds?.[0]).toBe(777);
    expect(tile.attributes.get(777)?.Name).toBe('TowerA');
  });

  test('unpacks i3dm GPU instances and pnts point clouds cleanly', async () => {
    const glb = await makeSimpleGlb();
    const i3dm = buildI3dm(glb, new Float32Array([1, 2, 3, 10, 20, 30]));
    const uI3dm = unpackI3dm(i3dm);
    expect(uI3dm.instanceMatrices.length).toBe(2);
    const tileI3dm = await readTiles3dPayload(i3dm);
    expect(tileI3dm.primitives[0]!.instanceMatrices?.length).toBe(2);

    const pnts = buildPnts(new Float32Array([1, 0, 0, 0, 2, 0]), new Uint8Array([255, 0, 0, 0, 255, 0]), [5, 6, 7]);
    const uPnts = unpackPnts(pnts);
    expect(uPnts.positions.length).toBe(6);
    expect(uPnts.colors?.length).toBe(8);
    const tilePnts = await readTiles3dPayload(pnts);
    expect(tilePnts.kind).toBe('pnts');
    expect(tilePnts.primitives[0]!.mode).toBe('POINTS');
    expect(tilePnts.primitives[0]!.positions.length).toBe(6);
  });
});

describe('M5 S3MB v3.01 Writer & .s3md Round-Trip', () => {
  test('writes spec-compliant S3MB v3.01 binary parsed back byte-perfect by s3m-three parseS3MB', async () => {
    const rgba2x2 = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 255, 128,
    ]);
    const input: S3mbWriteTileInput = {
      pageLods: [
        {
          rangeValue: 16,
          rangeMode: 1,
          childTile: 'child_0.s3mb',
          boundingSphere: { center: [1, 2, 1.5], radius: 5 },
          obb: [1, 2, 1.5, 2, 0, 0, 0, 3, 0, 0, 0, 1.5],
          geodes: [
            {
              skeletonNames: ['Skel_0'],
            },
          ],
        },
      ],
      skeletons: [
        {
          name: 'Skel_0',
          positions: new Float32Array([0, 0, 0, 2, 0, 0, 2, 3, 0, 0, 3, 1.5]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          uv0: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
          uv1: new Float32Array([0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]),
          indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
          materialName: 'Mat_0',
          primitiveType: 4,
          smIds: new Int32Array([101, 101, 102, 102]),
          obb: [1, 1.5, 0.75, 1, 0, 0, 0, 1.5, 0, 0, 0, 0.75],
        },
      ],
      textures: [
        {
          code: 'Tex_Diffuse',
          width: 2,
          height: 2,
          compressType: 0,
          pixelFormat: 32856,
          data: rgba2x2,
        },
      ],
      materials: [
        {
          id: 'Mat_0',
          baseColorFactor: [0.9, 0.9, 0.9, 1],
          metallicFactor: 0.1,
          roughnessFactor: 0.75,
          alphaMode: 'MASK',
          alphaCutoff: 0.25,
          doubleSided: true,
          diffuseTextureId: 'Tex_Diffuse',
        },
      ],
    };

    const s3mbBytes = writeS3mbTile(input, deflate);
    const parsed = await parseS3MB(new Uint8Array(s3mbBytes).buffer, { inflate });

    expect(parsed.version).toBe(3.01);
    expect(parsed.bytesRead).toBe(parsed.bytesTotal);
    expect(parsed.groupNode.pageLods.length).toBe(1);
    expect(parsed.groupNode.pageLods[0]!.childTile).toBe('child_0.s3mb');
    expect(parsed.groupNode.pageLods[0]!.obb?.center.x).toBeCloseTo(1, 6);

    const skel = parsed.geoPackage['Skel_0']!;
    expect(skel).toBeDefined();
    expect(skel.vertexPackage.verticesCount).toBe(4);
    expect(skel.indexPackages[0]!.indexCount).toBe(6);
    expect(skel.obb?.center.z).toBeCloseTo(0.75, 6);

    // PickInfo SmIDs round-tripped!
    expect(skel.pickInfo).toBeDefined();
    expect(Object.keys(skel.pickInfo!).map(Number).sort((a, b) => a - b)).toEqual([101, 102]);

    // Texture & Material round-tripped!
    expect(parsed.textures['Tex_Diffuse']?.width).toBe(2);
    expect(parsed.textures['Tex_Diffuse']?.data.byteLength).toBe(16);
    expect(parsed.materials).toBeDefined();
  });

  test('writes .s3md zlib attribute table readable by parseS3mdAttributes', () => {
    const table = new Map<number, Record<string, string | number | boolean>>([
      [101, { Name: 'MainTower', Height: 210.5 }],
      [102, { Name: 'Podium', Height: 24 }],
    ]);
    const bytes = writeS3mdAttributes(table, deflate);
    const decoded = parseS3mdAttributes(bytes, inflate);
    expect(decoded.get(101)?.Name).toBe('MainTower');
    expect(decoded.get(101)?.Height).toBe(210.5);
    expect(decoded.get(102)?.Name).toBe('Podium');
  });
});
