/**
 * 图集「内联 mip 列」的校验与补齐（**诊断工具，不在渲染路径上**）。
 *
 * S3MBLOCK 每个精灵 rect 的右 1/3 按官方约定是 1/2、1/4、1/8… 的缩略图，`StyleMaterial`
 * 的 `s3mAtlasUnit` 在 mip≥1 时就按固定公式去那里采样。理论上服务端不保证每个精灵都写了
 * 这一列，所以这里提供「检测 + 就地补一份正确金字塔」的能力。
 *
 * ★ 为什么没有接到 createTexture 上（2026-11-25 实测）：
 *   - Bridge@CBD 的 4 张图集、45 个精灵缺列 0 个 —— 桥面消失/串位的真实原因是 CRN 解码
 *     少翻了行（见 core/TextureDecode.ts 的 flipY），与本模块无关。
 *   - 但接上去之后，场景里几乎所有图集都被判「缺列」（15/18、19/20、20/20 …），
 *     说明判据在其它数据集的排版上误报率极高；自动改写会重绘别的图层的图集，
 *     风险远大于收益。
 * 因此保留为可离线调用的诊断工具（配 tests/unit/atlas-mip-repair.test.ts），
 * 需要时对指定图集手动跑，**不要**默认接进渲染管线。
 */
export interface SpriteRect {
    x: number;
    y: number;
    w: number;
    h: number;
}
/** 判定用的平均绝对误差上限（0..255，逐通道）。实测正常金字塔 <8，空列/错列 >60 */
export declare const MIP_COLUMN_MAX_ERROR = 20;
/**
 * 该精灵的右列 m1 块是否真的等于「左 2/3 的 1/2 面积平均」。
 *
 * 只比不透明像素：透明填充处的 RGB 没有意义（与 `AtlasUpgrade` 的口径一致）。
 */
export declare function hasMipColumn(rgba: Uint8Array, atlasW: number, rect: SpriteRect): boolean;
/**
 * 把缺失的内联 mip 列按官方布局补齐（就地改写 rgba）。
 *
 * 布局与 `StyleMaterial.s3mAtlasLod` 严格对应：第 m 级块的顶边在 rect 高度的
 * `(2^(m-1)-1)/2^(m-1)` 处（m1 @ 0、m2 @ h/2、m3 @ 3h/4、m4 @ 7h/8 …），
 * 每级宽 = 左 2/3 宽的 1/2^m，左对齐到列首。
 *
 * 列宽只有 `w/3`，而 `baseW / 2^m` 常常比它大半个像素（例如 w=16 → baseW=11，
 * m=1 时 5.5）。旧实现拿 `Math.round` 取整后一旦超过列宽就 `break` —— 对
 * `w ≡ 4 (mod 6)`（含全部 2 的偶数次幂：16/64/256/1024/4096）**一级都不补**，
 * 调用方却照常记「已修复」。现在按列宽夹住，补齐整列。
 *
 * @returns 实际写入的像素数（0 = 什么都没补，调用方据此决定要不要算「修过」）
 */
export declare function repairMipColumn(rgba: Uint8Array, atlasW: number, rect: SpriteRect): number;
/**
 * 逐精灵校验；缺列的补齐。返回补齐的精灵数（0 表示这张图集本来就是好的）。
 *
 * 只处理「与 base 尺寸相符」的 rect（列宽 = w/3），其余形态不做假设。
 */
export declare function repairAtlasMipColumns(rgba: Uint8Array, atlasW: number, rects: readonly SpriteRect[]): number;
//# sourceMappingURL=AtlasMipRepair.d.ts.map