/**
 * 外部图集文件（`requestNames` 指向的 `.texblock`）能不能顶替块里自带的那份？
 * —— **先验证，再替换**。
 *
 * 官方 `createTexture` 的判定（SuperMap3D.js，`lM.prototype.createTexture`）：
 *
 * ```js
 * if (!n || !E) {                       // 非根瓦片，或没开 textureLod
 *   this._subRequestNames = [];
 *   for (...) this._subRequestNames.push(yke(h.requestNames[D]));  // 只取 requestNames
 * }
 * return this.isLeaf = (!n || !E) && !(h.requestNames.length === 1 && h.requestNames[0] === a);
 * ```
 *
 * 关键两点：
 * 1. **只认 `requestNames`**。`childTexNames` 是**下一级 LOD 的图集指针**（官方 `_ancestorTexture`
 *    只用它继承 batchTable 的 rect），同一个精灵在父级叫 `1460_3` 96×64、子级叫 `1460_2` 192×128，
 *    排布完全不同。拿父级的 rect 去套子级像素必然整张错位 —— 这是曾经踩过的坑。
 * 2. `requestNames.length === 1 && requestNames[0] === 自身 id` → `isLeaf = false` → **整张替换**；
 *    否则是 leaf → 逐精灵贴进图集（那条路要解析多精灵容器，见 HANDOFF）。
 *
 * 本模块只负责「整张替换」这一支的判据：替换前后必须是**同一套排布**，否则 rect 全错。
 *
 * | 缩略图 | 外部文件 | 长宽比偏差 | 下采样后色差 | 结论 |
 * |---|---|---|---|---|
 * | 96×64 | 192×128 | 0.0% | **8.5** | 同一张图，换对了 |
 * | 108×192 | 204×384 | −5.6% | 43.3 | 不是同一张 |
 * | 96×192 | 192×128 | +200% | 63.4 | 根本不是这张 |
 *
 * 判据（三条全过才允许换）：
 *   1. 长宽比偏差 ≤ 2%
 *   2. 两轴必须是**同一个整数倍**（`subTexInfos` 的像素 offset 要能精确换算，见 rectScale）
 *   3. 面积平均缩到缩略图尺寸后，不透明区域 RGB 平均绝对误差 ≤ 24/255
 * 纯色/全透明图集无法判定，一律不换（宁可不换，不能换错）。
 */
export interface AtlasPixels {
    width: number;
    height: number;
    data: Uint8Array;
    /** 文件里声明的格式；DXT 族的真实块格式以 compressType 为准（pf 常是 13/ABGR 的错标签） */
    compressType: number;
    pixelFormat: number;
}
export interface UpgradeVerdict {
    ok: boolean;
    reason: 'ok' | 'aspect' | 'scale' | 'content' | 'undecodable' | 'empty';
    /** |hi.aspect / lo.aspect - 1|，0 表示完全等比 */
    aspectDelta: number;
    /** 等比倍数（hi / lo）。只有 ok 时才保证是**整数**且两轴相同 */
    scale: number;
    /** 不透明区域 RGB 的平均绝对误差（0..255）；无法比较时为 NaN */
    meanAbsError: number;
}
export declare const DEFAULT_MAX_ASPECT_DELTA = 0.02;
export declare const DEFAULT_MAX_MEAN_ERROR = 24;
/** 面积平均缩小到 dw×dh（最近邻会在比较时引入大量假误差，必须用面积平均） */
export declare function boxDownsample(src: Uint8Array, sw: number, sh: number, dw: number, dh: number): Uint8Array;
/**
 * 判断 `hi` 是否可以顶替 `lo`。
 *
 * @param lo 块内嵌的缩略图（`subTexInfos` 的坐标就是按它算的）
 * @param hi `.texblock` 里解析出来的高清图
 */
export declare function evaluateAtlasUpgrade(lo: AtlasPixels, hi: AtlasPixels, opts?: {
    maxAspectDelta?: number;
    maxMeanError?: number;
}): UpgradeVerdict;
/**
 * **没有缩略图基准**时（子瓦片：`texturePackage` 里 `data = null`）判断外拉的
 * `.texblock` 图集能不能直接替换元信息里的那份：要求长宽比吻合且两轴为同一整数倍。
 */
export declare function canAdoptAtlasWithoutBaseline(atlasW: number, atlasH: number, imgW: number, imgH: number, maxAspectDelta?: number): boolean;
/**
 * 从一个 `.texblock` 文件解析出的记录里挑出「哪张才是这张图集」。
 *
 * 一个文件可能装多条记录（`Tile_6_000000.texblock` 实测 16 条）。旧实现盲取
 * `recs[0]`，于是经常拿到**另一张图集**：元信息声明 1536x1024，实际选中的是
 * 384x256 那张 —— `rectScale` 变成 0.25，整块瓦片的 rect 一起缩到角落，贴图串位。
 *
 * 优先按名字匹配（大小写与扩展名都不敏感），匹配不上才退回第一条，保持旧行为兜底。
 */
export declare function pickAtlasCandidate<T extends {
    id: string;
}>(recs: readonly T[] | undefined | null, name: string, 
/**
 * 名字匹配不上时是否退回第一条。
 *
 * 调用方常常要「先按请求名找、再按图集 id 找、最后才退回第一条」——
 * 如果这里恒兜底 `recs[0]`，第二次调用永远拿不到「没找到」这个信息，
 * 整个 fallback 链就是个死分支（拿到的一直是第一条，而不是 id 对应的那张）。
 */
fallbackToFirst?: boolean): T | null;
//# sourceMappingURL=AtlasUpgrade.d.ts.map