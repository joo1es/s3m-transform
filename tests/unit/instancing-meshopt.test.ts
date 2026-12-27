import { describe, expect, test } from 'bun:test';
import {
  composeMat4Trs,
  cropRawImage,
  decomposeMat4Trs,
  s3mRowMajor3x4ToMat4,
  type EncodedImage,
  type ImageCodec,
  type RawImage,
} from '../../packages/core/src/index.ts';
import { convertS3mTileToGlb, readGlbDocument } from '../../packages/core/src/tiles3d/glbWriter.ts';
import type { ParsedTile } from '../../packages/core/src/s3m/s3mThreeBridge.ts';

function createStubCodec(onEncode?: (img: RawImage) => void): ImageCodec {
  return {
    async decodeEncoded(): Promise<RawImage> {
      return { width: 2, height: 2, rgba: new Uint8Array(16).fill(255), hasAlpha: false };
    },
    crop(src, x, y, w, h) {
      return cropRawImage(src, x, y, w, h);
    },
    async encode(img): Promise<EncodedImage> {
      onEncode?.(img);
      return { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, img.width & 0xff, img.height & 0xff]), mimeType: 'image/png' };
    },
  };
}

describe('TRS matrix decomposition & S3M 3x4 instance conversion', () => {
  test('round-trips arbitrary TRS (translation + rotation + non-uniform scale + mirror)', () => {
    const angle = Math.PI / 3;
    const q: [number, number, number, number] = [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
    const m = composeMat4Trs({ translation: [12.5, -34.2, 56.7], rotation: q, scale: [2, 3, 4] });
    const back = decomposeMat4Trs(m);
    expect(back.translation[0]).toBeCloseTo(12.5, 5);
    expect(back.translation[1]).toBeCloseTo(-34.2, 5);
    expect(back.translation[2]).toBeCloseTo(56.7, 5);
    expect(back.scale[0]).toBeCloseTo(2, 5);
    expect(back.scale[1]).toBeCloseTo(3, 5);
    expect(back.scale[2]).toBeCloseTo(4, 5);

    // Recompose and verify matrix equality
    const recomposed = composeMat4Trs(back);
    for (let i = 0; i < 16; i++) {
      expect(recomposed[i]).toBeCloseTo(m[i]!, 5);
    }

    // Negative determinant reflection
    const mirrored = composeMat4Trs({ translation: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [-2, 3, 4] });
    const mBack = decomposeMat4Trs(mirrored);
    const mRecomp = composeMat4Trs(mBack);
    for (let i = 0; i < 16; i++) {
      expect(mRecomp[i]).toBeCloseTo(mirrored[i]!, 5);
    }
  });

  test('converts S3M row-major 3x4 instance floats into column-major Mat4', () => {
    const rowMajor = [
      1, 0, 0, 10,
      0, 2, 0, 20,
      0, 0, 3, 30,
    ];
    const mat4 = s3mRowMajor3x4ToMat4(rowMajor, 0);
    expect(mat4[12]).toBe(10);
    expect(mat4[13]).toBe(20);
    expect(mat4[14]).toBe(30);
    expect(mat4[5]).toBe(2);
    expect(mat4[10]).toBe(3);
  });
});

describe('EXT_mesh_gpu_instancing, MeshOpt compression, and bake-diffuse mode', () => {
  function makeInstancedTile(): ParsedTile {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const idx = new Uint16Array([0, 1, 2]);
    // 3 instances (mode 17: 12 floats 3x4 row-major + 5 floats color/pad)
    const inst = new Float32Array(3 * 17);
    const translations = [[10, 0, 0], [0, 20, 0], [0, 0, 30]];
    for (let i = 0; i < 3; i++) {
      const o = i * 17;
      inst[o + 0] = 1; inst[o + 3] = translations[i]![0]!;
      inst[o + 5] = 1; inst[o + 7] = translations[i]![1]!;
      inst[o + 10] = 1; inst[o + 11] = translations[i]![2]!;
      inst[o + 12] = 1; inst[o + 13] = 1; inst[o + 14] = 1; inst[o + 15] = 1;
    }

    return {
      version: 1.0,
      compressedType: 0,
      options: 0,
      groupNode: {
        pageLods: [{
          rangeValue: 0,
          rangeMode: 1,
          boundingSphere: { center: { x: 5, y: 10, z: 15 }, radius: 40 },
          childTile: '',
          geodes: [{ matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], skeletonNames: ['beam'] }],
        }],
      },
      geoPackage: {
        beam: {
          name: 'beam',
          vertexPackage: {
            verticesCount: 3,
            vertexAttributes: [
              { semantic: 'position', data: new Uint8Array(pos.buffer), components: 3, stride: 12, offsetInBytes: 0, dtype: 'f32' },
            ],
            attrLocation: { position: 0 },
            instanceCount: 3,
            instanceMode: 17,
            instanceIndex: 0,
            instanceBuffer: new Uint8Array(inst.buffer),
            instanceBatchIds: new Float32Array([101, 102, 103]),
          },
          indexPackages: [{ indexCount: 3, indexType: 0, useIndex: 1, primitiveType: 4, indices: new Uint8Array(idx.buffer), passNames: ['m0'] }],
        },
      },
      textures: {},
      materials: { material: [{ material: { id: 'm0', diffuse: { r: 0.8, g: 0.8, b: 0.8, a: 1 } } }] },
      pickInfo: {},
      bytesRead: 0,
      bytesTotal: 0,
    };
  }

  test('emits EXT_mesh_gpu_instancing with accurate Y-up translations, _FEATURE_ID_0, and full ENU bounds', async () => {
    const res = await convertS3mTileToGlb(makeInstancedTile(), createStubCodec(), { textureFormat: 'png' });
    expect(res.instancedMeshes).toBe(1);
    expect(res.totalInstances).toBe(3);
    expect(res.triangleCount).toBe(3); // 1 tri * 3 instances
    expect(res.smIds).toEqual([101, 102, 103]);
    expect(res.enuBounds).not.toBeNull();
    // ENU max must reach x=11, y=21, z=30
    expect(res.enuBounds![0] + res.enuBounds![3]).toBeCloseTo(11, 3);
    expect(res.enuBounds![1] + res.enuBounds![7]).toBeCloseTo(21, 3);
    expect(res.enuBounds![2] + res.enuBounds![11]).toBeCloseTo(30, 3);

    const doc = await readGlbDocument(res.glb);
    const extNames = doc.getRoot().listExtensionsUsed().map((e) => e.extensionName);
    expect(extNames).toContain('EXT_mesh_gpu_instancing');
  });

  test('supports KHR_mesh_quantization and EXT_meshopt_compression cleanly', async () => {
    const tile = makeInstancedTile();
    const qRes = await convertS3mTileToGlb(tile, createStubCodec(), { meshCompression: 'quantize' });
    const qDoc = await readGlbDocument(qRes.glb);
    expect(qDoc.getRoot().listExtensionsUsed().map((e) => e.extensionName)).toContain('KHR_mesh_quantization');

    const mRes = await convertS3mTileToGlb(tile, createStubCodec(), { meshCompression: 'meshopt' });
    const mDoc = await readGlbDocument(mRes.glb);
    const mExts = mDoc.getRoot().listExtensionsUsed().map((e) => e.extensionName);
    expect(mExts).toContain('EXT_meshopt_compression');
    expect(mExts).toContain('KHR_mesh_quantization');
  });

  test('bakeMode=bake-diffuse multiplies aligned [0,1] bake texture directly into baseColorTexture', async () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
    const idx = new Uint16Array([0, 1, 2]);
    // Base = 200, Bake = 128 (~0.5) -> expected composited ~100
    const baseRgba = new Uint8Array(4 * 4).fill(200);
    for (let i = 3; i < baseRgba.length; i += 4) baseRgba[i] = 255;
    const bakeRgba = new Uint8Array(4 * 4).fill(128);
    for (let i = 3; i < bakeRgba.length; i += 4) bakeRgba[i] = 255;

    let encodedPixelR = -1;
    const tile: ParsedTile = {
      version: 3.0,
      compressedType: 0,
      options: 0,
      groupNode: {
        pageLods: [{
          rangeValue: 0,
          rangeMode: 2,
          boundingSphere: { center: { x: 0.5, y: 0.5, z: 0 }, radius: 1 },
          childTile: '',
          geodes: [{ matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], skeletonNames: ['s'] }],
        }],
      },
      geoPackage: {
        s: {
          name: 's',
          vertexPackage: {
            verticesCount: 3,
            vertexAttributes: [
              { semantic: 'position', data: new Uint8Array(pos.buffer), components: 3, stride: 12, offsetInBytes: 0, dtype: 'f32' },
              { semantic: 'uv', data: new Uint8Array(uv.buffer), components: 2, stride: 8, offsetInBytes: 0, dtype: 'f32' },
              { semantic: 'uv2', data: new Uint8Array(uv.buffer), components: 2, stride: 8, offsetInBytes: 0, dtype: 'f32' },
            ],
            attrLocation: { position: 0, uv: 1, uv2: 2 },
            instanceCount: 0,
            instanceMode: 0,
            instanceIndex: -1,
          },
          indexPackages: [{ indexCount: 3, indexType: 0, useIndex: 1, primitiveType: 4, indices: new Uint8Array(idx.buffer), passNames: ['m'] }],
        },
      },
      textures: {
        t0: { code: 't0', level: 1, width: 2, height: 2, compressType: 0, pixelFormat: 28, data: baseRgba },
        t1: { code: 't1', level: 1, width: 2, height: 2, compressType: 0, pixelFormat: 28, data: bakeRgba },
      },
      materials: {
        material: [{
          material: {
            id: 'm',
            textureunitstates: [{ textureunitstate: { id: 't0' } }, { textureunitstate: { id: 't1' } }],
          },
        }],
      },
      pickInfo: {},
      bytesRead: 0,
      bytesTotal: 0,
    };

    const res = await convertS3mTileToGlb(tile, createStubCodec((img) => { encodedPixelR = img.rgba[0]!; }), {
      bakeMode: 'bake-diffuse',
      textureFormat: 'png',
    });
    expect(encodedPixelR).toBe(100);
    const doc = await readGlbDocument(res.glb);
    expect(doc.getRoot().listMaterials()[0]!.getOcclusionTexture()).toBeNull();
  });
});
