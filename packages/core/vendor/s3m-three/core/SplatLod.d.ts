/**
 * 3σ 半轴超过这个像素数就继续细化。
 *
 * 4 px 意味着单个高斯在屏幕上约 8 px 宽 —— 再细下去肉眼分辨不出，却要多占几倍显存
 * （每深一层点数约 ×5）。着色器的亚像素剔除线是 2 px 半径，这里留了一倍余量。
 */
export declare const SPLAT_REFINE_PX = 4;
export interface SplatLodInput {
    /** 该瓦片里的高斯数 */
    splats: number;
    /** 包围球半径（米） */
    radius: number;
    /** 相机到球心距离（米） */
    distance: number;
    /** 该瓦片高斯的代表性半轴（米）；0/缺省 = 未知，退回调用方的通用判据 */
    sigma: number;
    /** 绘图缓冲高度（像素） */
    screenHeight: number;
    /** 是否还有子瓦片 */
    hasChild: boolean;
}
export interface SplatLodResult {
    /** 3σ 半轴在屏幕上的长度（像素）—— 判据本体 */
    splatPx: number;
    /** 每像素高斯数（诊断用） */
    density: number;
    /** 屏幕覆盖率（诊断用；**不是**判据，原因见文件头） */
    coverage: number;
    needRefine: boolean;
}
/**
 * 决定泼溅瓦片要不要再细化一层。
 * `sigma <= 0` 时返回 `needRefine: false`，调用方应退回原判据。
 */
export declare function splatLodDecision(o: SplatLodInput): SplatLodResult;
//# sourceMappingURL=SplatLod.d.ts.map