/**
 * 降级上报：解析成功、但能力不完整的数据要让调用方看得见
 *
 * 分界：**「解析不了」应该抛错，「解析得了但画不出该有的样子」必须显式说明。**
 * 前者是 fail loudly，后者最容易被写成静默降级 —— 用户看到一个能跑但不对的画面，
 * 会去怀疑数据、怀疑网络、怀疑显卡，很难怀疑到「这个分支还没做完」。
 *
 * 目前唯一一类降级是 3DGS：数据里的 `gsScale` / `gsRotation` 已经保留成顶点属性，
 * 但那 4 字节的量化格式没有标定，所以只能按 Points 渲染，画不出 EWA splatting。
 * 详见 `docs/FORMAT-NOTES.md` 第九节。
 *
 * 策略：
 *   'warn'（默认） —— 首次遇到告警一次，画照画。不传参时与旧版行为一致（旧版不抛）。
 *   'throw'        —— 直接拒绝这块瓦片，标 `permanent` 让调度器不要重试。
 *                     给「宁可不出图，也不要出一张错的图」的场景用。
 *   'silent'       —— 只记录到 `stats.degradations`，不告警。给已经自己接管提示的 UI 用。
 */
export type DegradationKind = 'gaussian-splatting-points';
export type UnsupportedPolicy = 'warn' | 'throw' | 'silent';
export interface DegradationPlan {
    /** 本次新出现的降级项（调用方据此告警） */
    fresh: DegradationKind[];
    /** 合并后的已知清单，写回 `stats.degradations` */
    known: DegradationKind[];
    /** 需要输出的告警文案（`silent` 时为空） */
    messages: string[];
    /** `throw` 策略下要抛的错（已标 `permanent`，调度器不要重试） */
    error?: Error;
}
/**
 * 纯函数：给定「本次遇到的降级项」和「已经报过的」，算出要做什么。
 *
 * 去重是必须的：一个 3DGS 服务一上来几十块瓦片都是同一个原因，
 * 不去重就是几十条一模一样的告警，把真正有用的日志冲掉。
 */
export declare function planDegradations(incoming: readonly DegradationKind[], known: readonly DegradationKind[], policy: UnsupportedPolicy): DegradationPlan;
//# sourceMappingURL=degradations.d.ts.map