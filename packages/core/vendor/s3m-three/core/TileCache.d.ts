import { DEFAULT_CACHE_DB_NAME, DEFAULT_CACHE_MAX_BYTES, DEFAULT_CACHE_VERSION, DEFAULT_STRIP_QUERY_PARAMS, normalizeCacheKey, selectEmergencyEvictionKeys, selectEvictionKeys, type EvictionCandidate, type TileCacheTier } from './idbTileStore.js';
export { DEFAULT_CACHE_DB_NAME, DEFAULT_CACHE_MAX_BYTES, DEFAULT_CACHE_VERSION, DEFAULT_STRIP_QUERY_PARAMS, normalizeCacheKey, selectEmergencyEvictionKeys, selectEvictionKeys, type EvictionCandidate, type TileCacheTier, };
export interface TileCacheStats {
    enabled: boolean;
    backend: 'worker-idb' | 'idb' | 'custom' | 'none';
    dbName: string;
    version: string;
    maxBytes: number;
    hits: number;
    misses: number;
    writes: number;
    errors: number;
}
export interface TileCache {
    /** 按 URL 读原始字节；未命中或异常返回 null（绝不抛错阻断渲染） */
    get(url: string): Promise<ArrayBuffer | null>;
    /** 异步落盘（fire-and-forget，不阻塞渲染）；`tier`: 2=Root, 1=共享图集, 0=普通子瓦片 */
    put(url: string, buffer: ArrayBuffer, tier?: TileCacheTier): void;
    /** 清空本地缓存 */
    clear(): Promise<void>;
    /** 返回透明可观测的缓存状态与命中统计 */
    getStats(): TileCacheStats;
}
export interface IndexedDBTileCacheOptions {
    /** IndexedDB 数据库名，默认 `'s3m-tile-cache'` */
    dbName?: string;
    /** 容量上限（字节），默认 256MB；超限时按「叶子(0) → 图集(1) → 根瓦片(2)」分层 LRU 自动淘汰 */
    maxBytes?: number;
    /** 缓存版本前缀，默认 `'v1'`；服务端模型更新时改版本号即可一键失效旧缓存 */
    version?: string;
    /** 计算 Key 时剥离的动态查询参数（默认 `['token', 'access_token', 't', 'timestamp', '_']`） */
    stripQueryParams?: string[];
    /** 是否优先把 IndexedDB 读写放到共享 Worker 线程执行（默认 `true`，主线程零 IDB 事务开销） */
    useWorker?: boolean;
}
export type TileCacheOption = boolean | IndexedDBTileCacheOptions | TileCache;
export declare class IndexedDBTileCache implements TileCache {
    private readonly _dbName;
    private readonly _maxBytes;
    private readonly _version;
    private readonly _stripParams;
    private _useWorker;
    private _hits;
    private _misses;
    private _writes;
    private _errors;
    constructor(options?: IndexedDBTileCacheOptions);
    private _worker;
    private _backend;
    get(url: string): Promise<ArrayBuffer | null>;
    put(url: string, buffer: ArrayBuffer, tier?: TileCacheTier): void;
    clear(): Promise<void>;
    getStats(): TileCacheStats;
}
/** 将 `TileCacheOption` 归一化为 `TileCache | null`（默认关闭，不传或 false 返回 null） */
export declare function resolveTileCache(option: TileCacheOption | null | undefined): TileCache | null;
//# sourceMappingURL=TileCache.d.ts.map