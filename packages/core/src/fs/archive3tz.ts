import { decodeTextAuto, encodeUtf8, normalizeRelPath, type DecodedText, type TileFS } from './index.ts';

/** Standard IEEE 802.3 CRC-32 lookup table. */
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
}

/** Pure TypeScript RFC 1321 MD5 (16-byte digest) for OGC 3D Tiles 1.1 `@3dtilesIndex1@`. */
export function md5Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const padLen = ((56 - ((input.length + 1) % 64)) + 64) % 64;
  const msg = new Uint8Array(input.length + 1 + padLen + 8);
  msg.set(input);
  msg[input.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(msg.length - 8, bitLen >>> 0, true);
  dv.setUint32(msg.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let off = 0; off < msg.length; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const sum = (A + F + MD5_K[i]! + M[g]!) >>> 0;
      const shift = MD5_S[i]!;
      const rot = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rot) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, a0, true);
  outDv.setUint32(4, b0, true);
  outDv.setUint32(8, c0, true);
  outDv.setUint32(12, d0, true);
  return out;
}

function compareMd5(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < 16; i++) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) return diff;
  }
  return 0;
}

const INDEX_ENTRY_NAME = '@3dtilesIndex1@';

export interface ArchiveEntry {
  readonly path: string;
  readonly data: Uint8Array;
}

/**
 * Build an OGC 3D Tiles 1.1 `.3tz` Archive (uncompressed STORE ZIP + sorted `@3dtilesIndex1@` index).
 */
export function build3tzArchive(entries: readonly ArchiveEntry[]): Uint8Array {
  const sorted = [...entries]
    .map((e) => ({ path: normalizeRelPath(e.path), data: e.data }))
    .filter((e) => e.path.length > 0 && e.path !== INDEX_ENTRY_NAME)
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const indexNameBytes = encodeUtf8(INDEX_ENTRY_NAME);
  const indexByteLen = sorted.length * 24;
  const indexLocalHeaderLen = 30 + indexNameBytes.length;

  // Compute exact local header offsets for every content file
  let cursor = indexLocalHeaderLen + indexByteLen;
  interface PlannedFile {
    readonly path: string;
    readonly nameBytes: Uint8Array;
    readonly data: Uint8Array;
    readonly crc: number;
    readonly offset: number;
    readonly md5: Uint8Array;
  }
  const planned: PlannedFile[] = [];
  for (const e of sorted) {
    const nameBytes = encodeUtf8(e.path);
    const offset = cursor;
    planned.push({
      path: e.path,
      nameBytes,
      data: e.data,
      crc: crc32(e.data),
      offset,
      md5: md5Bytes(nameBytes),
    });
    cursor += 30 + nameBytes.length + e.data.length;
  }

  // Build `@3dtilesIndex1@` sorted ascending by 16-byte MD5 hash
  const indexRows = [...planned].sort((a, b) => compareMd5(a.md5, b.md5));
  const indexData = new Uint8Array(indexByteLen);
  const indexDv = new DataView(indexData.buffer);
  for (let i = 0; i < indexRows.length; i++) {
    const row = indexRows[i]!;
    const base = i * 24;
    indexData.set(row.md5, base);
    // uint64 little-endian offset
    const lo = row.offset >>> 0;
    const hi = Math.floor(row.offset / 0x100000000) >>> 0;
    indexDv.setUint32(base + 16, lo, true);
    indexDv.setUint32(base + 20, hi, true);
  }

  const allFiles: Array<{ nameBytes: Uint8Array; data: Uint8Array; crc: number; offset: number }> = [
    { nameBytes: indexNameBytes, data: indexData, crc: crc32(indexData), offset: 0 },
    ...planned,
  ];

  // Compute central directory size
  const cdOffset = cursor;
  let cdSize = 0;
  for (const f of allFiles) {
    cdSize += 46 + f.nameBytes.length;
  }
  const totalSize = cdOffset + cdSize + 22;

  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);

  // 1. Local File Headers + Data (STORE method = 0)
  for (const f of allFiles) {
    const o = f.offset;
    dv.setUint32(o + 0, 0x04034b50, true); // Local header signature
    dv.setUint16(o + 4, 20, true); // Version needed (2.0)
    dv.setUint16(o + 6, 0x0800, true); // UTF-8 filename flag
    dv.setUint16(o + 8, 0, true); // Compression: STORE
    dv.setUint16(o + 10, 0, true); // Mod time
    dv.setUint16(o + 12, 0, true); // Mod date
    dv.setUint32(o + 14, f.crc, true);
    dv.setUint32(o + 18, f.data.length, true); // Compressed size
    dv.setUint32(o + 22, f.data.length, true); // Uncompressed size
    dv.setUint16(o + 26, f.nameBytes.length, true);
    dv.setUint16(o + 28, 0, true); // Extra field length
    out.set(f.nameBytes, o + 30);
    out.set(f.data, o + 30 + f.nameBytes.length);
  }

  // 2. Central Directory
  let cdPos = cdOffset;
  for (const f of allFiles) {
    dv.setUint32(cdPos + 0, 0x02014b50, true);
    dv.setUint16(cdPos + 4, 20, true); // Version made by
    dv.setUint16(cdPos + 6, 20, true); // Version needed
    dv.setUint16(cdPos + 8, 0x0800, true); // UTF-8 flag
    dv.setUint16(cdPos + 10, 0, true); // STORE
    dv.setUint16(cdPos + 12, 0, true);
    dv.setUint16(cdPos + 14, 0, true);
    dv.setUint32(cdPos + 16, f.crc, true);
    dv.setUint32(cdPos + 20, f.data.length, true);
    dv.setUint32(cdPos + 24, f.data.length, true);
    dv.setUint16(cdPos + 28, f.nameBytes.length, true);
    dv.setUint16(cdPos + 30, 0, true);
    dv.setUint16(cdPos + 32, 0, true);
    dv.setUint16(cdPos + 34, 0, true);
    dv.setUint16(cdPos + 36, 0, true);
    dv.setUint32(cdPos + 38, 0, true);
    dv.setUint32(cdPos + 42, f.offset, true);
    out.set(f.nameBytes, cdPos + 46);
    cdPos += 46 + f.nameBytes.length;
  }

  // 3. End of Central Directory (EOCD)
  dv.setUint32(cdPos + 0, 0x06054b50, true);
  dv.setUint16(cdPos + 4, 0, true);
  dv.setUint16(cdPos + 6, 0, true);
  dv.setUint16(cdPos + 8, allFiles.length, true);
  dv.setUint16(cdPos + 10, allFiles.length, true);
  dv.setUint32(cdPos + 12, cdSize, true);
  dv.setUint32(cdPos + 16, cdOffset, true);
  dv.setUint16(cdPos + 20, 0, true);

  return out;
}

/**
 * Parse and validate an uncompressed `.3tz` archive (verifies ZIP headers, CRC-32, and `@3dtilesIndex1@`).
 */
export function read3tzArchive(archive: Uint8Array): {
  readonly files: Map<string, Uint8Array>;
  readonly indexEntries: number;
} {
  const dv = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const files = new Map<string, Uint8Array>();
  let pos = 0;

  while (pos + 30 <= archive.byteLength && dv.getUint32(pos, true) === 0x04034b50) {
    const method = dv.getUint16(pos + 8, true);
    if (method !== 0) {
      throw new Error(`Unsupported .3tz compression method: ${method} (expected STORE=0)`);
    }
    const expectedCrc = dv.getUint32(pos + 14, true);
    const size = dv.getUint32(pos + 18, true);
    const nameLen = dv.getUint16(pos + 26, true);
    const extraLen = dv.getUint16(pos + 28, true);
    const name = decodeTextAuto(archive.subarray(pos + 30, pos + 30 + nameLen)).text;
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = archive.slice(dataStart, dataStart + size);
    if (crc32(data) !== expectedCrc) {
      throw new Error(`CRC-32 mismatch in .3tz entry: ${name}`);
    }
    files.set(name, data);
    pos = dataStart + size;
  }

  const indexData = files.get(INDEX_ENTRY_NAME);
  if (!indexData || indexData.byteLength % 24 !== 0) {
    throw new Error('Missing or malformed @3dtilesIndex1@ index in .3tz archive');
  }
  const indexEntries = indexData.byteLength / 24;
  const idxDv = new DataView(indexData.buffer, indexData.byteOffset, indexData.byteLength);
  for (let i = 0; i < indexEntries; i++) {
    const offset = idxDv.getUint32(i * 24 + 16, true) + idxDv.getUint32(i * 24 + 20, true) * 0x100000000;
    if (offset + 4 > archive.byteLength || dv.getUint32(offset, true) !== 0x04034b50) {
      throw new Error(`Invalid @3dtilesIndex1@ offset ${offset} at row ${i}`);
    }
  }

  return { files, indexEntries };
}

/**
 * TileFS implementation that collects written files in memory and finalizes into an OGC `.3tz` archive.
 */
export class Archive3tzTileFS implements TileFS {
  private readonly files = new Map<string, Uint8Array>();

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    const buf = this.files.get(normalizeRelPath(relPath));
    return buf ? new Uint8Array(buf) : null;
  }

  async readTextWithEncoding(relPath: string): Promise<DecodedText | null> {
    const buf = this.files.get(normalizeRelPath(relPath));
    return buf ? decodeTextAuto(buf) : null;
  }

  async readText(relPath: string): Promise<string | null> {
    const res = await this.readTextWithEncoding(relPath);
    return res ? res.text : null;
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    this.files.set(normalizeRelPath(relPath), new Uint8Array(data));
  }

  async writeText(relPath: string, text: string): Promise<void> {
    this.files.set(normalizeRelPath(relPath), encodeUtf8(text));
  }

  async exists(relPath: string): Promise<boolean> {
    return this.files.has(normalizeRelPath(relPath));
  }

  /** Pack all written files into a standard OGC 3D Tiles 1.1 `.3tz` binary buffer. */
  finalize(): Uint8Array {
    const entries: ArchiveEntry[] = [];
    for (const [path, data] of this.files.entries()) {
      entries.push({ path, data });
    }
    return build3tzArchive(entries);
  }
}
