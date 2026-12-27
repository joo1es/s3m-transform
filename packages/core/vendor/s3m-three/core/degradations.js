/** 告警文案要自己解释清楚「看到了什么」和「为什么不对」，不要只说一句 "unsupported" */
const MESSAGES = {
    'gaussian-splatting-points': '[s3m] 数据声明是 3DGS（高斯泼溅），但骨架里没有 gsScale / gsRotation 这两条流，' +
        '只能按点云渲染。这不是数据损坏，但也不是预期的泼溅效果 —— ' +
        '若确认是导出配置问题，可以 unsupported: "throw" 让它直接报错。',
};
/**
 * 纯函数：给定「本次遇到的降级项」和「已经报过的」，算出要做什么。
 *
 * 去重是必须的：一个 3DGS 服务一上来几十块瓦片都是同一个原因，
 * 不去重就是几十条一模一样的告警，把真正有用的日志冲掉。
 */
export function planDegradations(incoming, known, policy) {
    const knownSet = new Set(known);
    const fresh = [];
    for (const kind of incoming) {
        if (!knownSet.has(kind)) {
            knownSet.add(kind);
            fresh.push(kind);
        }
    }
    const messages = policy === 'warn' ? fresh.map((k) => MESSAGES[k] ?? `[s3m] 降级：${k}`) : [];
    // 判据是 `incoming` 而不是 `fresh`：`known` 是**跨瓦片累积**的（挂在
    // `stats.degradations` 上），第二块同类降级瓦片的 `fresh` 必然为空 —— 用它当条件
    // 就变成「只拒绝第一块，其余全部放行并画出来」。去重只服务于日志，不服务于策略。
    if (policy === 'throw' && incoming.length > 0) {
        const listed = fresh.length > 0 ? fresh : incoming;
        const err = new Error(`[s3m] 数据包含当前实现不完整的特性，已按 unsupported: "throw" 拒绝：${listed.join(', ')}。` +
            `详见 docs/FORMAT-NOTES.md`);
        // 格式层面的能力缺失，重试一万次也不会变好
        err.permanent = true;
        return { fresh, known: [...knownSet], messages, error: err };
    }
    return { fresh, known: [...knownSet], messages };
}
//# sourceMappingURL=degradations.js.map