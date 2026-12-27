import { describe, expect, test } from 'bun:test';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  convertS3mTileToGlb,
  cropRawImage,
  encodeUtf8,
  parseS3mdAttributes,
  readGlbDocument,
  renderAuditReportHtml,
  runWithConcurrency,
  validateTilesetSchema,
  type EncodedImage,
  type ImageCodec,
  type RawImage,
  type TilesetJson,
} from '../../packages/core/src/index.ts';
import type { ParsedTile } from '../../packages/core/src/s3m/s3mThreeBridge.ts';

const pngStubCodec: ImageCodec = {
  async decodeEncoded(): Promise<RawImage> {
    return { width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]), hasAlpha: false };
  },
  crop(src, x, y, w, h) {
    return cropRawImage(src, x, y, w, h);
  },
  async encode(): Promise<EncodedImage> {
    return { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mimeType: 'image/png' };
  },
};

describe('M3: .s3md attributes, EXT_mesh_features, EXT_structural_metadata, Point Cloud, 3DGS', () => {
  test('parseS3mdAttributes decodes zlib-compressed and plain JSON SuperMap attribute tables', () => {
    const rawJson = JSON.stringify({
      's3m:attInfos': [
        { SmID: 236, Name: 'CCTV Headquarters', Height: 234.5, Floors: 54 },
        { ID: 237, fieldNames: ['Name', 'Floors'], fieldValues: ['Plaza Wing', 12] },
      ],
    });
    const compressed = new Uint8Array(deflateSync(Buffer.from(rawJson, 'utf8')));
    const map = parseS3mdAttributes(compressed, (d) => new Uint8Array(inflateSync(d)));

    expect(map.size).toBe(2);
    expect(map.get(236)?.Name).toBe('CCTV Headquarters');
    expect(map.get(236)?.Height).toBe(234.5);
    expect(map.get(237)?.Name).toBe('Plaza Wing');
    expect(map.get(237)?.Floors).toBe(12);
  });

  test('embeds EXT_mesh_features and EXT_structural_metadata with SmID and .s3md columns in GLB', async () => {
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]);
    const idx = new Uint16Array([0, 1, 2, 3, 4, 5]);
    const tile: ParsedTile = {
      version: 3.0,
      compressedType: 0,
      options: 0,
      groupNode: {
        pageLods: [{
          rangeValue: 0,
          rangeMode: 2,
          boundingSphere: { center: { x: 1, y: 0.5, z: 0 }, radius: 3 },
          childTile: '',
          geodes: [{ matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], skeletonNames: ['bldg'] }],
        }],
      },
      geoPackage: {
        bldg: {
          name: 'bldg',
          vertexPackage: {
            verticesCount: 6,
            vertexAttributes: [
              { semantic: 'position', data: new Uint8Array(pos.buffer), components: 3, stride: 12, offsetInBytes: 0, dtype: 'f32' },
            ],
            attrLocation: { position: 0 },
            instanceCount: 0,
            instanceMode: 0,
            instanceIndex: -1,
          },
          indexPackages: [{ indexCount: 6, indexType: 0, useIndex: 1, primitiveType: 4, indices: new Uint8Array(idx.buffer), passNames: ['m0'] }],
          pickInfo: {
            236: { batchId: 236, segments: [{ vertexOffset: 0, vertexCount: 3 }] },
            237: { batchId: 237, segments: [{ vertexOffset: 3, vertexCount: 3 }] },
          },
        },
      },
      textures: {},
      materials: { material: [{ material: { id: 'm0', diffuse: { r: 1, g: 1, b: 1, a: 1 } } }] },
      pickInfo: {},
      bytesRead: 0,
      bytesTotal: 0,
    };

    const attrs = parseS3mdAttributes(
      encodeUtf8(JSON.stringify([{ SmID: 236, Name: 'Tower A', Height: 120.5 }, { SmID: 237, Name: 'Tower B', Height: 80.0 }])),
    );

    const res = await convertS3mTileToGlb(tile, pngStubCodec, { attributeTable: attrs });
    expect(res.smIds).toEqual([236, 237]);

    // Inspect GLB JSON chunk directly for EXT_mesh_features + EXT_structural_metadata
    const dv = new DataView(res.glb.buffer, res.glb.byteOffset, res.glb.byteLength);
    const jsonLen = dv.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(res.glb.subarray(20, 20 + jsonLen)));
    expect(json.extensionsUsed).toContain('EXT_mesh_features');
    expect(json.extensionsUsed).toContain('EXT_structural_metadata');
    expect(json.extensions.EXT_structural_metadata.propertyTables[0].count).toBe(2);
    expect(json.extensions.EXT_structural_metadata.schema.classes.s3mFeature.properties.SmID.componentType).toBe('INT32');
    expect(json.extensions.EXT_structural_metadata.schema.classes.s3mFeature.properties.Name.type).toBe('STRING');
    expect(json.meshes[0].primitives[0].extensions.EXT_mesh_features.featureIds[0].featureCount).toBe(2);

    // Surgical SmID filter keeps only SmID=236 (1 triangle instead of 2)
    const filtered = await convertS3mTileToGlb(tile, pngStubCodec, { smidFilter: 236 });
    expect(filtered.triangleCount).toBe(1);
    expect(filtered.smIds).toEqual([236]);
  });

  test('exports Point Cloud (mode=POINTS) and 3DGS (_SCALE/_ROTATION/_OPACITY) cleanly', async () => {
    const pos = new Float32Array([0, 0, 1, 1, 2, 3]);
    const col = new Uint8Array([255, 0, 0, 200, 0, 255, 0, 255]);
    const gsScale = new Uint8Array([120, 120, 120, 0, 140, 140, 140, 0]);
    const gsRot = new Uint8Array([128, 128, 128, 0, 128, 128, 128, 0]);
    const tile: ParsedTile = {
      version: 3.01,
      compressedType: 0,
      options: 0,
      groupNode: {
        pageLods: [{
          rangeValue: 0,
          rangeMode: 2,
          boundingSphere: { center: { x: 0.5, y: 1, z: 2 }, radius: 3 },
          childTile: '',
          geodes: [{ matrix: [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1], skeletonNames: ['splat'] }],
        }],
      },
      geoPackage: {
        splat: {
          name: 'splat',
          vertexPackage: {
            verticesCount: 2,
            vertexAttributes: [
              { semantic: 'position', data: new Uint8Array(pos.buffer), components: 3, stride: 12, offsetInBytes: 0, dtype: 'f32' },
              { semantic: 'color', data: col, components: 4, stride: 4, offsetInBytes: 0, dtype: 'u8' },
              { semantic: 'gsScale', data: gsScale, components: 4, stride: 4, offsetInBytes: 0, dtype: 'u8' },
              { semantic: 'gsRotation', data: gsRot, components: 4, stride: 4, offsetInBytes: 0, dtype: 'u8' },
            ],
            attrLocation: { position: 0, color: 1, gsScale: 2, gsRotation: 3 },
            instanceCount: 0,
            instanceMode: 0,
            instanceIndex: -1,
          },
          indexPackages: [],
        },
      },
      textures: {},
      materials: {},
      pickInfo: {},
      bytesRead: 0,
      bytesTotal: 0,
    };

    const res = await convertS3mTileToGlb(tile, pngStubCodec);
    expect(res.pointCount).toBe(2);
    const doc = await readGlbDocument(res.glb);
    const ptPrim = doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
    expect(ptPrim.getMode()).toBe(0); // POINTS
    expect(ptPrim.getAttribute('_SCALE')).not.toBeNull();
    expect(ptPrim.getAttribute('_ROTATION')).not.toBeNull();
    expect(ptPrim.getAttribute('_OPACITY')).not.toBeNull();
  });

  test('runWithConcurrency preserves ordering and respects concurrency cap', async () => {
    let active = 0;
    let peak = 0;
    const out = await runWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
      active++;
      if (active > peak) peak = active;
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 10;
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
  });

  test('validateTilesetSchema catches malformed 3D Tiles 1.1 and HTML report is zero-CDN bilingual', async () => {
    const badTileset: TilesetJson = {
      asset: { version: '1.1', generator: 's3m-transform' },
      geometricError: 100,
      root: {
        boundingVolume: { box: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10] },
        geometricError: 12, // invalid: leaf must be 0
        refine: 'REPLACE',
      },
    };
    const issues = await validateTilesetSchema(badTileset);
    expect(issues.some((i) => i.severity === 'error' && i.pointer.includes('geometricError'))).toBe(true);

    const html = renderAuditReportHtml({
      passed: true,
      generatedAt: '2026-12-27T05:00:00Z',
      tilesVerified: 7,
      tilesMissing: [],
      totalTriangles: 19611,
      uniqueSmIdCount: 12,
      maxObbDeviationCm: 0.12,
      schemaErrors: 0,
      totalGltfErrors: 0,
      totalGltfWarnings: 0,
      schemaIssues: [],
      tiles: [],
      diagnostics: [],
    }, 'zh-CN');
    expect(html).toContain('data-zh=');
    expect(html).toContain('data-en=');
    expect(html).not.toMatch(/https?:\/\//i); // 100% air-gapped zero-CDN
  });
});
