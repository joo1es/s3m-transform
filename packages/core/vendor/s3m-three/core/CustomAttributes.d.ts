import type { VertexAttribute, VertexPackage } from './types.js';
/**
 * LAS / ASPRS 标准点云分类色带（0~18，其余回退 0 号中性灰）。
 *
 * Draco 与 MeshOpt 点云分类服务（如 3D-PointCloudClassific / 3D-DianYunFenLei）
 * 常不含真实 RGB 顶点色（缺失或全黑占位 `[0, 0, 0, 255]`），颜色语义全在 `classification` /
 * `PointCloudClassCode` 中，由此单一色带统一烘成顶点色。
 */
export declare const POINT_CLOUD_CLASS_COLORS: ReadonlyArray<readonly [number, number, number]>;
/**
 * 从 `classification` / `PointCloudClassCode` 原始顶点属性解码每个点的 ASPRS 分类码，
 * 并烘成 RGBA8 顶点色数组（供无色或全黑占位色点云兜底着色）。
 *
 * 兼容两类存储形态：
 * - MeshOpt `POINT_CLASSIFICATION`：4 字节 IEEE-754 float 打包为 `dtype='u8', components=4`；
 * - 标准 / Draco：1 分量 `f32` / `u8` / `u16` / `u32` / `i16` / `i32`。
 */
export declare function decodePointClassificationRgba8(attr: VertexAttribute, vertexCount: number): Uint8Array | null;
/**
 * 根据 descript（来自瓦片内嵌或 config.json 的 vertexAttributeDescript）
 * 将 custom 扩展属性槽（如 custom0, custom1...）重命名为实际的语义名（如 VertexWeight, TextureCoordMatrix）。
 */
export declare function applyCustomAttributeSemantics(vp: VertexPackage, extAttrs?: VertexAttribute[], configDescript?: unknown): void;
//# sourceMappingURL=CustomAttributes.d.ts.map