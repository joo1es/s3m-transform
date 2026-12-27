/**
 * S3M v3 MeshOpt 几何压缩（Skeleton 的 MeshOpt 分支）
 *
 * 结构不是照着规范写的 —— 规范里的 CompressedDataPackage 描述已经落后于 v3.01 的实际数据，
 * 这里的布局是从真实瓦片逐字节标定出来的（见下方字段注释里的实测值）。
 *
 * 与官方 S3M_JS SDK 的差异：
 *   1. 官方 `parseMeshOptSkeleton` 在描述字符串后会多推进 4 字节，导致后续索引包全部错位
 *      （实测 v3.01 数据必然崩在 parseMeshOpIndexPackage）。这里按数据实际布局读。
 *   2. 官方把「源字节长度」当 meshopt 的 filter 参数传进去，等于不滤波；
 *      这里 normals 走八面体解码，UV/位置按各自的量化常量还原成 float。
 *
 * 量化公式（用 OBB 反推验证过，误差 0）：
 *   position = minVerticesValue + uint16 * vertCompressConstant
 *   texcoord = minTexCoordValue[i] + uint16 * texCoordCompressConstant[i]
 *   normal   = octDecode(int16 / 32767)
 */
import { type BinaryReader } from './BinaryReader.js';
import type { IndexPackage, VertexPackage } from './types.js';
import type { MeshoptDecoder } from '../vendor/meshopt_decoder.module.js';
/** 顶点语义是位标记，不是枚举序号 */
export declare const MeshOptSemantic: {
    readonly POSITION: 1;
    readonly POSITION_W: 2;
    readonly NORMAL: 4;
    readonly TANGENT: 8;
    readonly TEXCOORD0: 16;
    readonly TEXCOORD1: 32;
    readonly COLOR: 64;
    readonly COLOR1: 128;
    readonly CUSTOM0: 512;
    readonly CUSTOM1: 1024;
    readonly POINT_CLASSIFICATION: 65536;
    readonly GS_SCALE: 131073;
    readonly GS_ROTATION: 131074;
};
/**
 * 懒加载 meshoptimizer（wasm 内联，约 22KB）。
 * 只有真正遇到 MeshOpt 瓦片时才会拉起来，v1/v2 与标准 v3 不受影响。
 */
export declare function loadMeshoptDecoder(): Promise<MeshoptDecoder>;
export interface MeshOptBlockInfo {
    vertexCount: number;
    compressOptions: number;
    /** 位置量化：value = min + uint16 * scale */
    minVertices: [number, number, number];
    vertScale: number;
    /** 两套纹理坐标量化常量 */
    texCoordScale: Array<[number, number]>;
    texCoordOffset: Array<[number, number]>;
    /** 各语义的解码字节数，便于排查 */
    streams: Array<{
        semantic: string;
        bytes: number;
        stride: number;
    }>;
}
/**
 * 读取一个 MeshOpt 压缩的 Skeleton，以及**内嵌在块之间的索引包**。
 *
 * 二进制布局（v3.01 实测）：
 * ```
 * uint32  compressOptions            // 0x13 = Position | Normal | TexCoord
 * uint32  blockCount                 // 实测 1 或 2
 *   ↑ 下面整段重复 blockCount 次：
 *   uint32  vertexCount
 *   float32 vertCompressConstant
 *   float64 minVerticesValue.xyz
 *   float64 texCoordCompressConstant[0].xy
 *   float64 minTexCoordValue[0].xy
 *   float64 texCoordCompressConstant[1].xy
 *   float64 minTexCoordValue[1].xy
 *   int32   attrCount
 *     int32  semantic                // 位标记
 *     int32  customId                // 仅 Custom0/Custom1/GSScale/GSRotation
 *     int32  compressedSize
 *     byte   data[compressedSize]
 *     pad4
 *   String  descript                // {"TextureCoordMatrix":1,"VertexWeight":0}
 *   pad4
 *   IndexPackage[]                  // ← 每块各带一份，不是所有块之后再统一放
 * ```
 *
 * 注意最后一行：blockCount > 1 时索引包夹在块与块之间。之前按「读完所有块再读索引包」
 * 处理，会把第一块的索引包当成第二块的块头，读出天文数字的 compressedSize。
 *
 * 多块是同一份几何的拆分，这里把各块属性按顺序拼成一条流，并把各块索引加上
 * 顶点基数偏移，对外仍是一份顶点缓冲 + 多组索引包，下游无需改动。
 */
export declare function parseMeshOptGeometry(r: BinaryReader, vp: VertexPackage): Promise<{
    info: MeshOptBlockInfo;
    indexPackages: IndexPackage[];
}>;
export declare function parseMeshOptIndexPackages(r: BinaryReader): Promise<IndexPackage[]>;
//# sourceMappingURL=MeshOpt.d.ts.map