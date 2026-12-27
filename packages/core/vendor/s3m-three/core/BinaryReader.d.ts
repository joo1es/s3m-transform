/**
 * S3M 二进制读取器
 *
 * 约定全部来自 SuperMap/s3m-spec 的 S3ModelParser.js（Apache-2.0）：
 *   - 小端字节序
 *   - String = uint32 字节长度 + UTF-8 字节（无结尾 0）
 *   - 多处需要按 4 字节对齐，且对齐基准点不同（绝对偏移 / 流起点）
 */
import type { AttrDType, BoundingBox, Vec3, VertexAttribute, VertexPackage } from './types.js';
export declare class BinaryReader {
    readonly buffer: ArrayBuffer;
    readonly base: number;
    readonly view: DataView;
    offset: number;
    private readonly _decoder;
    constructor(buffer: ArrayBuffer, byteOffset?: number, byteLength?: number);
    get remaining(): number;
    u8(): number;
    u16(): number;
    u32(): number;
    i32(): number;
    f32(): number;
    f64(): number;
    /**
     * 越界检查的统一点。
     *
     * 之前这些方法都按 `this.buffer.byteLength` 切片，而 `view` 可能只是 buffer 的一段
     * （`subReader` 切出来的段）。畸形长度字段一旦越过段尾，就会**静默**读进相邻段的
     * 字节 —— 解析不报错、结果全错。这里统一按 `view.byteLength` 判，越界当场抛。
     */
    private _need;
    /** 返回原始字节视图（不拷贝，生命周期绑定底层 buffer） */
    bytes(n: number): Uint8Array;
    /** 返回拷贝，用于纹理等需要脱离源 buffer 的数据 */
    bytesCopy(n: number): Uint8Array;
    string(): string;
    skip(n: number): void;
    /**
     * 4 字节对齐。rel 是对齐基准在流中的偏移，默认 0（即整个流起点）。
     * 纹理流用的是「纹理流起点」而不是文件起点，所以要显式传。
     *
     * 对齐量夹在段尾：流末尾本来就可能不满 4 字节，补齐越界不是错误。
     */
    align4(rel?: number): void;
    vec3f64(): Vec3;
    strings(count: number): string[];
    /** 切出长度 `size` 的子视图并将当前偏移向前推进 `size` 字节 */
    subReader(size: number): BinaryReader;
    boundingBox(): BoundingBox;
}
/** 默认 zlib 解压（文件头 78 9C / 78 DA）；浏览器与 Node 18+ 均可用 */
export declare function defaultInflate(bytes: Uint8Array): Promise<Uint8Array>;
export declare function safeJson(s: string): unknown;
export declare function pushVertexAttr(vp: VertexPackage, semantic: string, data: Uint8Array, components: number, stride: number, offset?: number, divisor?: number, dtype?: AttrDType, locationKey?: string): VertexAttribute;
/** 列主序 mat4 是否为单位阵（空值视为单位阵） */
export declare function isIdentity4(m: number[] | null | undefined): boolean;
/** 抓第一个 `<Tag>text</Tag>` 叶子文本（支持命名空间前缀） */
export declare function xmlTag(scope: string, name: string): string | null;
export declare function xmlAllTags(scope: string, name: string): string[];
/** 抓第一个 `<Tag>...</Tag>` 块体（可含子标签） */
export declare function xmlBlock(scope: string, name: string): string | null;
export declare function xmlBlocks(scope: string, name: string): string[];
//# sourceMappingURL=BinaryReader.d.ts.map