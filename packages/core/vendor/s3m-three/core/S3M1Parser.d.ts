import type { ParsedTile } from './types.js';
export interface ParseS3M1Options {
    inflate?: (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;
}
/** 是不是 S3M 1.x 容器（版本字节 0 或 1） */
export declare function isS3M1Buffer(buffer: ArrayBuffer): boolean;
export interface XmlGeode {
    geoName: string;
    matrix: number[];
}
export interface XmlLod {
    geodes?: XmlGeode[];
    geoNames: string[];
    matrix: number[];
    childTile: string;
    rangeMode: number;
    rangeValue: number;
    center: {
        x: number;
        y: number;
        z: number;
    };
    radius: number;
}
export declare function parseXmlLods(xml: string): XmlLod[];
/**
 * 按「字节/像素」反推 S3MPixelFormat。
 *
 * v1 头里那个 format 数字不能直接当 pixelFormat 用（实测恒为 14，而本库枚举里
 * 14 = BGRA = 4 字节/像素，照搬会把 0.5 字节/像素的数据当 4 字节读 → 满屏彩噪）。
 * 压缩格式与密度是一一对应的，所以用密度判定，并把原始数字留在告警里。
 */
export declare function pixelFormatOfBpp(bpp: number, rawFormat: number): number;
export declare function parseS3M1(arrayBuffer: ArrayBuffer, options?: ParseS3M1Options): Promise<ParsedTile>;
//# sourceMappingURL=S3M1Parser.d.ts.map