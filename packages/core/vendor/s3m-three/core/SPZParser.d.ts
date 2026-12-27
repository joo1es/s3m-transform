import type { ParsedTile } from './types.js';
/** 判断 ArrayBuffer 是否为 SPZ 文件（裸 NGSP 或 gzip 头部） */
export declare function isSPZBuffer(buffer: ArrayBuffer): boolean;
/**
 * 解析 .spz 缓冲区为标准 ParsedTile。
 * 若外层为 gzip 则先自动解压，并校验 "NGSP" 魔数。
 */
export declare function parseSPZ(arrayBuffer: ArrayBuffer): Promise<ParsedTile>;
//# sourceMappingURL=SPZParser.d.ts.map