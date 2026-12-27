import { type DecompressFn, type InflateFn } from './Decompress.js';
import type { ParsedTile } from './types.js';
/** 图集子区域，以及它绑定的几何顶点区间 */
export interface S3MSubTextureBinding {
    geoName: string;
    vertexOffset: number;
    vertexCount: number;
    /** 0 → uv，1 → uv2 */
    texUnitIndex: number;
}
export interface S3MSubTexture {
    subName: string;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
    bindings: S3MSubTextureBinding[];
}
/** 一张共享图集。data 为空表示数据在别的块里（requestNames 列出要去取的文件） */
export interface S3MBlockTexture {
    id: string;
    level: number;
    width: number;
    height: number;
    compressType: number;
    pixelFormat: number;
    data: Uint8Array | null;
    childTexNames: string[];
    requestNames: string[];
    subTexInfos: S3MSubTexture[];
    /** 拼图后为 false（数据自上而下），原始 DXT 图集为 true */
    flipY?: boolean;
    /** 已被 packAtlases 合并进一张大图 */
    packed?: boolean;
    /** 拼图集合签名，纹理缓存 key 用 */
    packKey?: string;
    /**
     * `subTexInfos` 的像素坐标相对于**当前**像素的倍数（默认 1）。
     * 换成整数倍高清图后置为倍数：rect 是归一化的，但 offset/width 是像素，
     * 不换算就会落在一半的位置上，平铺时逐格漂移。
     */
    rectScale?: number;
    /**
     * leaf 模式：像素是按 `subTexInfos` 把多张精灵贴出来的**自上而下 RGBA 画布**。
     * 与 `packed` 独立（可能只有一张图集、没进拼图），但行序/关 mip 的要求相同。
     */
    composed?: boolean;
    /** 组合画布的内容签名（`源#精灵名` 排序拼接）；拼进大图后并入 packKey 区分同 id 不同内容 */
    leafSig?: string;
}
export interface S3MBlockPageLod {
    rangeValue: number;
    rangeMode: number;
    boundingSphere: {
        center: {
            x: number;
            y: number;
            z: number;
        };
        radius: number;
    };
    childTile: string;
}
export interface S3MBlockTile extends ParsedTile {
    /** 容器版本的原始 float（2.1） */
    blockVersion: number;
    /** 块文件名（去掉 .s3mblock 后缀） */
    blockName: string;
    texturePackage: Record<string, S3MBlockTexture>;
}
export interface ParseBlockOptions {
    inflate?: InflateFn;
    decompress?: DecompressFn;
}
/**
 * 把拼图退回原始图集（`_fillExternalAtlases` 换高清图之前调用）。
 *
 * ★ 调用后 `tile.textures` / `tile.atlasRects` 会被清空 —— 它们描述的是**拼图**坐标系，
 *   而此刻像素已经退回单张图集，两者不再自洽。必须紧接着调用
 *   `rebuildBlockTextureState` 才能拿去渲染。清空而不是留着旧值，是为了让「忘了重拼」
 *   立刻表现为无贴图，而不是画面上莫名其妙的错位。
 */
export declare function unpackBlockTextures(tile: S3MBlockTile): boolean;
/**
 * 重算「纹理表 + 逐顶点矩形」。
 *
 * 调用时机：拼图状态刚变化过（首次解析、或换完高清图重拼）。两者必须一起重算 ——
 * `atlasRects` 是拼图坐标系，`textures` 是喂给渲染侧的 map，**不同步就是满屏雪花**
 * （见第十一轮事故）。
 */
export declare function rebuildBlockTextureState(tile: S3MBlockTile): void;
/** `.texblock` 里的一张图集图像（同一套排布的清晰版，没有自己的 subTexInfos） */
export interface S3MBlockAtlasImage {
    id: string;
    width: number;
    height: number;
    compressType: number;
    pixelFormat: number;
    data: Uint8Array;
}
/**
 * 解析独立的 `.texblock` 文件，返回**按段分组**的全部图像记录。
 *
 * 实测三种外层格式（判定顺序即优先级）：
 *
 * 1. **动态 pack（kMi 协议）**：`u32 count | u32 zippedLength[count] | 段[count]`，
 *    每段 = 普通容器。这是 TextureSharing leaf 模式引擎真正会拉的响应：
 *    `GET Tex_0_<code>.texblock?extratiles=Tex_0_000;Tex_0_009;…` —— extratiles 是
 *    **去扩展名**的 quadKey（带 `.texblock` 会被服务端解成别的内容），段顺序与之
 *    一一对应，官方 `kMi(buffer, quadKeyIndex)` 就是取第 i 段。
 *    守卫：count ≤ 256（官方 kMi 同限）且头部算术严丝合缝。
 * 2. **静态 pack**：`u32 count | (offset,length)[count] | 段`，段 = 单条
 *    `{nameLen|name|unzip|zip|zlib}` 条目（没有段头 count）。`Tex_0.texblock`
 *    （275 段）是这个格式 —— 但它只是离线索引，引擎并不请求它。
 * 3. **普通容器**：`u32 count | {nameLen|name|unzip|zip|zlib} × count`。
 *    `Tile_6_000000.texblock`（16 条记录）、`911305599.texblock`（1 条）属于这类。
 *
 * 段语义：pack 的第 i 段对应第 i 个请求名；容器整体算一段。
 * 记录 `id` = 条目名（如 `117_0.texblock`），leaf 组合时用它对 `subTexInfos.subName`。
 *
 * 容器不再只读第一条：旧实现把 `count` 之外的条目全扔了，多记录容器
 * （`Tile_6_000000` 这类）只能拿到第一张精灵。
 */
export declare function parseTexblockSegments(arrayBuffer: ArrayBuffer, options?: ParseBlockOptions): Promise<S3MBlockAtlasImage[][]>;
/**
 * 解析独立的 `.texblock` 子图集文件，扁平返回全部记录（`id` = 条目名）。
 *
 * 外层格式判定见 `parseTexblockSegments`；单记录文件与旧行为完全一致。
 */
export declare function parseS3MBlockTextureFile(arrayBuffer: ArrayBuffer, options?: ParseBlockOptions): Promise<S3MBlockAtlasImage[]>;
/** leaf 请求计划：把 `requestNames` 展开成官方 `_subRequestNames` 那样的子请求名 */
export interface TexblockRequestPlan {
    /** pack 基名（`Tex_0`）→ 该组子请求名（`Tex_0_000`…，保持出现顺序、组内去重） */
    packGroups: Map<string, string[]>;
    /** 普通文件名（去扩展名，如 `Tile_6_000000`） */
    plain: string[];
    /** 全部子请求名（packGroups 展开 + plain，整体去重） */
    names: string[];
}
/**
 * 展开 `requestNames` —— 逐字对应官方 `lM.prototype.createTexture` 里的 `_subRequestNames` 构造：
 *
 * - `yke(s)` = 第一个 `.` 之前的部分（`Tex_0.texblock#…` → `Tex_0`，`Tile_6_000000.texblock` → `Tile_6_000000`）；
 * - stem 首段是 `Tex` → 按 `#` 后的 3 位码展开成 `Tex_0_<code>`（**无 `#` 的 Tex 名不产生子请求**，官方如此）；
 * - 其它 → 直接用去扩展名的名字。
 *
 * 这些名字就是 pack 请求的 quadKey：`extratiles` 用 `;` 连接、**不带扩展名**。
 */
export declare function expandTexblockRequestNames(requestNames: readonly string[] | undefined): TexblockRequestPlan;
/** leaf 组合用的精灵：来自哪个子请求 + 记录本身 */
export interface LeafSprite {
    /** 子请求名（`Tex_0_000` / `Tile_6_000000`），内容签名用它区分「同名不同文件」 */
    source: string;
    image: S3MBlockAtlasImage;
}
export interface ComposedLeafAtlas {
    width: number;
    height: number;
    /** 像素或 4×4 DXT 块字节：RGBA 路径自上而下（compressType=0/pf=28），DXT 直拼路径为原始块流 */
    data: Uint8Array;
    /** 贴上了像素的 subName（按 subTexInfos 顺序） */
    matched: string[];
    /** 没拿到精灵的 subName —— 官方同样跳过（`S<0 && isLeaf → continue`），留透明 */
    missing: string[];
    /** 精灵尺寸与 rect 不一致的 subName（官方照样贴，记录供排查） */
    mismatched: string[];
    /** 内容签名：`源#记录名` 排序拼接，拼图 packKey 用它区分「同 id 不同内容」 */
    sig: string;
    /** 块级直拼保留的压缩格式（0 / undefined = RGBA8） */
    compressType?: number;
    /** 像素/块格式（28 = RGBA8，17 = DXT1，21 = DXT5） */
    pixelFormat?: number;
    /** 是否为 DXT 块级直拼产物 */
    compressed?: boolean;
}
/** 供调用方预判该 leaf 图集是否能走 DXT 块级直拼（可跳过无谓的 Worker RGBA 预解码） */
export declare function canComposeLeafAtlasCompressed(tex: Pick<S3MBlockTexture, 'width' | 'height' | 'subTexInfos'>, sprites: ReadonlyMap<string, LeafSprite>): boolean;
/**
 * leaf 组合：把多张精灵按 `subTexInfos` 的 offset 贴成整张图集画布。
 *
 * 与官方 `requestSubTextures` 的 leaf 分支等价：
 * - 记录按 `subName` 匹配 `subTexInfos`，没匹配上的精灵忽略、没精灵的 rect 留透明；
 * - 贴图用**精灵自己的宽高**（官方 `width:D= C.width`），rect 仍按 subTexInfos 的
 *   sub 宽高（渲染侧照旧），实测两者相等（比例 1.00×1.00）；
 * - 精灵是「左 2/3 base + 右 1/3 内联 mip 金字塔」的完整小图，原样整张贴入，
 *   StyleMaterial 的 `s3mAtlasLod` 2/3 采样公式直接适用（见 render/StyleMaterial.ts）；
 * - DXT 解码缓冲底朝上，逐行倒序贴入（与 `packAtlases` 同一约定），画布行 0 = 源图顶行。
 *
 * 返回 null = 没有任何 subName 命中 / 全部解码失败。
 */
export declare function composeLeafAtlas(tex: Pick<S3MBlockTexture, 'width' | 'height' | 'subTexInfos'>, sprites: ReadonlyMap<string, LeafSprite>): ComposedLeafAtlas | null;
export declare function parseS3MBlock(arrayBuffer: ArrayBuffer, options?: ParseBlockOptions): Promise<S3MBlockTile>;
export interface S3MBlockGroupSet {
    /** 每组 = 一层 LOD 瓦片（最粗在前） */
    tiles: S3MBlockTile[];
    /** 每组的瓦片名（去掉 .s3mblock 后缀），与 tiles 一一对应 */
    names: string[];
}
/**
 * 解析 S3MBLOCK 容器里的**全部**组。
 *
 * 一个 `.s3mblock` 文件不是"一块瓦片"，而是**一整棵 LOD 子树的打包**。实测
 * `6_01.s3mblock`（549 KB）里有 5 组：
 *
 * ```
 * 组0 6_01.s3mblock       rv=586.8  r=293.4  child=6_0100.s3mblock
 * 组1 6_0100.s3mblock     rv=1024.0 r=293.4  child=6_010000.s3mblock
 * 组2 6_010000.s3mblock   rv=1024.0 r=338.2  child=6_01000000.s3mblock / 6_01000001.s3mblock
 * 组3 6_01000000.s3mblock rv=1024.0 r=278.2
 * 组4 6_01000001.s3mblock rv=1024.0 r=278.2
 * ```
 *
 * childTile 指向的下一层**就在同一个文件里**，不是独立文件。只取第 0 组的话，
 * 4/5 的几何与它们那份精细图集全被丢掉 —— 画面上永远只有最粗一层的
 * "整栋楼缩略图"图集，这正是"官方是窗格立面、我们是整楼照片重复"的根源。
 */
export declare function parseS3MBlockGroups(arrayBuffer: ArrayBuffer, options?: ParseBlockOptions): Promise<S3MBlockGroupSet>;
//# sourceMappingURL=S3MBlockParser.d.ts.map