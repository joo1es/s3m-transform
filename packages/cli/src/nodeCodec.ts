import sharp from 'sharp';
import {
  cropRawImage,
  type EncodedImage,
  type ImageCodec,
  type RawImage,
  type TargetTextureFormat,
} from '@s3m-transform/core';

/**
 * Native CLI/Studio ImageCodec powered by sharp (libvips).
 */
export class SharpImageCodec implements ImageCodec {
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
    return {
      width: info.width,
      height: info.height,
      rgba,
      hasAlpha,
    };
  }

  crop(src: RawImage, x: number, y: number, w: number, h: number): RawImage {
    return cropRawImage(src, x, y, w, h);
  }

  async encode(img: RawImage, format: TargetTextureFormat, quality = 90): Promise<EncodedImage> {
    const pipeline = sharp(Buffer.from(img.rgba.buffer, img.rgba.byteOffset, img.rgba.byteLength), {
      raw: {
        width: img.width,
        height: img.height,
        channels: 4,
      },
    });

    if (format === 'png') {
      const buf = await pipeline.png({ compressionLevel: 6 }).toBuffer();
      return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mimeType: 'image/png' };
    }
    if (format === 'jpeg') {
      const buf = await pipeline.flatten({ background: { r: 255, g: 255, b: 255 } }).jpeg({ quality }).toBuffer();
      return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mimeType: 'image/jpeg' };
    }
    // Default / webp (also safe fallback if ktx2 requested before M2 toktx hook)
    const buf = await pipeline.webp({ quality, effort: 4 }).toBuffer();
    return { bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), mimeType: 'image/webp' };
  }
}
