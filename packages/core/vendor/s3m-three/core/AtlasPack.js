import DXTTextureDecode from './DXTTextureDecode.js';
import { takePredecodedAtlas } from './atlasDecodeCache.js';
import { isSaneImageSize } from './imageLimits.js';
import { dxtPixelFormatOf, resolveTextureKind, TextureCompress } from './TextureFormat.js';
/**
 * 解出图集图像。非 DXT 且非「已经是解好的 RGBA」时返回 null。
 *
 * - `compressType=0 + pixelFormat=28`（leaf 组合画布 / 拼图产物）：本来就是自上而下 RGBA，原样返回；
 * - DXT 族：走 `DXTTextureDecode`，输出按仓库约定是**底朝上**的（见 packAtlases 的行序注释）。
 */
export function decodeAtlasImage(tex) {
    if (!tex.data || !tex.width || !tex.height)
        return null;
    // 已经被 Worker 预解码过同一块缓冲：直接用，别再解一遍（见 core/atlasDecodeCache.ts）
    const pre = takePredecodedAtlas(tex.data);
    if (pre)
        return pre;
    // 单张图集尺寸异常 → 放弃这张（调用方已按 null = 放弃处理），不尝试分配
    if (!isSaneImageSize(tex.width, tex.height))
        return null;
    const ct = tex.compressType;
    if ((ct === 0 || ct === undefined) && tex.pixelFormat === 28 && tex.data.length === tex.width * tex.height * 4) {
        return { rgba: tex.data, topDown: true };
    }
    const kind = resolveTextureKind(ct ?? 0, tex.pixelFormat);
    if (!kind.startsWith('dxt'))
        return null;
    const out = new Uint8Array(tex.width * tex.height * 4);
    try {
        DXTTextureDecode.decode(out, tex.width, tex.height, tex.data, dxtPixelFormatOf(kind));
    }
    catch {
        return null;
    }
    return { rgba: out, topDown: false };
}
/** 货架式装箱：按宽度累加，超宽换行。返回总尺寸与各条目左上角偏移；超限时返回 null */
function shelfPack(items, minSize) {
    const MAX_W = 1024;
    let x = 0, y = 0, rowH = 0, usedW = 0;
    const offsets = new Map();
    for (const [id, item] of items) {
        if (x > 0 && x + item.width > MAX_W) {
            x = 0;
            y += rowH;
            rowH = 0;
        }
        offsets.set(id, { x, y });
        x += item.width;
        rowH = Math.max(rowH, item.height);
        usedW = Math.max(usedW, x);
    }
    const width = Math.max(minSize, usedW);
    const height = Math.max(minSize, y + rowH);
    if (!isSaneImageSize(width, height)) {
        console.warn(`[s3m] 拼图集超限 ${width}x${height}，放弃合并（${items.length} 张）`);
        return null;
    }
    return { width, height, offsets };
}
/**
 * 把一张 RGBA 图像按行拷入目标画布；`topDown=false`（DXT 解码输出底朝上）时逐行倒序，
 * 使目标画布行 0 统一对应源图顶行。
 */
export function blitRgba(dst, dstW, dstX, dstY, src, srcW, srcH, copyW, copyH, topDown) {
    for (let row = 0; row < copyH; row++) {
        const srcRow = topDown ? row : srcH - 1 - row;
        const srcOff = srcRow * srcW * 4;
        dst.set(src.subarray(srcOff, srcOff + copyW * 4), ((dstY + row) * dstW + dstX) * 4);
    }
}
/**
 * 合并一个块里的全部图集。只有一张图集时返回 null（没必要合并，也避免多一次解码）。
 *
 * 优先走 **DXT 块级直拼**：当全部成员都是同一种 DXT1/DXT5 格式且宽/高均为 4 的倍数时，
 * 直接按 4×4 压缩块行拷贝到目标画布 —— 零 CPU 解压、显存与堆内存仅为 RGBA 的 1/4~1/8，
 * 像素与行序（WebGL `compressedTexImage2D` 与 `flipY=true` 解码回退）均与 RGBA 拼图逐字节一致。
 */
export function packAtlases(tp) {
    const entries = Object.entries(tp).filter(([, t]) => t.data && t.width > 0 && t.height > 0);
    if (entries.length < 2)
        return null;
    // 1) 尝试 DXT 块级直拼（全员同格式 DXT1/DXT5 且 4×4 对齐）
    const firstTex = entries[0][1];
    const firstKind = resolveTextureKind(firstTex.compressType ?? 0, firstTex.pixelFormat);
    if (firstKind === 'dxt1' || firstKind === 'dxt5') {
        const blockBytes = firstKind === 'dxt1' ? 8 : 16;
        const allCompatibleDxt = entries.every(([, t]) => {
            if (t.width % 4 !== 0 || t.height % 4 !== 0 || !isSaneImageSize(t.width, t.height))
                return false;
            if (resolveTextureKind(t.compressType ?? 0, t.pixelFormat) !== firstKind)
                return false;
            return !!t.data && t.data.length >= (t.width >> 2) * (t.height >> 2) * blockBytes;
        });
        if (allCompatibleDxt) {
            const shelf = shelfPack(entries, 4);
            if (!shelf)
                return null;
            const outBW = shelf.width >> 2;
            const outBH = shelf.height >> 2;
            const data = new Uint8Array(outBW * outBH * blockBytes);
            for (const [id, t] of entries) {
                const off = shelf.offsets.get(id);
                const bx = off.x >> 2, by = off.y >> 2;
                const bw = t.width >> 2, bh = t.height >> 2;
                const rowBytes = bw * blockBytes;
                const src = t.data;
                for (let r = 0; r < bh; r++) {
                    data.set(src.subarray(r * rowBytes, (r + 1) * rowBytes), ((by + r) * outBW + bx) * blockBytes);
                }
            }
            return {
                width: shelf.width,
                height: shelf.height,
                data,
                offsets: shelf.offsets,
                compressType: firstTex.compressType || (firstKind === 'dxt1' ? TextureCompress.DXT1_RGBA : 14),
                pixelFormat: dxtPixelFormatOf(firstKind),
                compressed: true,
            };
        }
    }
    // 2) 回退 RGBA 货架拼图（混排 DXT1/DXT5/RGBA 或非 4×4 对齐）
    const images = [];
    for (const [key, tex] of entries) {
        const img = decodeAtlasImage(tex);
        if (!img)
            return null; // 有一张解不出来就整体放弃，保持原样比拼错强
        images.push([key, { width: tex.width, height: tex.height, rgba: img.rgba, topDown: img.topDown }]);
    }
    const shelf = shelfPack(images, 1);
    if (!shelf)
        return null;
    const data = new Uint8Array(shelf.width * shelf.height * 4);
    for (const [id, img] of images) {
        const off = shelf.offsets.get(id);
        // ★ DXT 解码缓冲底朝上（topDown=false），必须倒序拷入以与自上而下的 rect.y 对齐；
        //   leaf 组合画布已是自上而下（topDown=true），原样拷入。
        blitRgba(data, shelf.width, off.x, off.y, img.rgba, img.width, img.height, img.width, img.height, img.topDown);
    }
    return { width: shelf.width, height: shelf.height, data, offsets: shelf.offsets };
}
//# sourceMappingURL=AtlasPack.js.map