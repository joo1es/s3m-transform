import { encodeUtf8 } from '../fs/index.ts';
import type { Mat4, ObbBox, Vec3 } from '../math/index.ts';
import type { AttributeTableMap } from './attributes.ts';

export type DeflateFn = (raw: Uint8Array) => Uint8Array;

export interface S3mbWriteGeode {
  readonly matrix?: Mat4;
  readonly skeletonNames: readonly string[];
}

export interface S3mbWritePageLod {
  readonly rangeValue: number;
  /** 0 = Distance_From_EyePoint, 1 = Pixel_Size_OnScreen */
  readonly rangeMode: number;
  readonly childTile: string;
  readonly boundingSphere: { readonly center: Vec3; readonly radius: number };
  readonly obb: ObbBox;
  readonly geodes: readonly S3mbWriteGeode[];
}

export interface S3mbWriteSkeleton {
  readonly name: string;
  readonly positions: Float32Array;
  readonly normals?: Float32Array;
  readonly colors?: Uint8Array;
  readonly uv0?: Float32Array;
  readonly uv1?: Float32Array;
  readonly indices?: Uint16Array | Uint32Array;
  readonly materialName: string;
  /** 4 = TRIANGLES, 1 = POINTS, 2 = LINES */
  readonly primitiveType: number;
  readonly obb: ObbBox;
  /** Per-vertex SmIDs (non-instanced) or per-instance SmIDs (instanced). */
  readonly smIds?: Int32Array;
  /** Optional GPU instance 4x4 column-major matrices in Z-up ENU frame. */
  readonly instanceMatrices?: readonly Mat4[];
}

export interface S3mbWriteTexture {
  readonly code: string;
  readonly width: number;
  readonly height: number;
  /** S3M 3.01 compressType: 38000 = WEBP, 0 = raw RGBA8 */
  readonly compressType: number;
  /** S3M 3.01 pixelFormat: 32856 = PF_RGBA8 */
  readonly pixelFormat: number;
  readonly data: Uint8Array;
}

export interface S3mbWriteMaterial {
  readonly id: string;
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly alphaCutoff: number;
  readonly doubleSided: boolean;
  readonly diffuseTextureId?: string;
  readonly occlusionTextureId?: string;
  readonly occlusionTexCoord?: number;
  readonly occlusionStrength?: number;
}

export interface S3mbWriteTileInput {
  readonly pageLods: readonly S3mbWritePageLod[];
  readonly skeletons: readonly S3mbWriteSkeleton[];
  readonly textures: readonly S3mbWriteTexture[];
  readonly materials: readonly S3mbWriteMaterial[];
}

const IDENTITY_MAT4: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

/** Growable little-endian binary writer for host-agnostic S3MB v3.01 serialization. */
export class BinaryWriter {
  private buf: Uint8Array;
  private dv: DataView;
  private len = 0;

  constructor(initialCapacity = 4096) {
    this.buf = new Uint8Array(initialCapacity);
    this.dv = new DataView(this.buf.buffer);
  }

  get byteLength(): number {
    return this.len;
  }

  private ensure(extra: number): void {
    const need = this.len + extra;
    if (need <= this.buf.byteLength) return;
    let nextCap = this.buf.byteLength * 2;
    while (nextCap < need) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    this.dv = new DataView(this.buf.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.dv.setUint8(this.len, v);
    this.len += 1;
  }

  u16(v: number): void {
    this.ensure(2);
    this.dv.setUint16(this.len, v, true);
    this.len += 2;
  }

  u32(v: number): void {
    this.ensure(4);
    this.dv.setUint32(this.len, v >>> 0, true);
    this.len += 4;
  }

  f32(v: number): void {
    this.ensure(4);
    this.dv.setFloat32(this.len, v, true);
    this.len += 4;
  }

  f64(v: number): void {
    this.ensure(8);
    this.dv.setFloat64(this.len, v, true);
    this.len += 8;
  }

  bytes(data: Uint8Array): void {
    this.ensure(data.byteLength);
    this.buf.set(data, this.len);
    this.len += data.byteLength;
  }

  string(text: string): void {
    const encoded = encodeUtf8(text);
    this.u32(encoded.byteLength);
    if (encoded.byteLength > 0) this.bytes(encoded);
  }

  align4(baseOffset = 0): void {
    const rem = (this.len - baseOffset) % 4;
    if (rem === 0) return;
    const pad = 4 - rem;
    this.ensure(pad);
    this.buf.fill(0, this.len, this.len + pad);
    this.len += pad;
  }

  vec3f64(v: Vec3): void {
    this.f64(v[0]);
    this.f64(v[1]);
    this.f64(v[2]);
  }

  obb(box: ObbBox): void {
    for (let i = 0; i < 12; i++) this.f64(box[i]!);
  }

  /** Write a u32 length placeholder, run `fn`, and back-patch the exact byte count written by `fn`. */
  writeSizedSection(fn: () => void): void {
    const sizePos = this.len;
    this.u32(0);
    const start = this.len;
    fn();
    const written = this.len - start;
    this.dv.setUint32(sizePos, written >>> 0, true);
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

function buildS3mMaterialsJson(materials: readonly S3mbWriteMaterial[]): string {
  const list = materials.map((m) => {
    const units: Array<{ textureunitstate: { id: string; name: string; addressmode: { u: number; v: number } } }> = [];
    let baseColorTexIdx: number | undefined;
    let occTexIdx: number | undefined;

    if (m.diffuseTextureId) {
      baseColorTexIdx = units.length;
      units.push({
        textureunitstate: {
          id: m.diffuseTextureId,
          name: m.diffuseTextureId,
          addressmode: { u: 0, v: 0 },
        },
      });
    }
    if (m.occlusionTextureId) {
      occTexIdx = units.length;
      units.push({
        textureunitstate: {
          id: m.occlusionTextureId,
          name: m.occlusionTextureId,
          addressmode: { u: 0, v: 0 },
        },
      });
    }

    const pbrMetallicRoughness: Record<string, unknown> = {
      baseColorFactor: [
        m.baseColorFactor[0],
        m.baseColorFactor[1],
        m.baseColorFactor[2],
        m.baseColorFactor[3],
      ],
      metallicFactor: m.metallicFactor,
      roughnessFactor: m.roughnessFactor,
    };
    if (baseColorTexIdx !== undefined) {
      pbrMetallicRoughness.baseColorTextureIndex = baseColorTexIdx;
    }

    const materialObj: Record<string, unknown> = {
      id: m.id,
      name: m.id,
      ambient: { r: 1, g: 1, b: 1, a: 1 },
      diffuse: {
        r: m.baseColorFactor[0],
        g: m.baseColorFactor[1],
        b: m.baseColorFactor[2],
        a: m.baseColorFactor[3],
      },
      alphaMode: m.alphaMode.toLowerCase(),
      alphaCutoff: m.alphaCutoff,
      cullMode: m.doubleSided ? 'none' : 'back',
      pbrMetallicRoughness,
      textureunitstates: units,
    };

    if (occTexIdx !== undefined) {
      materialObj.occlusionTextureIndex = occTexIdx;
      materialObj.occlusionTextureCoordIndex = m.occlusionTexCoord ?? 1;
      materialObj.occlusionTextureStrength = m.occlusionStrength ?? 1.0;
    }

    return { material: materialObj };
  });

  return JSON.stringify({ materials: list });
}

function buildPickSegments(smIds: Int32Array): Map<number, Array<{ offset: number; count: number }>> {
  const map = new Map<number, Array<{ offset: number; count: number }>>();
  let i = 0;
  while (i < smIds.length) {
    const id = smIds[i]!;
    let j = i + 1;
    while (j < smIds.length && smIds[j] === id) j++;
    if (id >= 0) {
      let runs = map.get(id);
      if (!runs) {
        runs = [];
        map.set(id, runs);
      }
      runs.push({ offset: i, count: j - i });
    }
    i = j;
  }
  return map;
}

function writeInstanceInfoV3(w: BinaryWriter, matrices?: readonly Mat4[]): void {
  if (!matrices || matrices.length === 0) {
    w.u16(0); // count = 0
    w.u16(0); // pad 2
    return;
  }
  // Matches S3MBParser.parseInstanceInfo (version >= 3, dim = 16):
  // u16 count=1, pad 2, u32 instanceCount, u16 dim=16, then parser backs up 2 bytes and reads (2-byte prefix + 64B row) per instance!
  // Wait: S3MBParser reads: u32 instanceCount, u16 dim (16), then `r.offset -= 2` -> so the 2 bytes of `dim` ARE the first instance's 2-byte prefix,
  // followed by 64B matrix, then for k=1..N-1: 2-byte prefix + 64B matrix!
  // Let's verify: in S3MBParser:
  //   const instanceCount = r.u32();
  //   const dim = r.u16();
  //   if (dim === 16) {
  //     r.offset -= 2;
  //     const prefix = version >= 3 ? 2 : 4;
  //     const rowLen = 66;
  //     raw = r.bytes(instanceCount * 66);
  //     for k=0..instanceCount-1: clean[k*64 ..] = raw[k*66 + 2 .. k*66 + 66]
  //   }
  // So bytes written after `u32 instanceCount` MUST be:
  //   k=0: u16(16) [acts as both dim=16 AND prefix for k=0!] + 64 bytes (3 rows of 4x4 transposed + color [1,1,1,1])
  //   k=1..N-1: u16(0) [2-byte prefix] + 64 bytes!
  w.u16(1);
  w.u16(0);
  w.u32(matrices.length);

  for (let k = 0; k < matrices.length; k++) {
    w.u16(k === 0 ? 16 : 0);
    const m = matrices[k]!;
    // S3M dim=16 stores 3x4 row-major affine matrix (rows 0, 1, 2) + 4 float RGBA instanceColor [1,1,1,1]
    // Column-major m: col0=(m0,m1,m2), col1=(m4,m5,m6), col2=(m8,m9,m10), col3=(m12,m13,m14)
    // Row 0: m0, m4, m8, m12
    w.f32(m[0]); w.f32(m[4]); w.f32(m[8]); w.f32(m[12]);
    // Row 1: m1, m5, m9, m13
    w.f32(m[1]); w.f32(m[5]); w.f32(m[9]); w.f32(m[13]);
    // Row 2: m2, m6, m10, m14
    w.f32(m[2]); w.f32(m[6]); w.f32(m[10]); w.f32(m[14]);
    // Instance color RGBA (1, 1, 1, 1)
    w.f32(1); w.f32(1); w.f32(1); w.f32(1);
  }
}

/**
 * Serialize a tile into a standard SuperMap **S3MB v3.01** binary buffer (`.s3mb`).
 * Byte-for-byte compatible with `s3m-three` `parseS3MB()` and SuperMap iClient3D / iDesktopX.
 */
export function writeS3mbTile(input: S3mbWriteTileInput, deflate: DeflateFn): Uint8Array {
  const body = new BinaryWriter(8192);

  const hasPickInfo = input.skeletons.some((s) => s.smIds && s.smIds.some((id) => id >= 0));
  const fileOptions = hasPickInfo ? 1 : 0;
  body.u32(fileOptions);

  // 1. GroupNode
  body.writeSizedSection(() => {
    body.u32(input.pageLods.length);
    for (const lod of input.pageLods) {
      body.f32(lod.rangeValue);
      body.u16(lod.rangeMode);
      body.vec3f64(lod.boundingSphere.center);
      body.f64(lod.boundingSphere.radius);
      body.obb(lod.obb);
      body.string(lod.childTile);
      body.u32(lod.geodes.length);
      for (const geode of lod.geodes) {
        const m = geode.matrix ?? IDENTITY_MAT4;
        for (let i = 0; i < 16; i++) body.f64(m[i]!);
        body.u32(geode.skeletonNames.length);
        for (const skName of geode.skeletonNames) body.string(skName);
      }
      body.string(''); // v3 animations JSON (empty)
    }
    body.align4();
  });

  // 2. Skeletons (v3.01 standard skeletons with exact per-entry streamSize & trailing 96-byte OBB)
  body.writeSizedSection(() => {
    body.u32(input.skeletons.length);
    for (const sk of input.skeletons) {
      body.writeSizedSection(() => {
        body.string(sk.name);
        body.align4();
        body.u32(0); // VertexTagV3.STANDARD = 0

        // Standard VertexPackage (v3 starts with u32 streamSize)
        body.writeSizedSection(() => {
          const vCount = sk.positions.length / 3;
          // Position
          body.u32(vCount);
          if (vCount > 0) {
            body.u16(3);
            body.u16(12);
            body.bytes(new Uint8Array(sk.positions.buffer, sk.positions.byteOffset, sk.positions.byteLength));
          }
          // Normal
          if (sk.normals && sk.normals.length === vCount * 3) {
            body.u32(vCount);
            body.u16(3);
            body.u16(12);
            body.bytes(new Uint8Array(sk.normals.buffer, sk.normals.byteOffset, sk.normals.byteLength));
          } else {
            body.u32(0);
          }
          // Vertex Color
          if (sk.colors && sk.colors.byteLength === vCount * 4) {
            body.u32(vCount);
            body.u16(4);
            body.u16(0);
            body.bytes(sk.colors);
          } else {
            body.u32(0);
          }
          // TexCoords (uv0 + optional uv1)
          const uvs: Float32Array[] = [];
          if (sk.uv0 && sk.uv0.length === vCount * 2) uvs.push(sk.uv0);
          if (sk.uv1 && sk.uv1.length === vCount * 2) {
            if (uvs.length === 0) uvs.push(new Float32Array(vCount * 2));
            uvs.push(sk.uv1);
          }
          body.u16(uvs.length);
          body.u16(0);
          for (const uv of uvs) {
            body.u32(vCount);
            body.u16(2);
            body.u16(8);
            body.bytes(new Uint8Array(uv.buffer, uv.byteOffset, uv.byteLength));
          }
          // InstanceInfo (v3)
          writeInstanceInfoV3(body, sk.instanceMatrices);
          // VertexAttrExtension (0) + descript ("") + align4 + Tangent (0)
          body.u32(0);
          body.string('');
          body.align4();
          body.u32(0);
        });

        // IndexPackages (1 package referencing sk.materialName)
        body.u32(1);
        body.writeSizedSection(() => {
          const indices = sk.indices;
          const idxCount = indices ? indices.length : 0;
          const isWide = indices instanceof Uint32Array;
          body.u32(idxCount);
          body.u8(isWide ? 1 : 0); // indexType: 0=u16, 1=u32
          body.u8(idxCount > 0 ? 1 : 0); // useIndex
          body.u8(sk.primitiveType); // 4=TRIANGLES, 1=POINTS, 2=LINES
          body.u8(0); // pad
          if (indices && idxCount > 0) {
            body.bytes(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength));
            if (!isWide && idxCount % 2 !== 0) body.u16(0);
          }
          body.u32(1); // passNames count
          body.string(sk.materialName);
          body.align4();
        });

        // Trailing 96-byte OBB (authoritative at entryEnd - 96)
        body.obb(sk.obb);
      });
    }
  });

  // 3. Textures (align4 relative to texture stream start!)
  body.writeSizedSection(() => {
    const texStreamStart = body.byteLength;
    body.u32(input.textures.length);
    for (const tex of input.textures) {
      body.string(tex.code);
      body.align4(texStreamStart);
      body.u32(1); // mip levels
      body.u32(tex.width);
      body.u32(tex.height);
      body.u32(tex.compressType);
      body.u32(tex.data.byteLength);
      body.u32(tex.pixelFormat);
      body.bytes(tex.data);
    }
  });

  // 4. Materials JSON
  const matJsonBytes = encodeUtf8(buildS3mMaterialsJson(input.materials));
  body.u32(matJsonBytes.byteLength);
  body.bytes(matJsonBytes);

  // 5. PickInfo (if fileOptions & 1)
  if (hasPickInfo) {
    body.u32(1); // v3 flags = 1
    body.writeSizedSection(() => {
      const skelsWithIds = input.skeletons.filter((s) => s.smIds && s.smIds.some((id) => id >= 0));
      body.u32(skelsWithIds.length);
      for (const sk of skelsWithIds) {
        body.string(sk.name);
        const smIds = sk.smIds!;
        const instanced = !!(sk.instanceMatrices && sk.instanceMatrices.length > 0);
        if (!instanced) {
          const runs = buildPickSegments(smIds);
          body.u32(runs.size);
          for (const [id, segs] of runs) {
            body.u32(id);
            body.u32(segs.length);
            for (const seg of segs) {
              body.u32(seg.offset);
              body.u32(seg.count);
            }
          }
        } else {
          const byId = new Map<number, number[]>();
          for (let idx = 0; idx < smIds.length; idx++) {
            const id = smIds[idx]!;
            if (id < 0) continue;
            let list = byId.get(id);
            if (!list) {
              list = [];
              byId.set(id, list);
            }
            list.push(idx);
          }
          body.u32(byId.size);
          for (const [id, instIds] of byId) {
            body.u32(id);
            body.u32(instIds.length);
            for (const iid of instIds) {
              body.u32(iid);
              body.u32(0); // v3 second u32
            }
          }
        }
      }
    });
  }

  // 6. v3 Extensions string (empty)
  body.string('');

  const uncompressed = body.toUint8Array();
  const compressed = deflate(uncompressed);

  // Outer S3MB v3.01 header: f32 version, u32 compressedType(1=zlib), u32 uncompressedSize, u32 compressedSize, bytes
  const header = new BinaryWriter(16 + compressed.byteLength);
  header.f32(3.01);
  header.u32(1); // 1 = zlib (0 = uncompressed in S3MB v3+)
  header.u32(uncompressed.byteLength);
  header.u32(compressed.byteLength);
  header.bytes(compressed);
  return header.toUint8Array();
}

/**
 * Serialize feature attribute records into a zlib-compressed `.s3md` JSON file
 * readable by `parseS3mdAttributes` and SuperMap iDesktopX / iClient3D.
 */
export function writeS3mdAttributes(attributes: AttributeTableMap, deflate: DeflateFn): Uint8Array {
  const layerInfos = [...attributes.entries()].map(([id, props]) => ({
    id,
    ...props,
  }));
  const jsonBytes = encodeUtf8(JSON.stringify({ layerInfos }));
  return deflate(jsonBytes);
}
