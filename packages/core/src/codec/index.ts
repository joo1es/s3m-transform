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

/**
 * Pixel-multiply a base diffuse RGBA image with a baked shadow/lightmap image (with bilinear sampling
 * if dimensions differ). Used by `--bake-mode bake-diffuse` when UV0 and UV1 are aligned in [0,1].
 */
export function compositeMultiplyBake(base: RawImage, bake: RawImage): RawImage {
  const w = base.width;
  const h = base.height;
  const out = new Uint8Array(w * h * 4);
  const bw = bake.width;
  const bh = bake.height;
  const srcA = base.rgba;
  const srcB = bake.rgba;

  for (let y = 0; y < h; y++) {
    const by = Math.min(bh - 1, Math.floor(((y + 0.5) * bh) / h));
    for (let x = 0; x < w; x++) {
      const bx = Math.min(bw - 1, Math.floor(((x + 0.5) * bw) / w));
      const o = (y * w + x) * 4;
      const bo = (by * bw + bx) * 4;
      out[o] = Math.round((srcA[o]! * srcB[bo]!) / 255);
      out[o + 1] = Math.round((srcA[o + 1]! * srcB[bo + 1]!) / 255);
      out[o + 2] = Math.round((srcA[o + 2]! * srcB[bo + 2]!) / 255);
      out[o + 3] = srcA[o + 3]!;
    }
  }
  return { width: w, height: h, rgba: out, hasAlpha: base.hasAlpha };
}

/**
 * Scan actual RGBA8 alpha channel to detect transparent cutout pixels (alpha < threshold).
 * Essential because SuperMap S3M v3.0 often writes `alphaMode: "opaque"` even on DXT5 cutout railings/grates.
 */
export function hasTransparentPixels(img: RawImage, threshold = 250): boolean {
  const rgba = img.rgba;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]! < threshold) return true;
  }
  return false;
}
