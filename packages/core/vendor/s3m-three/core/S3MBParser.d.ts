/**
 * S3MB 瓦片解析器（S3M 1.0 / 2.0 / 3.0）
 *
 * 实现依据：SuperMap/s3m-spec 官方 S3M_SDK/S3M_JS/S3M_module/S3MParser/S3ModelParser.js
 * （Apache-2.0）+ Specification/S3MB/S3MBBinary.md。
 *
 * 与官方实现的差异：
 *   1. 不依赖 Cesium —— 输出纯数据对象，几何上传交给渲染层。
 *   2. 修复了官方 v3 非压缩分支把整个 ArrayBuffer（含文件头）当数据流的缺陷。
 *   3. Draco 点云 / MeshOpt 几何压缩都用内联 wasm 解码器还原，与标准骨架同路输出。
 */
import { BinaryReader } from './BinaryReader.js';
import { type DecompressFn, type InflateFn } from './Decompress.js';
import { setDracoDecoderLoader } from './Draco.js';
import { setCrunchDecoderLoader } from './CRNDecode.js';
export { setDracoDecoderLoader, setCrunchDecoderLoader };
export { setZstdDecompressor, decompressLZ4Frame, type DecompressFn, type InflateFn } from './Decompress.js';
export { parseSPZ, isSPZBuffer } from './SPZParser.js';
export { setKTX2TranscoderLoader, parseKTX2Container, decodeKTX2 } from './KTX2Decode.js';
export { setASTCDecoder } from './TextureDecode.js';
export { projectToLonLat, isSupportedProjectedEpsg, registerCrsConverter } from './CrsProjection.js';
import type { GeoPackageEntry, GroupNode, ParsedTile, VertexAttribute, VertexPackage } from './types.js';
export declare const S3M_VERSION: {
    readonly V1: 1;
    readonly V2: 2;
    readonly V3: 3;
};
export declare const VertexTag: {
    readonly UNKNOWN: 0;
    readonly STANDARD: 1;
    readonly COMPRESSED: 2;
    readonly DRACO: 3;
};
export declare const VertexTagV3: {
    readonly STANDARD: 0;
    readonly DRACO: 1;
    readonly MESHOPT: 2;
};
export interface ParseOptions {
    /** 自定义 zlib 解压实现，默认用 DecompressionStream('deflate')；Node 下传 zlib.inflateSync */
    inflate?: InflateFn;
    /** 自定义通用容器解压（覆盖全部非 0 的 compressedType，如 gzip / LZ4 / Zstd） */
    decompress?: DecompressFn;
    /** 逐段追踪偏移，调试解析用 */
    trace?: (section: string, detail?: unknown, offset?: number) => void;
    /** config.json 声明的顶点属性描述清单（用于语义重映射与维度判定） */
    vertexAttributeDescript?: unknown;
}
/**
 * pageLOD 条目序列（无 streamSize 前缀）。
 * 经典 s3mb 的 groupNode 与 S3MBLOCK 的 shell 段共用这一段。
 */
export declare function parseGroupNodeEntries(r: BinaryReader, version: number): GroupNode;
export declare function parseGroupNode(r: BinaryReader, version: number): GroupNode;
/** @internal 仅供单测喂合成 buffer：畸形长度字段的上限校验 */
export declare function parseVertex(r: BinaryReader, vp: VertexPackage): void;
/**
 * 实例化信息。官方按 dimension 分派：
 *   16    → 每实例一个 4x4 矩阵（另有 2/4 字节 per-instance 前缀，v3 与 v1/v2 不同）
 *   17/29 → 每实例一个矩阵 + 颜色
 * 其余情况按 dimension * count * 4 字节整体跳过。
 *
 * 导出**仅供单测**直接喂合成 buffer（不进 `index.ts`，不属于公共 API）。
 */
export declare function parseInstanceInfo(r: BinaryReader, vp: VertexPackage, version: number): void;
export { applyCustomAttributeSemantics } from './CustomAttributes.js';
/** @internal 仅供单测喂合成 buffer：属性扩展的 dtype 分派 */
export declare function parseVertexAttrExtension(r: BinaryReader, vp: VertexPackage): VertexAttribute[];
/**
 * 骨架条目序列（count 已由调用方语境决定是否读过）。
 * 经典 s3mb 与 S3MBLOCK 的骨架段都长这样，区别只是外层有没有 streamSize / 附加流。
 */
export declare function parseSkeletonEntries(r: BinaryReader, version: number, trace?: ParseOptions['trace'], options?: ParseOptions): Promise<Record<string, GeoPackageEntry>>;
export declare function parseSkeletons(r: BinaryReader, version: number, trace?: ParseOptions['trace'], options?: ParseOptions): Promise<Record<string, GeoPackageEntry>>;
/**
 * 单体化信息。非实例化数据里每个单体对应一段连续的顶点区间，
 * 这里把它展开成逐顶点的 batchId 属性，渲染层可直接做 GPU picking。
 */
export declare function parsePickInfo(r: BinaryReader, options: number, geoPackage: Record<string, GeoPackageEntry>, version: number): Record<string, unknown> | null;
/**
 * 单体化条目序列（无 flags / streamSize 前缀）。
 * 经典 s3mb 在流内自带 streamSize；S3MBLOCK 的段目录里没有，由调用方按目录切好传入。
 */
export declare function parsePickInfoEntries(r: BinaryReader, geoPackage: Record<string, GeoPackageEntry>, version: number, 
/** 段末偏移（含）；缺省 = 读到 Buffer 末尾。缺几何体时用它兜底跳过本段 */
endOffset?: number): Record<string, unknown>;
/**
 * 容器层面的永久错误（格式不认识、重试一万次也不会变好）。
 * 瓦片调度看到 permanent 就不再退避重试，免得反复重下一整块瓦片。
 */
export declare class S3MFormatError extends Error {
    readonly permanent = true;
    constructor(message: string);
}
export declare function parseS3MB(arrayBuffer: ArrayBuffer, options?: ParseOptions): Promise<ParsedTile>;
export type { VertexAttribute };
//# sourceMappingURL=S3MBParser.d.ts.map