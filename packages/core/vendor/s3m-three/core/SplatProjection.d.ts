/**
 * 高斯泼溅的屏幕空间 EWA 投影（纯数学，供单测与顶点着色器共用同一套公式）
 *
 * 旧做法是把两个主轴投到「垂直于视线」的平面上、丢掉 z 分量。薄片高斯侧对
 * 相机时被丢的那根轴直接归零，四边形塌成一条线 → 满墙空洞；远处高斯不足
 * 一个像素时又会被光栅化漏掉。这里换成标准 EWA：
 *
 *   Σ′ = J · (W R S Sᵀ Rᵀ Wᵀ) · Jᵀ      （3D 协方差 → 屏幕 2×2）
 *
 * J 是 ndc 对视图坐标的雅可比，**直接用投影矩阵的元素**求，不假设它是标准
 * 针孔透视 —— 本项目的 projectionMatrix 是 ENU→clip 的完整矩阵（w 行不是
 * 恒等的 (0,0,-1,0)），套用教科书简式会算错。
 *
 * 得到的 2×2 做特征分解，两个特征向量 × 3σ 就是四边形在 ndc 里的两根半轴。
 * 另有两道像素级处理，口径都照抄官方顶点着色器：
 *   - 低通：协方差对角加 0.3px 的方差（3DGS 论文的抗锯齿口径）；
 *   - 亚像素剔除：两根半轴都短于 2px 就整片丢弃（官方 covVectors<2 判据）。
 *     这一条是「彩色马赛克」的对症解：泼溅数据被细化到亚像素时，一个像素上
 *     压着几十个高斯，逐个画出来就是满屏噪点。
 *
 * 半轴**不会被放大**到可见尺寸。早先版本有个 minPixels 把细轴抬到 0.7px，
 * 那等于把每片薄高斯都变成一个硬点，噪点依旧、覆盖还失真 —— 已删除。
 *
 * 着色器（render/SplatMaterial.ts）里是这套公式的逐行 GLSL 版，改公式两边同步。
 */
import type * as THREE from 'three';
/** 3σ 覆盖 99.7% 的能量，与 3DGS 论文的裁剪口径一致 */
export declare const SPLAT_SIGMA = 3;
/** 抗锯齿低通的标准差（像素），3DGS 论文取 0.3 */
export declare const SPLAT_LOW_PASS_PIXELS = 0.3;
/**
 * 半轴的最小像素长度（≈ 官方 lambda2 下限 0.1px² 对应的 sqrt(2*0.1)）。
 * 只防完全退化，绝不是「抬成可见尺寸」—— 后者是彩色噪点的来源。
 */
export declare const SPLAT_MIN_AXIS_PIXELS = 0.45;
/** 两根轴都短于这个像素数就整片丢弃（官方：dot(cov, cov) < 4.0 两轴同时成立） */
export declare const SPLAT_CULL_PIXELS = 2;
/**
 * 半轴的像素上限。EWA 在中心贴近相机平面时会数值爆炸（实测近距离 max 4.2e6 px）：
 * 一个 quad 跨满整屏、只跟视锥相交出一个角，看上去就是锐角三角面和放射状拉丝。
 * 1024px 只砍这些异常投影，正常建筑（放大到贴脸看也就几百 px）碰不到。
 */
export declare const SPLAT_MAX_AXIS_PIXELS = 1024;
export interface SplatScreenAxesOptions {
    /** 视图空间中心（已乘过 modelViewMatrix） */
    center: ArrayLike<number>;
    /** 单位四元数 (x, y, z, w) */
    quat: ArrayLike<number>;
    /** 三个主轴半径（米） */
    scale: ArrayLike<number>;
    /** 只取旋转/缩放部分，用于把协方差带进视图空间 */
    modelView: THREE.Matrix4;
    /** 视图→clip 的完整矩阵（不要求是标准透视） */
    projection: THREE.Matrix4;
    viewportWidth: number;
    viewportHeight: number;
    /** 两根轴都短于这个像素数就剔除（返回 null）；0 = 不剔除 */
    cullPixels: number;
    /** 半轴像素上限，超过则整体等比缩小；0 / 不传 = 不封顶 */
    maxPixels?: number;
}
export interface SplatScreenAxes {
    /** ndc 半轴 A（对应四边形的 x 方向），已含 3σ 与钳制 */
    ax: number;
    ay: number;
    /** ndc 半轴 B */
    bx: number;
    by: number;
}
/**
 * 返回四边形在 ndc 里的两根半轴；相机后方（w<=0）返回 null。
 * 调用方用 `clip.xy += (position.x*A + position.y*B) * clip.w` 出顶点。
 */
export declare function splatScreenAxes(o: SplatScreenAxesOptions): SplatScreenAxes | null;
//# sourceMappingURL=SplatProjection.d.ts.map