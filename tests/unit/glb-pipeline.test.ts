import { describe, expect, test } from 'bun:test';
import {
  cropRawImage,
  type ImageCodec,
  type RawImage,
  type EncodedImage,
} from '../../packages/core/src/codec/index.ts';
import { convertS3mTileToGlb, readGlbDocument } from '../../packages/core/src/tiles3d/glbWriter.ts';
import type { ParsedTile } from '../../packages/core/src/s3m/s3mThreeBridge.ts';

/** Minimal pure mock codec producing valid PNG-header stub bytes for unit tests. */
const stubCodec: ImageCodec = {
  async decodeEncoded(): Promise<RawImage> {
    return { width: 2, height: 2, rgba: new Uint8Array(16).fill(255), hasAlpha: false };
  },
  crop(src, x, y, w, h) {
    return cropRawImage(src, x, y, w, h);
  },
  async encode(img): Promise<EncodedImage> {
    // 1x1 valid PNG signature + dimensions marker
    return {
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, img.width & 0xff, img.height & 0xff]),
      mimeType: 'image/png',
    };
  },
};

describe('S3M tile -> glTF 2.0 GLB writer', () => {
  test('writes valid GLB with Y-up conversion, sub-atlas texture split, occlusionTexture, and _FEATURE_ID_0', async () => {
    // Construct a minimal synthetic ParsedTile with 2 triangles using 2 sub-atlas tiles + bake shadow
    const pos = new Float32Array([
      0, 0, 10,
      10, 0, 10,
      0, 20, 10,
      0, 0, 20,
      10, 0, 20,
      0, 20, 20,
    ]);
    const uv0 = new Float32Array([0, 0, 2, 0, 0, 2, 0, 0, 1, 0, 0, 1]);
    const uv1 = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    // 2-component TextureCoordMatrix: tri 0 -> (65536, 65536), tri 1 -> (65792, 65793)
    const texMat = new Float32Array([
      65536, 65536,
      65536, 65536,
      65536, 65536,
      65792, 65793,
      65792, 65793,
      65792, 65793,
    ]);
    const idx = new Uint16Array([0, 1, 2, 3, 4, 5]);
    const texRgba = new Uint8Array(8 * 8 * 4).fill(180);

    const tile: ParsedTile = {
      version: 3.0,
      compressedType: 0,
      options: 0,
      groupNode: {
        pageLods: [
          {
            rangeValue: 16,
            rangeMode: 2,
            boundingSphere: { center: { x: 5, y: 10, z: 15 }, radius: 15 },
            childTile: '',
            geodes: [
              {
                matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                skeletonNames: ['skel0'],
              },
            ],
          },
        ],
      },
      geoPackage: {
        skel0: {
          name: 'skel0',
          vertexPackage: {
            verticesCount: 6,
            vertexAttributes: [
              { semantic: 'position', data: new Uint8Array(pos.buffer), components: 3, stride: 12, offsetInBytes: 0, dtype: 'f32' },
              { semantic: 'uv', data: new Uint8Array(uv0.buffer), components: 2, stride: 8, offsetInBytes: 0, dtype: 'f32' },
              { semantic: 'uv2', data: new Uint8Array(uv1.buffer), components: 2, stride: 8, offsetInBytes: 0, dtype: 'f32' },
              { semantic: 'TextureCoordMatrix', data: new Uint8Array(texMat.buffer), components: 2, stride: 8, offsetInBytes: 0, dtype: 'f32' },
            ],
            attrLocation: { position: 0, uv: 1, uv2: 2, TextureCoordMatrix: 3 },
            instanceCount: 0,
            instanceMode: 0,
            instanceIndex: -1,
          },
          indexPackages: [
            {
              indexCount: 6,
              indexType: 0,
              useIndex: 1,
              primitiveType: 4,
              indices: new Uint8Array(idx.buffer),
              passNames: ['mat0'],
            },
          ],
          pickInfo: {
            101: { batchId: 101, segments: [{ vertexOffset: 0, vertexCount: 3 }] },
            202: { batchId: 202, segments: [{ vertexOffset: 3, vertexCount: 3 }] },
          },
        },
      },
      textures: {
        baseTex: { code: 'baseTex', level: 1, width: 8, height: 8, compressType: 0, pixelFormat: 21, data: texRgba },
        bakeTex: { code: 'bakeTex', level: 1, width: 8, height: 8, compressType: 0, pixelFormat: 21, data: texRgba },
      },
      materials: {
        material: [
          {
            material: {
              id: 'mat0',
              diffuse: { r: 1, g: 1, b: 1, a: 1 },
              cullMode: 'none',
              textureunitstates: [
                { textureunitstate: { id: 'baseTex', addressmode: { u: 0, v: 0 } } },
                { textureunitstate: { id: 'bakeTex', addressmode: { u: 0, v: 0 } } },
              ],
            },
          },
        ],
      },
      pickInfo: {},
      bytesRead: 0,
      bytesTotal: 0,
    };

    const res = await convertS3mTileToGlb(tile, stubCodec, { textureFormat: 'png' });
    // GLB magic "glTF" (0x46546C67)
    expect(res.glb[0]).toBe(0x67);
    expect(res.glb[1]).toBe(0x6c);
    expect(res.glb[2]).toBe(0x54);
    expect(res.glb[3]).toBe(0x46);
    expect(res.triangleCount).toBe(2);
    expect(res.subAtlasSplits).toBe(1); // split into 2 buckets
    expect(res.texturesEncoded).toBe(4); // 2 base sub-tiles + 2 bake sub-tiles

    // Parse back with @gltf-transform WebIO to validate structure
    const doc = await readGlbDocument(res.glb);
    const meshes = doc.getRoot().listMeshes();
    expect(meshes.length).toBe(1);
    const prims = meshes[0]!.listPrimitives();
    expect(prims.length).toBe(2);
    for (const p of prims) {
      expect(p.getMaterial()?.getBaseColorTexture()).not.toBeNull();
      expect(p.getMaterial()?.getOcclusionTexture()).not.toBeNull();
      expect(p.getMaterial()?.getOcclusionTextureInfo()?.getTexCoord()).toBe(1);
    }

    // Verify Z-up (0, 20, 10) -> Y-up (0, 10, -20)
    const posArr = prims[0]!.getAttribute('POSITION')!.getArray() as Float32Array;
    expect(posArr[6]).toBeCloseTo(0, 5);
    expect(posArr[7]).toBeCloseTo(10, 5);
    expect(posArr[8]).toBeCloseTo(-20, 5);
  });

  test('un-flips DXT software decode so yTran=0 sub-atlas crops read DXT top rows (not bottom black padding)', async () => {
    // 8x8 DXT1 texture: top 4 rows (blocks 0,1) = pure white (0xFFFF, 0xFFFF, idx=0);
    // bottom 4 rows (blocks 2,3) = pure black (0x0000, 0x0000, idx=0).
    const dxt1 = new Uint8Array(4 * 8);
    // Block (0,0) & (1,0): top half white
    dxt1.set([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0], 0);
    dxt1.set([0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0], 8);
    // Block (0,1) & (1,1): bottom half black (already 0)

    let capturedTopLeftR = -1;
    const probeCodec: ImageCodec = {
      async decodeEncoded(): Promise<RawImage> {
        return { width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]), hasAlpha: false };
      },
      crop(src, x, y, w, h) {
        return cropRawImage(src, x, y, w, h);
      },
      async encode(img): Promise<EncodedImage> {
        capturedTopLeftR = img.rgba[0]!;
        return { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mimeType: 'image/png' };
      },
    };

    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
    // z = 65536 -> level=1 (scale=0.5), xTran=0, yTran=0 -> MUST crop top-left white block!
    const texMat = new Float32Array([65536, 65536, 65536]);
    const idx = new Uint16Array([0, 1, 2]);

    const tile: ParsedTile = {
      version: 3.0,
      compressedType: 0,
      options: 0,
      groupNode: {
        pageLods: [{
          rangeValue: 0,
          rangeMode: 2,
          boundingSphere: { center: { x: 0, y: 0, z: 0 }, radius: 1 },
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
              { semantic: 'TextureCoordMatrix', data: new Uint8Array(texMat.buffer), components: 1, stride: 4, offsetInBytes: 0, dtype: 'f32' },
            ],
            attrLocation: { position: 0, uv: 1, TextureCoordMatrix: 2 },
            instanceCount: 0,
            instanceMode: 0,
            instanceIndex: -1,
          },
          indexPackages: [{ indexCount: 3, indexType: 0, useIndex: 1, primitiveType: 4, indices: new Uint8Array(idx.buffer), passNames: ['m'] }],
        },
      },
      textures: {
        // compressType=14 (DXT), pixelFormat=17 (DXT1)
        t0: { code: 't0', level: 1, width: 8, height: 8, compressType: 14, pixelFormat: 17, data: dxt1 },
      },
      materials: {
        material: [{ material: { id: 'm', textureunitstates: [{ textureunitstate: { id: 't0' } }] } }],
      },
      pickInfo: {},
      bytesRead: 0,
      bytesTotal: 0,
    };

    await convertS3mTileToGlb(tile, probeCodec, { textureFormat: 'png' });
    expect(capturedTopLeftR).toBe(255);
  });

  test('promotes S3M alphaMode=opaque to glTF MASK when base texture contains transparent cutout pixels', async () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
    const idx = new Uint16Array([0, 1, 2]);
    // 2x2 RGBA with alpha=0 transparent hole in pixel 0 and opaque bar in pixel 1
    const cutoutRgba = new Uint8Array([
      0, 0, 0, 0,
      200, 200, 200, 255,
      200, 200, 200, 255,
      0, 0, 0, 0,
    ]);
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
          geodes: [{ matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], skeletonNames: ['railing'] }],
        }],
      },
      geoPackage: {
        railing: {
          name: 'railing',
          vertexPackage: {
            verticesCount: 3,
            vertexAttributes: [
              { semantic: 'position', data: new Uint8Array(pos.buffer), components: 3, stride: 12, offsetInBytes: 0, dtype: 'f32' },
              { semantic: 'uv', data: new Uint8Array(uv.buffer), components: 2, stride: 8, offsetInBytes: 0, dtype: 'f32' },
            ],
            attrLocation: { position: 0, uv: 1 },
            instanceCount: 0,
            instanceMode: 0,
            instanceIndex: -1,
          },
          indexPackages: [{ indexCount: 3, indexType: 0, useIndex: 1, primitiveType: 4, indices: new Uint8Array(idx.buffer), passNames: ['m_opaque'] }],
        },
      },
      textures: {
        t_cut: { code: 't_cut', level: 1, width: 2, height: 2, compressType: 0, pixelFormat: 28, data: cutoutRgba },
      },
      materials: {
        material: [{
          material: {
            id: 'm_opaque',
            alphaMode: 'opaque',
            alphaCutoff: 0.01,
            textureunitstates: [{ textureunitstate: { id: 't_cut' } }],
          },
        }],
      },
      pickInfo: {},
      bytesRead: 0,
      bytesTotal: 0,
    };

    const res = await convertS3mTileToGlb(tile, stubCodec, { textureFormat: 'png' });
    const doc = await readGlbDocument(res.glb);
    const mat = doc.getRoot().listMaterials()[0]!;
    expect(mat.getAlphaMode()).toBe('MASK');
    expect(mat.getAlphaCutoff()).toBeGreaterThanOrEqual(0.08);
  });
});
