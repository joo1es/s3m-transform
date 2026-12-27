/**
 * 零 DOM 依赖的 IndexedDB 瓦片持久化底层（主线程与 Web Worker 通用）。
 *
 * 双表架构（v2）：
 * - `tiles`：`{ key, bytes: ArrayBuffer }` —— 只存大块二进制字节，不建多余索引；
 * - `meta`：`{ key, size, tier, atime }` —— 仅几十字节元数据，建复合索引 `by_tier_atime: ['tier', 'atime']`。
 *
 * 相比单表的好处：
 * 1. 命中刷新 `atime`（touch）只写 `meta` 的几十字节，彻底消除整块 `ArrayBuffer` 重序列化写放大；
 * 2. 常规容量裁剪与低配额紧急裁剪只沿 `meta.index('by_tier_atime')` 游标扫描，**零 `ArrayBuffer` 反序列化**，
 *    避免满库时卡住 Worker 槽位 0；
 * 3. `QuotaExceededError`（本机剩余配额 < `maxBytes` 时）：主动紧急裁掉最旧 50% 的 `tier=0` 叶子瓦片
 *    （不足时顺延 `tier=1` 图集，保护 `tier=2` 根瓦片）后重试一次写入，打破低配额永久写失败死锁。
 *
 * 淘汰策略：**分层加权 LRU（Tiered Weighted LRU）**
 * - `tier = 2`：Root 根瓦片（体积小、每次开屏/全景/拖拽必用，淘汰时最后才动）；
 * - `tier = 1`：共享图集（`.texblock`，多瓦片复用，优先级次之）；
 * - `tier = 0`：深层精细叶子瓦片（体积大、仅贴脸局部可见，超限时最先按 LRU 淘汰）。
 */
/** 缓存层级权重：0 = 普通子瓦片（最先淘汰），1 = 共享图集，2 = Root 根瓦片（最高保护） */
export type TileCacheTier = 0 | 1 | 2;
export declare const DEFAULT_STRIP_QUERY_PARAMS: readonly ["token", "access_token", "t", "timestamp", "_"];
export declare const DEFAULT_CACHE_DB_NAME = "s3m-tile-cache";
export declare const DEFAULT_CACHE_MAX_BYTES: number;
export declare const DEFAULT_CACHE_VERSION = "v1";
export interface EvictionCandidate {
    key: string;
    size: number;
    tier: TileCacheTier;
    atime: number;
}
/**
 * 规范化缓存 Key：
 * 1. 剥离 `#N` 块组锚点；
 * 2. 剥离动态鉴权/防缓存参数（如 `token` / `access_token` / `timestamp`，大小写不敏感）；
 * 3. 对剩余有意义查询参数（如 `extratiles=...`）按键排序保证确定性；
 * 4. 拼接 `${version}::` 前缀，服务端模型更新时改 version 即可一键失效旧数据。
 */
export declare function normalizeCacheKey(url: string, version?: string, stripQueryParams?: readonly string[]): string;
/**
 * 纯函数版分层加权 LRU 淘汰决策（先按 `tier` 升序，再按 `atime` 升序）。
 * 当总字节数超过 `maxBytes` 时，淘汰至 `targetBytes`（默认 `maxBytes * 0.85`）以内。
 */
export declare function selectEvictionKeys(entries: readonly EvictionCandidate[], maxBytes: number, targetRatio?: number): string[];
/**
 * 纯函数版低配额紧急淘汰决策（`QuotaExceededError` 场景）：
 * 1. 优先淘汰最旧的 50% `tier = 0` 叶子瓦片（向上取整，至少 1 条）；
 * 2. 若指定了 `minBytesToFree` 且已选条目释放量不足，继续从剩余 `tier = 0` 补足；
 * 3. 若根本没有 `tier = 0` 或全部 `tier = 0` 仍不足以释放 `minBytesToFree`，再顺延淘汰最旧 50% `tier = 1` 图集；
 * 4. 绝不触碰 `tier = 2` 根瓦片（留给用户显式清库或浏览器的整库淘汰）。
 */
export declare function selectEmergencyEvictionKeys(entries: readonly EvictionCandidate[], minBytesToFree?: number): string[];
export declare function isIDBAvailable(): boolean;
/** 从 IndexedDB 读取单条瓦片字节；命中时异步仅刷新 `meta.atime`（不重写 `tiles` 的 ArrayBuffer） */
export declare function idbCacheGet(dbName: string, key: string): Promise<ArrayBuffer | null>;
/**
 * 写入单条瓦片字节并按需执行分层加权 LRU 淘汰。
 * - 单个超过 `maxBytes` 的巨型文件跳过写入，避免为了一块瓦片把整库清空；
 * - 遇到 `QuotaExceededError` 时主动紧急裁掉最旧 50% 的 `tier=0` 叶子瓦片后重试一次写入。
 */
export declare function idbCachePut(dbName: string, key: string, buffer: ArrayBuffer, maxBytes: number, tier?: TileCacheTier): Promise<boolean>;
/** 清空指定 IndexedDB 瓦片缓存库（双表原子清空） */
export declare function idbCacheClear(dbName: string): Promise<void>;
//# sourceMappingURL=idbTileStore.d.ts.map