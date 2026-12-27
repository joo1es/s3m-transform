export interface KTX2LevelEntry {
    byteOffset: number;
    byteLength: number;
    uncompressedByteLength: number;
}
export interface KTX2Container {
    vkFormat: number;
    typeSize: number;
    width: number;
    height: number;
    pixelDepth: number;
    layerCount: number;
    faceCount: number;
    levelCount: number;
    supercompressionScheme: number;
    levels: KTX2LevelEntry[];
    raw: Uint8Array;
}
export interface KTX2DecodedResult {
    width: number;
    height: number;
    rgba: Uint8Array | null;
    hasAlpha: boolean;
    kind: string;
    error?: string;
}
export type KTX2TranscoderFn = (container: KTX2Container, level0Bytes: Uint8Array) => Promise<{
    width: number;
    height: number;
    rgba: Uint8Array;
    hasAlpha?: boolean;
}> | {
    width: number;
    height: number;
    rgba: Uint8Array;
    hasAlpha?: boolean;
};
/** 注入 BasisU / ASTC 等 KTX2 自定义转码器；传 null 恢复默认 */
export declare function setKTX2TranscoderLoader(fn: KTX2TranscoderFn | null): void;
export declare function isKTX2Bytes(bytes: Uint8Array): boolean;
export declare function parseKTX2Container(bytes: Uint8Array): KTX2Container;
/** 解码 KTX2 纹理 Level 0 为 RGBA8 */
export declare function decodeKTX2(bytes: Uint8Array): Promise<KTX2DecodedResult>;
//# sourceMappingURL=KTX2Decode.d.ts.map