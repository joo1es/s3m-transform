/**
 * S3M 纹理格式判定
 *
 * 纹理头里有两个字段特别容易搞混：
 *   compressType —— 压缩方式。S3M 3.0（v3.00）这个字段直接借用了 PixelFormat 的数值，
 *                   26 / 27 表示 CRN；行标（v3.01）改成了 GL 压缩枚举（33776 DXT1、
 *                   33779 DXT5、38000 WEBP、38001 CRN、38002 KTX2），再加自定义的
 *                   50000（CRN_DXT5）。
 *   pixelFormat  —— 像素 / 块格式。v3.00 下 CRN 纹理这里写的是 13（ABGR，实际无意义）；
 *                   v3.01 下写的是 32856（GL_RGBA8）这类 GL 内部格式，也不是 DXT。
 *
 * 实测（SuperMap Online 公有服务，2026-10）三组组合：
 *   v3.00  ct=26     pf=13     → CRN，数据以 'Hx' 开头
 *   v3.00  ct=14     pf=21     → DXT5 裸块
 *   v3.01  ct=50000  pf=32856  → CRN，数据以 'Hx' 开头
 *
 * 结论：**「是不是 CRN」只能看 compressType**。之前按 pixelFormat 26 / 27 判断，
 * 真实服务里的 CRN 纹理会被当成未知格式整包丢掉（模型变成无贴图的灰模）。
 */
/**
 * S3M 像素 / 块格式枚举（iClient3D S3MPixelFormat）。
 *
 * 原本住在 render/TextureFactory，纹理解码下沉到 core（Worker 复用）后搬到这里；
 * TextureFactory 保留同名 re-export，对外 API 不变。
 */
export declare const PixelFormat: {
    readonly LUMINANCE_8: 1;
    readonly LUMINANCE_16: 2;
    readonly ALPHA: 3;
    readonly ALPHA_4_LUMINANCE_4: 4;
    readonly LUMINANCE_ALPHA: 5;
    readonly RGB_565: 6;
    readonly BGR565: 7;
    readonly RGB: 10;
    readonly BGR: 11;
    readonly ARGB: 12;
    readonly ABGR: 13;
    readonly BGRA: 14;
    readonly WEBP: 25;
    readonly RGBA: 28;
    readonly DXT1: 17;
    readonly DXT2: 18;
    readonly DXT3: 19;
    readonly DXT4: 20;
    readonly DXT5: 21;
    readonly CRN_DXT5: 26;
    readonly STANDARD_CRN: 27;
    readonly KTX2: 31;
    /** S3M 3.01 行标 GL 像素格式 */
    readonly PF_RGB8: 32849;
    readonly PF_RGBA8: 32856;
    readonly PF_RGB32F: 34837;
    readonly PF_RGBA32F: 34836;
};
/** S3M 3.01（行标）compressType 取值 */
export declare const TextureCompress: {
    readonly NONE: 0;
    /** 旧版 S3M ETC1 压缩类型标记 */
    readonly ETC1_LEGACY: 22;
    readonly DXT1_RGB: 33776;
    readonly DXT1_RGBA: 33777;
    readonly DXT3: 33778;
    readonly DXT5: 33779;
    readonly PVR: 35843;
    readonly ETC1: 36196;
    readonly ETC2: 37496;
    readonly ASTC_4x4: 37808;
    readonly ASTC_5x4: 37809;
    readonly ASTC_5x5: 37810;
    readonly ASTC_6x5: 37811;
    readonly ASTC_6x6: 37812;
    readonly ASTC_8x5: 37813;
    readonly ASTC_8x6: 37814;
    readonly ASTC_8x8: 37815;
    readonly ASTC_10x5: 37816;
    readonly ASTC_10x6: 37817;
    readonly ASTC_10x8: 37818;
    readonly ASTC_10x10: 37819;
    readonly ASTC_12x10: 37820;
    readonly ASTC_12x12: 37821;
    readonly WEBP: 38000;
    readonly CRN: 38001;
    readonly KTX2: 38002;
    /** 超图自定义扩展 */
    readonly CRN_DXT5: 50000;
};
/** 判定结果：`dxt*` 走块解码，`crn` 先转码成 DXT，`etc1/etc2/pvrtc/astc/ktx2` 走各自解码或直传，`raw` 走逐像素拷贝 */
export type TextureKind = 'dxt1' | 'dxt3' | 'dxt4' | 'dxt5' | 'crn' | 'webp' | 'ktx2' | 'etc1' | 'etc2' | 'pvrtc' | 'astc' | 'raw' | 'unknown';
/**
 * 判定一张纹理该走哪条解码路径。
 *
 * 顺序有讲究：先看 compressType（CRN / 行标枚举），再退回 pixelFormat——
 * v3.00 的 CRN 纹理 pixelFormat 是 13，先看 pixelFormat 会误判成 raw。
 */
export declare function resolveTextureKind(compressType: number, pixelFormat: number): TextureKind;
export declare function dxtPixelFormatOf(kind: TextureKind): number;
//# sourceMappingURL=TextureFormat.d.ts.map