import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  TransformError,
  cropRawImage,
  type DiagnosticRecord,
  type EncodedImage,
  type ImageCodec,
  type Locale,
  type RawImage,
  type TargetTextureFormat,
} from '@s3m-transform/core';

interface SharpPipelineLike {
  ensureAlpha(): SharpPipelineLike;
  raw(): SharpPipelineLike;
  png(opts?: { compressionLevel?: number }): SharpPipelineLike;
  flatten(opts?: { background?: { r: number; g: number; b: number } }): SharpPipelineLike;
  jpeg(opts?: { quality?: number }): SharpPipelineLike;
  webp(opts?: { quality?: number; effort?: number; alphaQuality?: number }): SharpPipelineLike;
  toBuffer(opts: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }>;
  toBuffer(): Promise<Buffer>;
}
type SharpFn = (
  input: Uint8Array | Buffer,
  options?: { raw?: { width: number; height: number; channels: number } },
) => SharpPipelineLike;

let sharpLoader: Promise<SharpFn | null> | null = null;
async function loadSharp(): Promise<SharpFn | null> {
  if (!sharpLoader) {
    sharpLoader = (async () => {
      try {
        const modName = process.env.S3M_SHARP_MODULE ?? String.fromCharCode(115, 104, 97, 114, 112);
        const mod = (await import(/* @vite-ignore */ modName)) as { default?: SharpFn };
        return mod.default ?? (mod as unknown as SharpFn);
      } catch {
        return null;
      }
    })();
  }
  return sharpLoader;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.byteLength, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  dv.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)), false);
  return out;
}

/** Pure zero-native RGBA8 -> PNG encoder fallback for standalone compiled single-file binaries. */
function encodePngPure(img: RawImage): Uint8Array {
  const { width, height, rgba } = img;
  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1);
  }
  const idatData = new Uint8Array(deflateSync(raw));
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', idatData);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

export interface SharpImageCodecOptions {
  readonly toktxBin?: string;
  readonly locale?: Locale;
  readonly onWarning?: (diag: DiagnosticRecord) => void;
}

/**
 * Native CLI/Studio ImageCodec powered by lazy-loaded sharp (libvips) + optional Khronos `toktx` for KTX2,
 * with a zero-native pure-TS PNG fallback when compiled into a standalone single-file executable.
 */
export class SharpImageCodec implements ImageCodec {
  private readonly toktxBin: string;
  private readonly locale: Locale;
  private readonly onWarning?: (diag: DiagnosticRecord) => void;
  private toktxAvailable: boolean | null = null;
  private warnedKtxFallback = false;

  constructor(options: SharpImageCodecOptions = {}) {
    this.toktxBin = options.toktxBin ?? 'toktx';
    this.locale = options.locale ?? 'en-US';
    this.onWarning = options.onWarning;
  }

  private checkToktx(): boolean {
    if (this.toktxAvailable !== null) return this.toktxAvailable;
    const probe = spawnSync(this.toktxBin, ['--version'], { stdio: 'ignore' });
    this.toktxAvailable = probe.status === 0;
    return this.toktxAvailable;
  }

  async decodeEncoded(bytes: Uint8Array): Promise<RawImage> {
    const sharp = await loadSharp();
    if (!sharp) {
      throw new Error('Native sharp addon unavailable in this standalone binary for encoded image decoding.');
    }
    const { data, info } = await sharp(bytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    let hasAlpha = false;
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i]! < 255) {
        hasAlpha = true;
        break;
      }
    }
    return { width: info.width, height: info.height, rgba, hasAlpha };
  }

  crop(src: RawImage, x: number, y: number, w: number, h: number): RawImage {
    return cropRawImage(src, x, y, w, h);
  }

  async encode(img: RawImage, format: TargetTextureFormat, quality = 90): Promise<EncodedImage> {
    const sharp = await loadSharp();
    if (!sharp) {
      return { bytes: encodePngPure(img), mimeType: 'image/png' };
    }

    const pipeline = sharp(Buffer.from(img.rgba.buffer, img.rgba.byteOffset, img.rgba.byteLength), {
      raw: { width: img.width, height: img.height, channels: 4 },
    });

    if (format === 'ktx2-uastc' || format === 'ktx2-etc1s') {
      if (this.checkToktx()) {
        const tmpDir = mkdtempSync(path.join(os.tmpdir(), 's3m-ktx2-'));
        try {
          const inPng = path.join(tmpDir, 'in.png');
          const outKtx2 = path.join(tmpDir, 'out.ktx2');
          const pngBuf = await pipeline.png({ compressionLevel: 1 }).toBuffer();
          writeFileSync(inPng, pngBuf);
          const args =
            format === 'ktx2-uastc'
              ? ['--t2', '--encode', 'uastc', '--zcmp', '5', outKtx2, inPng]
              : ['--t2', '--encode', 'etc1s', '--qlevel', '128', outKtx2, inPng];
          const res = spawnSync(this.toktxBin, args, { stdio: 'ignore' });
          if (res.status === 0) {
            const ktxBuf = readFileSync(outKtx2);
            return {
              bytes: new Uint8Array(ktxBuf.buffer, ktxBuf.byteOffset, ktxBuf.byteLength),
              mimeType: 'image/ktx2',
            };
          }
        } finally {
          rmSync(tmpDir, { recursive: true, force: true });
        }
      }
      if (!this.warnedKtxFallback) {
        this.warnedKtxFallback = true;
        this.onWarning?.(
          new TransformError('E4002', {
            params: { tool: this.toktxBin, fallback: 'webp' },
          }).format(this.locale),
        );
      }
    }

    if (format === 'png') {
      const buf = await pipeline.png({ compressionLevel: 6 }).toBuffer();
      return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mimeType: 'image/png' };
    }
    if (format === 'jpeg') {
      const buf = await pipeline.flatten({ background: { r: 255, g: 255, b: 255 } }).jpeg({ quality }).toBuffer();
      return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mimeType: 'image/jpeg' };
    }

    const buf = await pipeline
      .webp({ quality, effort: 4, ...(img.hasAlpha ? { alphaQuality: 100 } : {}) })
      .toBuffer();
    return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mimeType: 'image/webp' };
  }
}
