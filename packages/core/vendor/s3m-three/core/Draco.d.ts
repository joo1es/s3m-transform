/**
 * S3M v3 Draco 几何压缩（Skeleton 的 Draco 分支）
 *
 * 与 MeshOpt 一样，这里的布局不是照规范写的 —— 规范里的 Draco 分支描述和实际数据
 * 对不上，字段顺序是从真实瓦片逐字节标定出来的（两个瓦片 5 个骨架完全一致，
 * 且用 payloadSize / dracoSize / "DRACO" magic / skeletonStreamSize 四重自校验）。
 *
 * 二进制布局（v3.01 实测，偏移以 tag 字段之后为 0）：
 * ```
 * u32  payloadSize          // 覆盖 [本字段之后 .. 条目末尾 OBB 之前]
 * u32  unknown = 32         // 实测恒 32，语义未知
 * i32  posUniqueId          // draco 属性 uid，POSITION；-1 = 无
 * i32  normalUniqueId       // -1 = 无
 * i32  colorUniqueId        // -1 = 无
 * i32  secondColorUniqueId
 * u32  texCoordCount        // 自定义属性个数，实测 3
 * i32  texCoordUniqueIds[texCoordCount]   // 各自定义属性的 draco uid
 * u32  vertexAttrCount      // 实测恒 0
 * u32  dracoSize
 * byte draco[dracoSize]     // 标准 draco 比特流，开头 5 字节是 "DRACO" magic
 * pad4
 * String descript           // {"PointCloudClassCode":2,"PointCloudIntensity":1,"VertexWeight":0}
 * pad4
 * f64  obb[12]              // ← 由调用方 parseSkeletonEntries 统一按条目末尾读
 * ```
 *
 * descript 的 value 是「自定义属性在 texCoordUniqueIds 里的下标」：
 * VertexWeight→uid2(float 高度)、PointCloudIntensity→uid3、PointCloudClassCode→uid4。
 * uid1 没被 descript 引用（实测是 0~29 的 uint32，用途不明）。
 *
 * 官方 SDK 的 `parseDracoSkeleton` 字段顺序不一样（多了 materialCount，且
 * `version === 3` 的判定对 3.01 瓦片不成立），实际解析不了这个服务，所以以实测为准。
 */
import { type BinaryReader } from './BinaryReader.js';
import type { IndexPackage, VertexPackage } from './types.js';
import type { DracoModule } from '../vendor/draco_decoder.module.js';
/**
 * 注入外部 Draco 解码器加载函数（例如从业务自身 CDN 按需拉取，以便在自定义打包中剥离内联 Wasm）；
 * 传 `null` 恢复默认的按需内联加载。默认未注入时行为与旧版逐字一致。
 */
export declare function setDracoDecoderLoader(loader: (() => Promise<DracoModule>) | null): void;
/**
 * 懒加载 Draco 解码器（默认 wasm 内联，约 266KB）。
 * 只有真正遇到 Draco 瓦片时才会编译，标准 / MeshOpt 瓦片不受影响。
 */
export declare function loadDracoDecoder(): Promise<DracoModule>;
/** @internal 仅供单测：颜色归一化（u8/u16/u32/f32 × RGB/RGBA） */
export declare function decodeColorRgba8(raw: Float32Array | Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array, numPoints: number, comps: number): Uint8Array;
/**
 * 读取一个 Draco 压缩的 Skeleton。
 *
 * 点云没有索引包（顶点即点），但渲染层是「有 indexPackages 才建几何」，
 * 所以这里合成一个 primitiveType = 1 的空点包，让下游走 THREE.Points 路径。
 *
 * 包围盒不在这里读：调用方 parseSkeletonEntries 统一按 skeletonStreamSize
 * 定位到条目末尾的 OBB，各分支行为保持一致。
 */
export declare function parseDracoGeometry(r: BinaryReader, vp: VertexPackage): Promise<IndexPackage[]>;
//# sourceMappingURL=Draco.d.ts.map