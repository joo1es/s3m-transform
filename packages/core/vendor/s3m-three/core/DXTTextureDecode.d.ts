/**
 * DXT1 / DXT3 / DXT5 纹理解码（squish 算法的 JS 移植）
 *
 * 来源：SuperMap iClient3D S3M SDK（Apache-2.0）。
 * 迁移到 TS 时做了三件事，算法本身未改：
 *   1. 补齐类型；
 *   2. 修掉 `DecompressAlphaDxt3` 里把 `block` 误写成未定义全局 `bytes` 的笔误
 *      （DXT3 纹理此前会直接 ReferenceError）；
 *   3. 修掉 `DecompressImage565` 的两处 flipY 笔误（见下方函数内注释：
 *      块行下标少减 1 让 format ≤ 11 的 DXT1 顶部块行整行变黑；块内 4 行
 *      没倒着写，导致行序和 `DecompressImage` 主路径对不上）。
 */
declare const DXTTextureDecode: {
    /**
     * @param out    输出缓冲，长度须为 width*height*4
     * @param width  像素宽
     * @param height 像素高
     * @param block  压缩块
     * @param format S3M pixelFormat（>11 或 5 走 DXT5，其余走 DXT1）
     */
    decode(out: Uint8Array, width: number, height: number, block: Uint8Array, format: number): void;
};
export default DXTTextureDecode;
//# sourceMappingURL=DXTTextureDecode.d.ts.map