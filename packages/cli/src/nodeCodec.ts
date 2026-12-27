import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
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

export interface SharpImageCodecOptions {
  readonly toktxBin?: string;
  readonly locale?: Locale;
  readonly onWarning?: (diag: DiagnosticRecord) => void;
}

/**
 * Native CLI/Studio ImageCodec powered by sharp (libvips) + optional Khronos `toktx` for KTX2.
 * Emits structured `E4002` diagnostic and gracefully falls back to WebP if `toktx` is unavailable.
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
