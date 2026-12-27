/**
 * 纯 TypeScript ETC1 / ETC2（RGB8 / RGB8A1 / RGBA8 EAC）块纹理解码器
 *
 * 桌面 WebGL 驱动普遍不提供 WEBGL_compressed_texture_etc / etc1 硬件扩展，
 * 而 Android / 移动端导出的 S3M 瓦片（compressType = 22 / 36196 / 37496）或 KTX2 载荷
 * 会携带 ETC 压缩块。本模块提供零依赖软件解码回退，确保桌面端和 Node 测试环境都能准确还原像素。
 *
 * 参考规范：Khronos OpenGL ES 3.0 Appendix C (ETC2 / EAC Compressed Texture Image Formats)。
 */
/** 解码 ETC1 RGB8（8 字节/块）→ RGBA8 */
export declare function decodeETC1(data: Uint8Array, width: number, height: number): Uint8Array;
/** 解码 ETC2 RGB8（8 字节/块）→ RGBA8 */
export declare function decodeETC2RGB(data: Uint8Array, width: number, height: number, punchthrough?: boolean): Uint8Array;
/** 解码 ETC2 RGBA8（16 字节/块：8B EAC Alpha + 8B ETC2 RGB8）→ RGBA8 */
export declare function decodeETC2RGBA(data: Uint8Array, width: number, height: number): Uint8Array;
//# sourceMappingURL=ETCTextureDecode.d.ts.map