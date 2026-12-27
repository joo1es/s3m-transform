/**
 * 纯 TypeScript PVRTC（4bpp / 2bpp）块纹理解码器
 *
 * iOS / 移动端导出的 S3M 瓦片可能使用 PVRTC（compressType = 35843）。
 * 桌面 WebGL 没有 WEBGL_compressed_texture_pvrtc，本模块提供零依赖软件解码回退。
 *
 * 算法依据：PowerVR Texture Compression (Simon Fenney, 2003) ——
 * Morton/Z-order 块索引、4 邻域双线性低频颜色插值 + 2-bit 调制权重。
 */
/** 解码 PVRTC 4bpp（4×4 块 = 8 字节）→ RGBA8 */
export declare function decodePVRTC4bpp(data: Uint8Array, width: number, height: number): Uint8Array;
/** 解码 PVRTC 2bpp（8×4 块 = 8 字节）→ RGBA8 */
export declare function decodePVRTC2bpp(data: Uint8Array, width: number, height: number): Uint8Array;
//# sourceMappingURL=PVRTCTextureDecode.d.ts.map