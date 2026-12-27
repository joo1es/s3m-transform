import {
  cropRawImage,
  hasTransparentPixels,
  type EncodedImage,
  type ImageCodec,
  type RawImage,
  type TargetTextureFormat,
} from '@s3m-transform/core';

/**
 * Pure browser ImageCodec powered by `OffscreenCanvas` (with `HTMLCanvasElement` fallback)
 * and `createImageBitmap`. Requires zero Node/sharp dependencies and zero external network assets.
 */
export class BrowserImageCodec implements ImageCodec {
  async decodeEncoded(bytes: Uint8Array, mime?: string): Promise<RawImage> {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: mime || 'application/octet-stream' });
    const bitmap = await createImageBitmap(blob);
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D canvas context unavailable for image decode');
      ctx.drawImage(bitmap, 0, 0);
      const imageData = ctx.getImageData(0, 0, width, height);
      const rgba = new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength);
      const raw: RawImage = { width, height, rgba, hasAlpha: true };
      return { width, height, rgba, hasAlpha: hasTransparentPixels(raw) };
    } finally {
      bitmap.close();
    }
  }

  crop(src: RawImage, x: number, y: number, w: number, h: number): RawImage {
    return cropRawImage(src, x, y, w, h);
  }

  async encode(img: RawImage, format: TargetTextureFormat, quality = 90): Promise<EncodedImage> {
    // Fallback KTX2 requests to WebP in pure-browser mode (no toktx binary available)
    const targetFmt: TargetTextureFormat =
      format === 'png' || format === 'jpeg' || format === 'webp' ? format : 'webp';
    const mimeType =
      targetFmt === 'png'
        ? 'image/png'
        : targetFmt === 'jpeg'
          ? 'image/jpeg'
          : 'image/webp';
    const q = targetFmt === 'png' ? undefined : Math.max(0.5, Math.min(1, quality / 100));

    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable for image encode');

    const clamped = new Uint8ClampedArray(img.width * img.height * 4);
    clamped.set(img.rgba.subarray(0, clamped.length));
    const imageData = new ImageData(clamped, img.width, img.height);
    ctx.putImageData(imageData, 0, 0);

    const blob = await canvasToBlob(canvas, mimeType, q);
    const ab = await blob.arrayBuffer();
    return {
      bytes: new Uint8Array(ab),
      mimeType,
    };
  }
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

function createCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  return el;
}

async function canvasToBlob(canvas: AnyCanvas, mimeType: string, quality?: number): Promise<Blob> {
  if ('convertToBlob' in canvas) {
    return canvas.convertToBlob(quality !== undefined ? { type: mimeType, quality } : { type: mimeType });
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`Failed to encode canvas to ${mimeType}`))),
      mimeType,
      quality,
    );
  });
}
