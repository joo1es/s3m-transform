import type { S3MTexture } from './types.js';
export type ASTCDecoderFn = (data: Uint8Array, width: number, height: number, compressType: number) => Promise<Uint8Array> | Uint8Array;
/** 注入 ASTC 软件解码器（当宿主无 WEBGL_compressed_texture_astc 扩展时回退使用） */
export declare function setASTCDecoder(fn: ASTCDecoderFn | null): void;
/** 解码产物：rgba 与 bitmap 二选一，都为 null = 解码失败 / 格式不支持 */
export interface DecodedTextureData {
    /** 实际走的解码路径（'crn->dxt5' / 'dxt1' / 'raw' / 'webp' / 'crn(failed)' / 'unsupported(...)'） */
    kind: string;
    width: number;
    height: number;
    /** RGBA8 像素（已按需翻行） */
    rgba: Uint8Array | null;
    /** WEBP 路径的解码结果（ImageBitmap 可 transfer，主线程直接 new THREE.Texture 包） */
    bitmap: ImageBitmap | null;
    hasAlpha: boolean;
    /**
     * 压缩直传模式（decodeTextureData 的 compressed 选项）：不解码，原样返回 DXT 块，
     * 主线程用 CompressedTexture 硬件解压上传。与 rgba 互斥。
     */
    blocks?: Uint8Array;
    blockFormat?: 'dxt1' | 'dxt5';
    /**
     * 数据自带的 DXT 内联 mip 链（S3M 纹理的 data 常是 level0 + 完整链，`tex.level`
     * 记录层数）。官方 iClient3D 把整条链逐层上传，远处采样高层级平均成纯色。
     * 与 blocks 同时存在；渲染层用它构造多层 CompressedTexture。
     */
    mipmaps?: {
        data: Uint8Array;
        width: number;
        height: number;
    }[];
    /** CRN 转码失败时的原始错误（渲染层负责打 warn） */
    error?: string;
}
export interface DecodeOptions {
    /**
     * 压缩直传：dxt1/dxt5（含 CRN 转码产物）不解码，原样返回 DXT 块。
     * 仅在宿主支持 WEBGL_compressed_texture_s3tc(+srgb) 时开启；
     * flipY 纹理走不了压缩上传（WebGL 对压缩纹理忽略 UNPACK_FLIP_Y），自动回退解码。
     */
    compressed?: boolean;
    /**
     * 允许 `flipY = true` 的纹理也走压缩直传（图集用）。
     *
     * 关键事实：`DXTTextureDecode.DecompressImage` 写像素时**已经做了一次 flipY**
     * （`height - 1 - sy`），而 `decodeDXT` 随后又按 `tex.flipY` 翻一次 —— 两次抵消，
     * 所以「解成 RGBA」的结果与 DXT 块本身的顺序**逐字节一致**。也就是说压缩上传
     * 与 RGBA 上传是同一个方向，着色器不需要任何镜像。
     * 实测佐证：GPU 直传块的采样结果与旧 RGBA 路径同向差异为 0、镜像差异 200+。
     */
    allowCompressedFlipY?: boolean;
    /**
     * 只取 level0（图集专用）：S3M 纹理数据常带内部 mip 链，但图集的层级由
     * `StyleMaterial.s3mAtlasLod` 的**内联金字塔**自己算，GPU mip 会把相邻精灵混进来。
     */
    onlyLevel0?: boolean;
    /**
     * 解码产物长边的像素上限（默认不限制）。
     *
     * 手机上 1024 与 2048 肉眼几乎无差，但显存与上传带宽差 4 倍，所以允许接入方封顶。
     * 只处理 RGBA / WebP 位图产物；**压缩直传（blocks）不缩放**——DXT 块不能重采样，
     * 而且要直传的场合本就是想省显存。图集（flipY / packed / composed）的 UV 已经
     * 重映射到子区域，缩放会整体错位，必须由调用方排除，这里不做判断。
     */
    maxSize?: number;
}
/**
 * DXT 块数据的期望字节数：4×4 对齐块 × 每块字节（DXT1=8，DXT5=16）。
 * S3M 纹理宽高不总是 4 的倍数，驱动按声明尺寸算期望大小——对不上就是
 * GL_INVALID_VALUE: glCompressedTexSubImage2D: The <imageSize> does not match。
 * 压缩直传前必须用这个函数把关，不匹配就回退 RGBA 解码。
 */
export declare function expectedDxtByteLength(width: number, height: number, format: 'dxt1' | 'dxt5'): number;
/**
 * 切 DXT 内联 mip 链：`data` = level0 + 逐层减半直到 1×1，每层 ceil(w/4)*ceil(h/4)*blockBytes。
 * 切不出与总字节数严丝合缝的链（不是链 / 格式对不上）返回 null，调用方回退。
 */
export declare function sliceDxtMipChain(data: Uint8Array, width: number, height: number, blockBytes: number): {
    data: Uint8Array;
    width: number;
    height: number;
}[] | null;
/**
 * 这张纹理在主线程上是否「零解码/一次 memcpy 就能出结果」。
 *
 * 两条快速路径（均避免无意义的 Worker structured clone 整块内存拷贝与队列往返）：
 *   1. RGBA8 直排 + 不翻行 + 长度精确 + 无需缩图（CBD 占纹理字节 99.9%）；
 *   2. S3TC 压缩直传（DXT1 / DXT5）：仅需 O(1) 字节长度校验或 `sliceDxtMipChain` 视图切片，
 *      不做像素解压，主线程耗时 < 0.01ms，却能省去 4~5 MB/张的跨线程拷贝。
 */
export declare function textureDecodeIsTrivial(tex: S3MTexture, options?: {
    maxSize?: number;
    compressed?: boolean;
    allowCompressedFlipY?: boolean;
    onlyLevel0?: boolean;
}): boolean;
/** 主线程 / Worker 共用的解码入口。不抛错：失败与不支持都体现在返回值里 */
export declare function decodeTextureData(tex: S3MTexture, options?: DecodeOptions): Promise<DecodedTextureData>;
//# sourceMappingURL=TextureDecode.d.ts.map