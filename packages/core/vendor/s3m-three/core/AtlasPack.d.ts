/**
 * 把「一个块里的多张图集」合并成一张。
 *
 * 为什么必须合并：S3MBLOCK 的一个 geo（= 一个网格）里，不同顶点区间可以绑定到**不同的图集**
 * （实测 41_00.s3mblock 里 6 张图集，尺寸 120x144 / 192x128 / 216x288 …，各自的 subTexInfo
 * 绑定不同的 vertexOffset 区间）。而我们的材质只有一个 `map`，只能喂一张图 ——
 * 其它图集那部分顶点就会拿着「自己图集里的归一化坐标」去采另一张图集，采到的是完全无关的
 * 内容（表现就是墙上贴着别处的立面照）。
 *
 * 官方用的是纹理数组（着色器里 `atlas_batchTable_xywh(batchId, batchTextureAtlas, …)` +
 * `uTexAtlasDim` 复数形式），每个 batch 自己带图集序号。这里用等价但更省事的做法：
 * 解析阶段把所有图集按「货架」拼进一张大图，rect 全部换算到这张大图的坐标系，
 * 于是单张 map 就够用了。
 *
 * 坐标系约定：拼图按**自上而下**的行序存放，并让纹理 `flipY = false`，
 * 也就是 UV 的 v=0 对应图片顶行 —— 这样 rect 的 y 直接用 `offsetY / height` 即可。
 */
interface AtlasLike {
    id?: string;
    width: number;
    height: number;
    pixelFormat: number;
    compressType: number;
    data?: Uint8Array | null;
}
export interface PackedAtlases {
    width: number;
    height: number;
    data: Uint8Array;
    /** 图集 id → 它在拼图里的左上角像素坐标 */
    offsets: Map<string, {
        x: number;
        y: number;
    }>;
    /** 块级直拼保留的压缩格式（0 / undefined = RGBA8） */
    compressType?: number;
    /** 像素/块格式（28 = RGBA8，17 = DXT1，21 = DXT5） */
    pixelFormat?: number;
    /** 是否为压缩块直拼产物（避免 compressType=0 的 DXT1 被误判为 RGBA8） */
    compressed?: boolean;
}
/** 解码出的图集图像 + 行序约定 */
export interface DecodedAtlasImage {
    rgba: Uint8Array;
    /**
     * `true` = 缓冲已是自上而下（v=0 顶行），直接拷；
     * `false` = 底朝上（DXT 解码输出即是：源第 sy 行写到 height-1-sy），贴进画布要逐行倒序。
     */
    topDown: boolean;
}
/**
 * 解出图集图像。非 DXT 且非「已经是解好的 RGBA」时返回 null。
 *
 * - `compressType=0 + pixelFormat=28`（leaf 组合画布 / 拼图产物）：本来就是自上而下 RGBA，原样返回；
 * - DXT 族：走 `DXTTextureDecode`，输出按仓库约定是**底朝上**的（见 packAtlases 的行序注释）。
 */
export declare function decodeAtlasImage(tex: AtlasLike): DecodedAtlasImage | null;
/**
 * 把一张 RGBA 图像按行拷入目标画布；`topDown=false`（DXT 解码输出底朝上）时逐行倒序，
 * 使目标画布行 0 统一对应源图顶行。
 */
export declare function blitRgba(dst: Uint8Array, dstW: number, dstX: number, dstY: number, src: Uint8Array, srcW: number, srcH: number, copyW: number, copyH: number, topDown: boolean): void;
/**
 * 合并一个块里的全部图集。只有一张图集时返回 null（没必要合并，也避免多一次解码）。
 *
 * 优先走 **DXT 块级直拼**：当全部成员都是同一种 DXT1/DXT5 格式且宽/高均为 4 的倍数时，
 * 直接按 4×4 压缩块行拷贝到目标画布 —— 零 CPU 解压、显存与堆内存仅为 RGBA 的 1/4~1/8，
 * 像素与行序（WebGL `compressedTexImage2D` 与 `flipY=true` 解码回退）均与 RGBA 拼图逐字节一致。
 */
export declare function packAtlases(tp: Record<string, AtlasLike>): PackedAtlases | null;
export {};
//# sourceMappingURL=AtlasPack.d.ts.map