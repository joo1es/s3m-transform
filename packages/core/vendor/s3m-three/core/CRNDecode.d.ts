/**
 * CRN（crunch）纹理 → DXT 块数据
 *
 * S3M 的 `pixelFormat` 26 / 27 都是 CRN 容器（`CRN_DXT5` / `STANDARD_CRN`）：
 * 里面不再是裸 DXT 块，而是 crunch 自己的一套熵编码，必须先转码回 DXT 才能上传。
 * iServer 在「纹理压缩 = CRN_DXT5」时会把整包纹理都压成这个格式，所以这不是边角情况。
 *
 * 官方 SDK 走的是同一套 wasm（见 src/vendor/crunch_decoder.module.js），
 * 这里只做一件事：把 S3M 的裸块交给 wasm，拿回 DXT 字节，再交回现有的 DXT 解码链路。
 */
import type { CrunchModule } from '../vendor/crunch_decoder.module.js';
export interface CRNResult {
    width: number;
    height: number;
    /** CRN 里打包的 mip 层数（我们只取第 0 层，其余交给 three 生成） */
    levels: number;
    /** 1 / 3 / 5 */
    dxtFormat: 1 | 3 | 5;
    /** 第 0 层的 DXT 块数据 */
    data: Uint8Array;
}
/**
 * 注入外部 Crunch (CRN) 解码器加载函数；传 `null` 恢复默认的内联按需加载。
 */
export declare function setCrunchDecoderLoader(loader: (() => Promise<CrunchModule>) | null): void;
/**
 * 解一个 CRN 块。失败时抛错（调用方负责降级成「无贴图」）。
 *
 * `expected` 是纹理声明里的宽高（调用方一定知道）。头里的宽高是从 wasm 堆里读的，
 * 坏数据 + 堆残留会让它「看起来合理」，所以**优先用它做精确校验**；
 * 不给 expected 时只做一条很松的兜底（见下），不拿压缩率当判据——
 * CRN 实测能压到 0.1 字节/像素（78434 字节 / 792×860），紧的界会误杀合法数据。
 */
export declare function transcodeCRN(src: Uint8Array, expected?: {
    width: number;
    height: number;
}): Promise<CRNResult>;
//# sourceMappingURL=CRNDecode.d.ts.map