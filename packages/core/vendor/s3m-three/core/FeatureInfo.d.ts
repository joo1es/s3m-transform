/**
 * 单体属性提取
 *
 * S3M 的 `pickInfo` 是「SMID → batchId + 顶点区间」的映射，本身不带业务属性
 * （OSGB 转 S3M 的数据通常没有属性表）。所以这里做两件事：
 *   1. 反查 SMID —— 这是和 iServer 侧数据对齐的唯一标识；
 *   2. 从几何直接算出可信的派生属性（高度、基底高程、外接盒、三角面数、楼层估算）。
 *
 * 派生属性是「算出来的」而不是「查出来的」，所以每一项都标注了计算口径，
 * 避免使用者误以为是业务数据。
 */
import type { BufferGeometry } from 'three';
import type { FeatureAttributes, GeoPackageEntry, PickEntry, PickSegment, SegmentBox } from './types.js';
/** 楼层估算用的默认层高（米） */
export declare const DEFAULT_FLOOR_HEIGHT = 3.2;
/**
 * 单体的控制位。
 *
 * 顶点区间型单体用 `batchId`（写进 `aBatchId`），实例化型用 `instanceBatchId`
 * （写进 `aInstanceBatchId`）。两者都走「每网格一张状态纹理」，所以对上层是同一个概念。
 */
export declare function pickEntryId(entry?: PickEntry | null): number;
/** 实例化几何里「实例序号 → 单体」的反查表 */
export interface InstanceFeature {
    smid: number;
    /** 控制位（状态纹理下标） */
    batchId: number;
}
export declare function buildInstanceLookup(pickInfo?: Record<number, PickEntry> | null): Map<number, InstanceFeature>;
export declare function resolveFeature(geo: GeoPackageEntry | undefined, batchId: number): {
    smid: number | null;
    segments: PickSegment[];
};
/**
 * 统计单体顶点区间包围盒 + 该单体自身的三角面数。
 * @param countTriangles 为 false 时跳过全量索引扫描（仅需包围盒时省去 Uint8Array 分配与 O(T) 遍历）
 */
export declare function measureSegments(geometry: BufferGeometry | undefined, segments: PickSegment[], countTriangles?: boolean): SegmentBox | null;
/** 组装给 UI 展示的属性对象 */
export declare function buildAttributes(args: {
    smid: number | null;
    box: SegmentBox | null;
    triangles: number;
    floorHeight?: number;
}): FeatureAttributes;
//# sourceMappingURL=FeatureInfo.d.ts.map