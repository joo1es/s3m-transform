/**
 * 3DGS（高斯泼溅）逐点属性的解码
 *
 * 输入是 MeshOpt 骨架里的两条自定义流，各 4 字节/顶点：
 *   `gsScale`    —— 3 个 u8，log 量化；第 4 字节是填充
 *   `gsRotation` —— 3 个 u8 存四元数的 x/y/z；w 由公式补；第 4 字节是填充
 *
 * 这两条流以前是「保留原始字节但语义未知」（FORMAT-NOTES 第九节的 D 级），
 * 所以只能按点渲染。量化格式最终不是靠统计猜出来的，是从官方 worker
 * `SuperMap3D/Workers/GaussianSplating.js`（3.9 KB）里读出来的，公式逐字如下：
 *
 * ```js
 * function j(t){                    // scale
 *   a[n*3+0] = Math.exp(t[n*4+0]/16 - 10)
 *   a[n*3+1] = Math.exp(t[n*4+1]/16 - 10)
 *   a[n*3+2] = Math.exp(t[n*4+2]/16 - 10)
 * }
 * function D(t){                    // rotation
 *   c = t[n]/127.5 - 1; f = t[n+1]/127.5 - 1; x = t[n+2]/127.5 - 1
 *   s = Math.sqrt(Math.max(0, 1 - (c*c + f*f + x*x)))
 *   a[n] = s; a[n+1] = c; a[n+2] = f; a[n+3] = x      // (w, x, y, z)
 * }
 * ```
 *
 * 官方还有第二条分支（`isSPZCompress && version === 1.1`）走 10-10-10-2 的
 * 「smallest three」打包，本模块也实现了 —— 见 `decodeRotation` 的 mode 判定。
 *
 * **为什么以前看这 4 字节像乱码**：第 4 字节确实不参与解码，于是同一瓦片里它
 * 一会儿是 0 一会儿是 207（填充的残留），拿 32 位整数字段或 4 分量向量去套，
 * 自然怎么都对不上。只取前 3 字节 + w 由单位化补出，立刻就是干净的四元数。
 */
export interface SplatData {
    /** 3N（米，场景 ENU 坐标） */
    positions: Float32Array;
    /** 3N（米，三个主轴的高斯半径） */
    scales: Float32Array;
    /** 4N，单位四元数 (x, y, z, w) —— three 的 Quaternion 顺序 */
    rotations: Float32Array;
    /** 4N，RGBA8 */
    colors: Uint8Array;
    count: number;
}
/**
 * scale：`exp(byte/16 - 10)` 米。
 * 值域 byte ∈ [0,255] → [4.54e-5, 380] 米，建筑泼溅的典型值（0.01~1 米）落在中段。
 */
export declare function decodeScale(bytes: Uint8Array, stride: number, offset: number, count: number): Float32Array;
/**
 * rotation：3 个 u8 直接归一化到 [-1,1]，第四个分量由单位化补出。
 *
 * 输出顺序是 three 的 `(x, y, z, w)`，而官方内部是 `(w, x, y, z)` —— 这里已经换过。
 */
export declare function decodeRotation(bytes: Uint8Array, stride: number, offset: number, count: number): Float32Array;
export declare function lastRotationResidual(): number;
/**
 * 10-10-10-2 的 smallest-three（官方 `U()`，`isSPZCompress && version === 1.1` 时走这条）。
 *
 * 3 个分量各 10 bit（第 9 bit 是符号），剩下 2 bit 记录「哪一维是最大的」，
 * 最大维由单位化补出 —— 这样只需要 32 bit 就能无损表达一个单位四元数。
 */
export declare function decodeRotationSmallestThree(bytes: Uint8Array, stride: number, offset: number, count: number): Float32Array;
/**
 * Draco 压缩的 3DGS：`GS_Scale` 是**已经解码好的** 3 分量米制半轴（float32），
 * 不是 `decodeScale` 期望的 u8 log 量化。直读，不做任何反量化。
 */
export declare function decodeScaleF32(bytes: Uint8Array, stride: number, offset: number, count: number): Float32Array;
/**
 * Draco 压缩的 3DGS：`GS_Rotation` 是 4 分量单位四元数（float32）。
 * 官方内部顺序是 `(w, x, y, z)`，Draco.ts 在产出属性时已重排成 three 的
 * `(x, y, z, w)`，与 `decodeRotation` 的输出契约一致，这里只管直读。
 */
export declare function decodeRotationF32(bytes: Uint8Array, stride: number, offset: number, count: number): Float32Array;
/** 高阶球谐（SH）每点系数数量（不含 0 阶 DC）：1 阶=3, 2 阶=8, 3 阶=15 */
export declare function shCoeffCountForDegree(degree: number): number;
/**
 * 纯数学球谐颜色评估（与 SplatMaterial GLSL 着色器逐项一致）：
 * 给定 0 阶基色 `dc`、高阶 SH 系数数组 `sh`（每系数 3 个 RGB 分量）、阶数 `degree (1..3)`
 * 与归一化视线方向 `(dx, dy, dz)`，返回叠加高阶视角相关颜色后的 RGB（钳制至 [0, 1]）。
 */
export declare function evaluateSHColor(dc: readonly [number, number, number], sh: ArrayLike<number>, degree: number, dx: number, dy: number, dz: number, offset?: number): [number, number, number];
//# sourceMappingURL=GaussianSplat.d.ts.map