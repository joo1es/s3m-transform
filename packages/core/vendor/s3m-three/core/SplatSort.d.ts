/**
 * 高斯泼溅的 back-to-front 排序（纯数学，可单测）
 *
 * alpha 混合是顺序相关的：先画近的再画远的，远的颜色会盖到近的上头，
 * 画面就是一片随视角乱闪的彩色噪点。3DGS 必须按视深从远到近画。
 *
 * 排序键是**视图空间 z**（相机前方为负），升序 = 远的先画。
 * view 矩阵由调用方给（通常是 camera.matrixWorldInverse × mesh.matrixWorld），
 * 本模块不关心相机朝向约定，只取矩阵第三行做点积。
 *
 * ## 为什么是基数排序
 *
 * 这里是**每帧**都要跑的路径（相机一动就重排），原来的
 * `TypedArray.sort((a, b) => keys[a] - keys[b])` 有两个代价：
 *   - 比较函数是 JS 调用，10 万点实测 38 ms/帧；
 *   - 每次调用都 `new Float32Array(count)` + `new Uint32Array(count)`，每帧分配 800 KB。
 *
 * 换成 4 遍 8 位 LSD 基数排序后实测 3 ms，且缓冲全部复用。没选桶排序是因为
 * 深度分布会很不均匀（正对相机的墙面，几万个点的视深几乎相同），桶内再排会退化。
 *
 * 排序键先转成「无符号可比」的 32 位整数（IEEE754 的标准技巧），
 * 这样无符号整数比较的大小顺序与 float 完全一致，基数排序才成立。
 */
import type * as THREE from 'three';
export declare function splatDepthOrder(positions: Float32Array, count: number, view: THREE.Matrix4, out?: Uint32Array): Uint32Array;
/**
 * 直接按局部视图深度轴 `(r0, r1, r2, r3)` 执行基数排序（无需构造 THREE.Matrix4，供 Worker 离线排序直调）。
 * `count >= 4096` 时自动切到 2 遍 × 16 位基数排序，遍历遍数减半。
 */
export declare function splatDepthOrderAxis(positions: Float32Array, count: number, r0: number, r1: number, r2: number, r3?: number, out?: Uint32Array): Uint32Array;
//# sourceMappingURL=SplatSort.d.ts.map