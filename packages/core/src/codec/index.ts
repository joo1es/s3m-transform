export interface RawImage {
  readonly width: number;
  readonly height: number;
  /** Length = width * height * 4, row-major RGBA8 aligned with glTF UV origin (row 0 = v=0). */
  readonly rgba: Uint8Array;
  readonly hasAlpha: boolean;
}

export type TargetTextureFormat = 'webp' | 'png' | 'jpeg' | 'ktx2-uastc' | 'ktx2-etc1s';

export interface EncodedImage {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

export interface ImageCodec {
  decodeEncoded(bytes: Uint8Array, mime?: string): Promise<RawImage>;
  crop(src: RawImage, x: number, y: number, w: number, h: number): RawImage;
  encode(img: RawImage, format: TargetTextureFormat, quality?: number): Promise<EncodedImage>;
}

/**
 * Pure RGBA8 sub-rectangle crop with safe boundary clamping and accurate alpha scanning.
 */
export function cropRawImage(src: RawImage, x: number, y: number, w: number, h: number): RawImage {
  const sx = Math.max(0, Math.min(src.width - 1, Math.round(x)));
  const sy = Math.max(0, Math.min(src.height - 1, Math.round(y)));
  const cw = Math.max(1, Math.min(src.width - sx, Math.round(w)));
  const ch = Math.max(1, Math.min(src.height - sy, Math.round(h)));

  const out = new Uint8Array(cw * ch * 4);
  let hasAlpha = false;
  for (let row = 0; row < ch; row++) {
    const srcOff = ((sy + row) * src.width + sx) * 4;
    const dstOff = row * cw * 4;
    out.set(src.rgba.subarray(srcOff, srcOff + cw * 4), dstOff);
    if (!hasAlpha && src.hasAlpha) {
      for (let col = 0; col < cw; col++) {
        if (out[dstOff + col * 4 + 3]! < 255) {
          hasAlpha = true;
          break;
        }
      }
    }
  }
  return { width: cw, height: ch, rgba: out, hasAlpha };
}

/**
 * Detect whether an RGBA8 image (typically S3M unit[1] baked shadow texture) is grayscale.
 * Samples up to ~4096 pixels evenly across the image.
 */
export function isGrayscaleImage(img: RawImage, epsilon = 6): boolean {
  const totalPixels = img.width * img.height;
  if (totalPixels === 0) return true;
  const stride = Math.max(1, Math.floor(totalPixels / 4096));
  const rgba = img.rgba;
  for (let p = 0; p < totalPixels; p += stride) {
    const o = p * 4;
    const r = rgba[o]!;
    const g = rgba[o + 1]!;
    const b = rgba[o + 2]!;
    if (Math.abs(r - g) > epsilon || Math.abs(g - b) > epsilon || Math.abs(r - b) > epsilon) {
      return false;
    }
  }
  return true;
}

/**
 * In-place vertical row flip (RGBA8) if a source texture explicitly needs row reversal.
 */
export function flipRawImageY(src: RawImage): RawImage {
  const rowBytes = src.width * 4;
  const out = new Uint8Array(src.rgba.byteLength);
  for (let y = 0; y < src.height; y++) {
    const srcOff = (src.height - 1 - y) * rowBytes;
    const dstOff = y * rowBytes;
    out.set(src.rgba.subarray(srcOff, srcOff + rowBytes), dstOff);
  }
  return { width: src.width, height: src.height, rgba: out, hasAlpha: src.hasAlpha };
}
