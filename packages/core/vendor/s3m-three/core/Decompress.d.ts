export type InflateFn = (data: Uint8Array) => Promise<Uint8Array> | Uint8Array;
export type DecompressFn = (data: Uint8Array, compressedType: number) => Promise<Uint8Array> | Uint8Array;
export type ZstdDecompressFn = (data: Uint8Array) => Promise<Uint8Array> | Uint8Array;
/** 注入 Zstd 解压实现（例如浏览器端引入 fzstd / zstd-wasm）；传 null 恢复默认 */
export declare function setZstdDecompressor(fn: ZstdDecompressFn | null): void;
/** 默认 gzip 解压（浏览器与 Node 18+ / Bun 均原生支持） */
export declare function defaultGunzip(bytes: Uint8Array): Promise<Uint8Array>;
/** 检测载荷魔数 */
export declare function isGzipBytes(b: Uint8Array): boolean;
export declare function isLZ4FrameBytes(b: Uint8Array): boolean;
export declare function isZstdBytes(b: Uint8Array): boolean;
/**
 * 纯 TS LZ4 Frame 格式解压器（规范 v1.6.x，覆盖未压缩块、独立块与依赖块）。
 */
export declare function decompressLZ4Frame(bytes: Uint8Array): Uint8Array;
/** Zstd 解压：优先使用注册实现，否则在 Node/Bun 下尝试原生 zlib.zstdDecompressSync */
export declare function decompressZstd(bytes: Uint8Array): Promise<Uint8Array>;
/**
 * 统一容器载荷解压入口。
 *
 * 兼容旧版：
 *   - `compressedType === 0`（仅 version >= 3 时生效）→ 原样返回
 *   - 显式传入 `decompress` → 直接委托
 *   - 魔数命中 LZ4 / Zstd / Gzip → 自动分派
 *   - `compressedType === 2` → gzip
 *   - 其余 → `inflate ?? defaultInflate`（zlib/deflate）
 */
export declare function decompressPayload(payload: Uint8Array, compressedType: number, options?: {
    inflate?: InflateFn;
    decompress?: DecompressFn;
    allowUncompressed?: boolean;
}): Promise<Uint8Array>;
//# sourceMappingURL=Decompress.d.ts.map