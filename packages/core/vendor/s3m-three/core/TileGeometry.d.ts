/**
 * S3M 解析结果 → 纯数据几何组装（three 无关，主线程 / Worker 共用）
 *
 * 从 GeometryBuilder 拆出来的 CPU 密集段：顶点流解交错、法线计算、
 * 同材质合批合并（含 geode 矩阵变换）。产出是「PrimitiveData 列表」——
 * 每个 primitive 就是一份能直接包成 BufferGeometry 的 attribute 字典 + 索引，
 * three 对象（Mesh / 材质 / InstancedMesh）仍由渲染层的 GeometryBuilder 包装。
 *
 * 语义必须与原实现逐位一致（下游拾取 / 单体化 / 图集都依赖）：
 *   - attribute 省缺补默认：aColor 补白、aBatchId 补 -1、无 index 走 drawRange；
 *   - 点云骨架（无索引包）补一个 primitiveType=1 的伪包；
 *   - 合批只在 primitiveType=4 且 batching 开启时做，棱线包与实例化网格单独摆放；
 *   - 合并时矩阵变换用列主序 mat4（S3M 与 three elements 布局一致），
 *     法线用上 3x3 的逆转置并归一化。
 */
import type { ParsedTile, VertexAttribute } from './types.js';
import { type TileAnchorLike, type TileCenterLike } from './BakeMercator.js';
/**
 * S3M 规范里 `DrawPrimitiveType` 的两个特殊值（原住 GeometryBuilder，随组装层
 * 下沉到 core —— 渲染层从这里 re-export，对外 API 不变）：
 *   13 = 数据自带的「棱线包」—— 索引是线段对，不是三角形（把 13 当三角形画，
 *        每条棱线都会被连成一根几十上百米的尖刺）；
 *   1  = 点云包。索引是点序号，画成三角面就是满屏彩色尖刺。
 */
export declare const LINE_PRIMITIVE = 13;
export declare const POINT_PRIMITIVE = 1;
/** 解交错后的属性流：数组 + 分量数 + 是否归一化（对应 THREE.BufferAttribute 三参） */
export interface PlainAttribute {
    array: Float32Array | Int8Array | Uint8Array | Int16Array | Uint16Array | Uint32Array;
    components: number;
    normalized: boolean;
}
/** @internal 单测探针：观测模块级法线累加 scratch 当前驻留长度 */
export declare function _getNormAccumScratchLength(): number;
/** 非交错整段铺开 / 交错逐元素抽取（原 toBufferAttribute 的数据部分） */
export declare function deinterleave(attr: VertexAttribute): PlainAttribute;
/**
 * 将非标准独立三角形面片图元展开为标准 TRIANGLES（primitiveType = 4）索引：
 *   5 = TRIANGLE_STRIP（奇数三角形翻转绕向，剔除退化三角形）
 *   6 = TRIANGLE_FAN（首顶点为扇心）
 *   8 = QUAD_STRIP（相邻顶点对拼成两个三角形）
 *   9 = QUAD_LIST（每 4 顶点拆成两个三角形）
 *  10 = POLYGON（按凸多边形扇形三角化）
 * 有索引与无索引均支持；非上述类型原样返回。
 */
export declare function triangulatePrimitive(primitiveType: number, rawIndex: Uint16Array | Uint32Array | null, vertexCount: number): {
    primitiveType: number;
    index: Uint16Array | Uint32Array | null;
    indexCount: number;
};
export interface BoundsData {
    boxMin: [number, number, number];
    boxMax: [number, number, number];
    sphereCenter: [number, number, number];
    sphereRadius: number;
}
/** 等价 BufferGeometry.computeBoundingBox / computeBoundingSphere 的数学部分 */
export declare function computeBounds(position: ArrayLike<number>, vertexCount: number, stride?: number): BoundsData;
/** 一个 primitive 的属性字典：键即 geometry attribute 名，数组/分量/归一化齐备 */
export interface PrimitiveAttributes {
    position: PlainAttribute;
    normal?: PlainAttribute;
    tangent?: PlainAttribute;
    uv?: PlainAttribute;
    uv1?: PlainAttribute;
    aColor: PlainAttribute;
    aSecondColor?: PlainAttribute;
    aBatchId: PlainAttribute;
    aAtlasRect?: PlainAttribute;
    aAtlasRect1?: PlainAttribute;
    aSecUv?: PlainAttribute;
    /**
     * uv 第三分量（文件里的 `custom0`，官方 `aTextureCoordMatrix`）。
     * 只有存在该流时才产生；解码语义见 core/TexCoordZ.ts。
     */
    aTexCoordZ?: PlainAttribute;
    /** 第二套纹理（烘焙阴影图 unit1）的压缩图集矩阵分量（来自 2 分量 TextureCoordMatrix 的 .y） */
    aSecTexCoordZ?: PlainAttribute;
    /** 逐顶点精确 Web 墨卡托偏移（Issue #15） */
    aMercatorOffset?: PlainAttribute;
    /** S3M 3.0 骨骼蒙皮关节索引（SkinnedJoint_0，4 分量 u16） */
    skinIndex?: PlainAttribute;
    /** S3M 3.0 骨骼蒙皮权重（SkinnedWeight_0，4 分量 f32） */
    skinWeight?: PlainAttribute;
}
export interface PrimitiveData {
    /** 首个候选骨架名（userData.skeletonName） */
    skeletonName: string;
    /** 参与合并的 geoPackage 键（主线程重建 geoRef / geoByBatchId） */
    geoNames: string[];
    primitiveType: number;
    passNames: string[];
    /** geode 矩阵（列主序 16 个数）或 null */
    matrix: number[] | null;
    /** 对应的 Geode / Patch 序号（供 S3MAnimationPlayer 按 patchIndex 绑定） */
    patchIndex?: number;
    vertexCount: number;
    indexCount: number;
    attributes: PrimitiveAttributes;
    index: Uint16Array | Uint32Array | null;
    bounds: BoundsData;
    /** 合批前候选数（>1 表示是合并产物） */
    batchedFrom?: number;
}
export interface TileGeometryStats {
    vertices: number;
    instanced: number;
    edgeLines: number;
    /** 合批前独立网格数（batching 生效时 > meshes） */
    originalMeshes?: number;
    /** 被剔除的「同单体共面重复」三角形数（数据自重叠，见 dropCoincidentTriangles） */
    deduped?: number;
    skipped: string[];
}
export interface TileGeometryData {
    primitives: PrimitiveData[];
    stats: TileGeometryStats;
}
export interface AssembleOptions {
    /** 是否对 primitiveType=4 的三角面做瓦片内同材质合批（默认 true） */
    batching?: boolean;
    /**
     * 是否剔除「同单体、同位置、同绕向」的共面重复三角形（默认 true）。
     *
     * 开：修掉数据自重叠造成的斜向摩尔纹（`3D-BIMbuilding-2` 实测单 geo 有 1/3 重复）。
     * 关：完全不碰索引，一个循环都不跑 —— 数据本来没问题、又不想付这份 CPU 时用。
     *
     * 注意这份开销按三角形数线性增长（10 万三角形约 90 ms），在 Worker 里跑不占主线程；
     * `useWorker: false` 或 Worker 崩溃降级时它落在主线程上。
     */
    dedupeCoincident?: boolean;
    /** 是否烘焙精确 Web 墨卡托偏移（Issue #15） */
    bakeMercator?: boolean;
    tileAnchor?: TileAnchorLike;
    tileCenter?: TileCenterLike;
    vertexAttributeDescript?: unknown;
    /**
     * 是否启用硬件归一化顶点属性压缩（默认 false = 保持 Float32，严守不变式①）：
     *   - `aColor`：`Uint8Array × 4` normalized（16 B → 4 B/顶点，省 75%）
     *   - `normal`：`Int16Array × 3` normalized（12 B → 6 B/顶点，省 50%，精度 ~0.002°）
     *   - `aBatchId`：全部在 Int16 范围时用 `Int16Array`（4 B → 2 B/顶点，省 50%，超限自动回退 Float32）
     * WebGL2 顶点输入阶段由硬件免费解包，不增加着色器指令，可显著压低倾斜摄影/BIM 的显存与 Worker 传输体积。
     */
    compressAttributes?: boolean;
}
export declare function dropCoincidentTriangles(index: Uint16Array | Uint32Array, positions: ArrayLike<number>, batchIds: ArrayLike<number> | null, quantum?: number, stride?: number): {
    index: Uint16Array | Uint32Array;
    dropped: number;
};
/**
 * 瓦片几何组装入口。与 GeometryBuilder 的摆放/分组逻辑逐位对齐，
 * 但只产出纯数据 —— three 包装在渲染层。
 */
export declare function assembleTileGeometry(tile: ParsedTile, options?: AssembleOptions): TileGeometryData;
//# sourceMappingURL=TileGeometry.d.ts.map