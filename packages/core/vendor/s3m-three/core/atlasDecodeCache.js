/** 已解码结果：按源缓冲对象记账 */
let _decoded = new WeakMap();
/** 并发预解码的引用计数：所有持有方都 release 后才从 WeakMap 删除，避免永久钉住 4~8× RGBA */
let _refs = new WeakMap();
/**
 * 每一轮 `predecodeAtlases(items)` **真正拿到引用**的缓冲集合（按 items 数组记账）。
 *
 * 用来让 `releasePredecodedAtlases` 只扣自己加过的那一份 —— 调用方的 `finally`
 * 一定会走，失败的那几轮也必须能安全 release。
 */
const _granted = new WeakMap();
/** 进行中的解码（按源缓冲去重，跨调用共享） */
const _inflight = new Map();
let _offThread = null;
/**
 * 注册 / 取消离线程图集解码器（形如 `decodeAtlasesWithWorker`）。
 *
 * 传 `null` 退回纯主线程路径 —— Worker 崩溃、被 CSP 挡掉、或宿主环境没有 Worker 时用。
 */
export function setAtlasOffThreadDecode(fn) {
    _offThread = fn;
}
/** 当前是否挂着离线程解码器（诊断用） */
export function hasOffThreadAtlasDecode() {
    return _offThread !== null;
}
/**
 * 把一批原始缓冲送去 Worker 预解码，结果写进缓存。
 *
 * 永不抛：任何失败都按「没解」处理，调用方照常走主线程。
 * 已经是 RGBA 的条目会被跳过（解码本来就是零成本）。
 */
export async function predecodeAtlases(items) {
    // 即使走早退（无离线程解码器 / 空数组），也登记空 granted 集合：
    // 调用方的 finally 会把同一个 items 传给 releasePredecodedAtlases，有空集合就会跳过扣减，
    // 避免误扣并发瓦片的引用（同时保留调用方传新建数组字面量 [item] 释放的兼容路径）。
    const granted = new Set();
    _granted.set(items, granted);
    const fn = _offThread;
    if (!fn || items.length === 0)
        return 0;
    // 只送真正需要解块的（DXT 族），RGBA 原样不送；按源缓冲对象去重
    const seen = new Set();
    const alreadyCached = [];
    const toDecode = [];
    for (const it of items) {
        // ct=0（v3.00 直接借用 PixelFormat 数值）+ pixelFormat 17..21（DXT1/2/4/5 族）
        // 仍然是压缩块，必须送解 —— 只看 compressType === 0 会把它们当 RGBA 原样放行，
        // 后面按 RGBA 读出来就是花屏。
        const ctCompressed = it.compressType !== 0 && it.compressType !== undefined;
        const pfCompressed = it.pixelFormat >= 17 && it.pixelFormat <= 21;
        if (!it.data || it.width <= 0 || it.height <= 0 || (!ctCompressed && !pfCompressed)) {
            continue;
        }
        if (seen.has(it.data))
            continue;
        seen.add(it.data);
        if (_decoded.has(it.data))
            alreadyCached.push(it.data);
        else
            toDecode.push(it);
    }
    let hit = 0;
    for (const data of alreadyCached) {
        _refs.set(data, (_refs.get(data) ?? 0) + 1);
        granted.add(data);
        hit++;
    }
    if (toDecode.length === 0)
        return hit;
    // 并发去重：另一个调用正在解同一块缓冲时，等它而不是再送一遍
    // （两块瓦片常常共享同一份 .texblock 记录，重复送 = 白解一遍 + Worker 排队）。
    const waits = [];
    const fresh = [];
    for (const it of toDecode) {
        const p = _inflight.get(it.data);
        if (p)
            waits.push({ data: it.data, p });
        else
            fresh.push(it);
    }
    let results = null;
    if (fresh.length) {
        const gate = (async () => {
            try {
                return await fn(fresh);
            }
            catch {
                return null;
            }
        })();
        for (const it of fresh) {
            const done = gate.then(() => undefined).finally(() => _inflight.delete(it.data));
            _inflight.set(it.data, done);
        }
        results = await gate;
    }
    if (results) {
        for (let i = 0; i < fresh.length; i++) {
            const r = results[i];
            if (!r || !r.rgba)
                continue;
            const data = fresh[i].data;
            _decoded.set(data, { rgba: r.rgba, topDown: r.topDown });
            _refs.set(data, (_refs.get(data) ?? 0) + 1);
            granted.add(data);
            hit++;
        }
    }
    // 等别人解完再取结果（失败就当没解，回主线程）
    for (const w of waits) {
        try {
            await w.p;
        }
        catch {
            /* 别人的失败不牵连我们 */
        }
        if (_decoded.has(w.data)) {
            _refs.set(w.data, (_refs.get(w.data) ?? 0) + 1);
            granted.add(w.data);
            hit++;
        }
    }
    return hit;
}
/**
 * 释放本轮预解码占用的 RGBA 缓存（与 `predecodeAtlases` 成对调用）。
 *
 * 源压缩缓冲常驻在 `leafRequestCache` / `externalAtlasCache` / `_groupCache` 里，
 * 若不显式释放，WeakMap 会一直钉住 4~8 倍体积的解码后 RGBA 像素。
 */
export function releasePredecodedAtlases(items) {
    // 只扣**这一轮 predecode 真正拿到引用**的缓冲。
    // 旧实现无条件对 items 里的每个缓冲减一：调用方的 `finally` 一定会走，
    // 于是「predecode 失败 / Worker 抛错 / 结果为 null」的那些缓冲也被减了一次 ——
    // 减掉的是**别人**（另一块瓦片）刚加的引用，别人的缓存被提前驱逐，
    // 紧接着它又去主线程重解一遍（优化静默失效）。
    const granted = _granted.get(items);
    _granted.delete(items);
    const seen = new Set();
    for (const it of items) {
        const data = it.data;
        if (!data || seen.has(data))
            continue;
        seen.add(data);
        if (granted && !granted.has(data))
            continue;
        const ref = (_refs.get(data) ?? 0) - 1;
        if (ref <= 0) {
            _refs.delete(data);
            _decoded.delete(data);
        }
        else {
            _refs.set(data, ref);
        }
    }
}
/** 取预解码结果（命中即返回，不影响后续再次查询） */
export function takePredecodedAtlas(data) {
    return _decoded.get(data);
}
/** 清空缓存（单测用；WeakMap 没有 clear()，只能整个换掉） */
export function resetAtlasDecodeCache() {
    _decoded = new WeakMap();
    _refs = new WeakMap();
    _inflight.clear();
}
//# sourceMappingURL=atlasDecodeCache.js.map