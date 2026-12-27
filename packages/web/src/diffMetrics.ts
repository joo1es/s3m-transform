export interface PixelDiffResult {
  readonly psnr: number;
  readonly ssim: number;
  readonly meanDeltaRgb: number;
  readonly maxDeltaRgb: number;
  readonly heatmap: Uint8ClampedArray;
}

/**
 * Map a normalized intensity [0, 1] to a high-contrast perceptual inferno/turbo heatmap RGB triple.
 */
function heatmapColor(t: number): readonly [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.25) {
    const u = c / 0.25;
    return [Math.round(12 + u * 52), Math.round(18 + u * 22), Math.round(42 + u * 130)];
  }
  if (c < 0.5) {
    const u = (c - 0.25) / 0.25;
    return [Math.round(64 + u * 145), Math.round(40 + u * 35), Math.round(172 - u * 60)];
  }
  if (c < 0.75) {
    const u = (c - 0.5) / 0.25;
    return [Math.round(209 + u * 46), Math.round(75 + u * 115), Math.round(112 - u * 92)];
  }
  const u = (c - 0.75) / 0.25;
  return [255, Math.round(190 + u * 65), Math.round(20 + u * 210)];
}

/**
 * Compute real-time PSNR (dB), global luminance SSIM [0, 1], mean RGB difference,
 * and a perceptual RGBA heatmap image comparing two identically sized RGBA frames.
 */
export function computePixelDiff(
  leftRgba: Uint8ClampedArray | Uint8Array,
  rightRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  gain = 4.0,
): PixelDiffResult {
  const pixelCount = Math.max(1, width * height);
  const heatmap = new Uint8ClampedArray(pixelCount * 4);

  let mseSum = 0;
  let deltaSum = 0;
  let maxDelta = 0;

  // Luminance statistics for SSIM
  let sumX = 0;
  let sumY = 0;
  let sumX2 = 0;
  let sumY2 = 0;
  let sumXY = 0;

  for (let i = 0; i < pixelCount; i++) {
    const off = i * 4;
    const r1 = leftRgba[off] ?? 0;
    const g1 = leftRgba[off + 1] ?? 0;
    const b1 = leftRgba[off + 2] ?? 0;
    const r2 = rightRgba[off] ?? 0;
    const g2 = rightRgba[off + 1] ?? 0;
    const b2 = rightRgba[off + 2] ?? 0;

    const dr = Math.abs(r1 - r2);
    const dg = Math.abs(g1 - g2);
    const db = Math.abs(b1 - b2);

    mseSum += (dr * dr + dg * dg + db * db) / 3;
    const dAvg = (dr + dg + db) / 3;
    deltaSum += dAvg;
    if (dAvg > maxDelta) maxDelta = dAvg;

    const lum1 = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
    const lum2 = 0.299 * r2 + 0.587 * g2 + 0.114 * b2;
    sumX += lum1;
    sumY += lum2;
    sumX2 += lum1 * lum1;
    sumY2 += lum2 * lum2;
    sumXY += lum1 * lum2;

    const norm = Math.min(1, (dAvg / 255) * gain);
    const [hr, hg, hb] = heatmapColor(norm);
    heatmap[off] = hr;
    heatmap[off + 1] = hg;
    heatmap[off + 2] = hb;
    heatmap[off + 3] = 255;
  }

  const mse = mseSum / pixelCount;
  const psnr = mse <= 1e-9 ? 99.9 : Math.min(99.9, 10 * Math.log10((255 * 255) / mse));

  const meanX = sumX / pixelCount;
  const meanY = sumY / pixelCount;
  const varX = Math.max(0, sumX2 / pixelCount - meanX * meanX);
  const varY = Math.max(0, sumY2 / pixelCount - meanY * meanY);
  const covXY = sumXY / pixelCount - meanX * meanY;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  const ssim =
    ((2 * meanX * meanY + c1) * (2 * covXY + c2)) /
    ((meanX * meanX + meanY * meanY + c1) * (varX + varY + c2));

  return {
    psnr: Number(psnr.toFixed(2)),
    ssim: Number(Math.max(0, Math.min(1, ssim)).toFixed(4)),
    meanDeltaRgb: Number((deltaSum / pixelCount).toFixed(2)),
    maxDeltaRgb: Number(maxDelta.toFixed(2)),
    heatmap,
  };
}
