/**
 * 可选的 S3M 瓦片持久化本地缓存（IndexedDB + Web Worker 异步落盘 + 分层加权 LRU）。
 *
 * 设计原则：
 * 1. **默认关闭（不变式 ①）**：不配置 `tileCache` 时零开销、零磁盘占用；
 * 2. **Worker 离线读写 + 异步落盘**：优先复用共享 `S3MWorkerPool` 固定槽位在 Worker 线程内
 *    执行全部 IndexedDB 事务，主线程零阻塞；`put()` 始终 fire-and-forget，不阻塞当前帧渲染；
 * 3. **Root 根瓦片最高权重保护**：通过 `tier`（`2` = Root、`1` = 共享图集、`0` = 深层叶子）
 *    让根瓦片在容量满时最后才被淘汰，二次打开秒出轮廓；
 * 4. **完全透明可控**：`getStats()` 暴露 `dbName / backend / version / hits / misses / writes / errors`，
 *    `clear()` 一键清空，彻底告别黑盒缓存难排查。
 */
import { getSharedS3MWorkerPool, WorkerDeadError } from '../worker/S3MWorkerClient.js';
import { DEFAULT_CACHE_DB_NAME, DEFAULT_CACHE_MAX_BYTES, DEFAULT_CACHE_VERSION, DEFAULT_STRIP_QUERY_PARAMS, idbCacheClear, idbCacheGet, idbCachePut, isIDBAvailable, normalizeCacheKey, selectEmergencyEvictionKeys, selectEvictionKeys, } from './idbTileStore.js';
export { DEFAULT_CACHE_DB_NAME, DEFAULT_CACHE_MAX_BYTES, DEFAULT_CACHE_VERSION, DEFAULT_STRIP_QUERY_PARAMS, normalizeCacheKey, selectEmergencyEvictionKeys, selectEvictionKeys, };
export class IndexedDBTileCache {
    _dbName;
    _maxBytes;
    _version;
    _stripParams;
    _useWorker;
    _hits = 0;
    _misses = 0;
    _writes = 0;
    _errors = 0;
    constructor(options = {}) {
        this._dbName = options.dbName?.trim() || DEFAULT_CACHE_DB_NAME;
        this._maxBytes =
            typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
                ? Math.floor(options.maxBytes)
                : DEFAULT_CACHE_MAX_BYTES;
        this._version = options.version ?? DEFAULT_CACHE_VERSION;
        this._stripParams = options.stripQueryParams ?? DEFAULT_STRIP_QUERY_PARAMS;
        this._useWorker = options.useWorker !== false;
    }
    _worker() {
        if (!this._useWorker)
            return null;
        const pool = getSharedS3MWorkerPool();
        // 固定绑定到槽位 0，避免多个 Worker 并发抢同一 IndexedDB 连接锁
        return pool?.acquirePinned(0) ?? null;
    }
    _backend() {
        if (this._worker())
            return 'worker-idb';
        return isIDBAvailable() ? 'idb' : 'none';
    }
    async get(url) {
        const key = normalizeCacheKey(url, this._version, this._stripParams);
        const worker = this._worker();
        if (worker) {
            try {
                const hit = await worker.cacheGet(this._dbName, key);
                if (hit) {
                    this._hits++;
                    return hit;
                }
                this._misses++;
                return null;
            }
            catch (e) {
                if (e instanceof WorkerDeadError)
                    this._useWorker = false;
                else {
                    this._errors++;
                    this._misses++;
                    return null;
                }
            }
        }
        try {
            const hit = await idbCacheGet(this._dbName, key);
            if (hit) {
                this._hits++;
                return hit;
            }
            this._misses++;
            return null;
        }
        catch {
            this._errors++;
            this._misses++;
            return null;
        }
    }
    put(url, buffer, tier = 0) {
        if (!buffer || buffer.byteLength === 0 || buffer.byteLength > this._maxBytes)
            return;
        const key = normalizeCacheKey(url, this._version, this._stripParams);
        const worker = this._worker();
        if (worker) {
            // 拷贝独立副本并零拷贝 transfer 给 Worker，完全不阻塞主线程也不影响调用方后续使用原 buffer
            const copy = buffer.slice(0);
            void worker
                .cachePut(this._dbName, key, copy, this._maxBytes, tier)
                .then((ok) => {
                if (ok)
                    this._writes++;
                else
                    this._errors++;
            })
                .catch((e) => {
                if (e instanceof WorkerDeadError)
                    this._useWorker = false;
                this._errors++;
            });
            return;
        }
        if (!isIDBAvailable())
            return;
        const copy = buffer.slice(0);
        void idbCachePut(this._dbName, key, copy, this._maxBytes, tier)
            .then((ok) => {
            if (ok)
                this._writes++;
            else
                this._errors++;
        })
            .catch(() => {
            this._errors++;
        });
    }
    async clear() {
        const worker = this._worker();
        if (worker) {
            try {
                await worker.cacheClear(this._dbName);
                return;
            }
            catch (e) {
                if (e instanceof WorkerDeadError)
                    this._useWorker = false;
                else {
                    this._errors++;
                    return;
                }
            }
        }
        try {
            await idbCacheClear(this._dbName);
        }
        catch {
            this._errors++;
        }
    }
    getStats() {
        return {
            enabled: true,
            backend: this._backend(),
            dbName: this._dbName,
            version: this._version,
            maxBytes: this._maxBytes,
            hits: this._hits,
            misses: this._misses,
            writes: this._writes,
            errors: this._errors,
        };
    }
}
/** 将 `TileCacheOption` 归一化为 `TileCache | null`（默认关闭，不传或 false 返回 null） */
export function resolveTileCache(option) {
    if (!option)
        return null;
    if (option === true)
        return new IndexedDBTileCache();
    if (typeof option.get === 'function' && typeof option.put === 'function') {
        return option;
    }
    return new IndexedDBTileCache(option);
}
//# sourceMappingURL=TileCache.js.map