/**
 * iServer 数据服务属性查询
 *
 * S3M 瓦片里**只有单体 ID**（`MonomerIDInfo.id`，即 SmID）和顶点区间，没有任何业务字段；
 * 业务属性在 iServer 的「数据服务」里：同一份数据源被发布成 `data-xxx/rest/data` 的那个服务。
 *
 * 这里的职责只有一件事：按 SmID 批量取字段值。字段表、分片、缓存、去重都在内部消化，
 * 上层（`S3MLayer.colorByField`）只关心「拿到值之后怎么算颜色」。
 *
 * 实测（iServer 2026，GEOMODEL3D 数据集）：
 *   - `queryOption: 'ATTRIBUTE'` 被忽略：放 body、放 query string、大小写都没用，
 *     2D / 3D 数据集都照样返回几何；模型数据集还会给每条要素带上 `geometry.model`
 *     —— 那是 deflate 压缩后的 S3M 模型字节，约 2.5KB/条，占整个响应的 90%；
 *   - 没有「只取属性」的接口。想省带宽只能逐条 GET `/rest/data/feature/{a}-{b}-{idx}.json`
 *     （957B/条，model 为 null），但那是拿请求数换带宽：300 条并发 16 反而比一次 POST 慢；
 *   - `.fastjson` 比 `.json` 少 40%：model 用 hex（2 字符/字节）而不是数字数组（3~4 字符/字节）。
 *     代价是它不是严格 JSON（`0.0D`、`1L`、`x'ABCD'` 都是 Java 字面量），要先清洗；
 *   - `maxFeatures` 生效，`fromIndex` / `toIndex` 不生效 —— 只能切前 N 条，不能翻页；
 *   - 同一份数据如果另外发布了二维数据源（`DataSource_erwei`），查它只有 1/5 的体积；
 *   - CORS 是开的（`Access-Control-Allow-Origin: *`），浏览器里可以直接 POST。
 *
 * 所以默认策略：`.fastjson` + 一次性把**全部字段**取回来（字段名很便宜，model 才是大头），
 * 这样换专题字段时全部命中缓存，不再发请求。
 */
import { authFetch } from './AuthFetch.js';
const DEFAULT_ID_FIELD = 'SmID';
const DEFAULT_CHUNK_SIZE = 200;
/** 几何/索引字段取回来没用，还特别占带宽 */
const SKIP_FIELDS = new Set(['smgeometry', 'smindexkey', 'smgeoposition']);
/**
 * fastjson 不是严格 JSON，服务端会把 Java 字面量直接吐出来：
 *   `"model":x'D7A34040...'`（byte[] 的 hex）、`"rotationX":0.0D`、`"id":423L`
 * 这些在 JSON.parse 里全是语法错误。model 恰好是我们唯一不想要的东西（占 90% 体积），
 * 直接在字符串上抹掉，连解析都省了。
 *
 * **必须跳过字符串字面量**：正则直接扫整段文本会把 `"Room 101F, Building A"`、
 * `"Block 3D, Floor 2"`、`"Tank [500L]"` 里的 F/D/L 一起吃掉 —— 字段值当场变样，
 * 而且只在含这类名字的数据集上出现，极难定位。
 */
export function sanitizeFastjson(text) {
    const len = text.length;
    const out = [];
    let segStart = 0;
    let i = 0;
    let inString = false;
    while (i < len) {
        const code = text.charCodeAt(i);
        if (inString) {
            if (code === 92 /* \ */) {
                i += 2;
                continue;
            }
            if (code === 34 /* " */)
                inString = false;
            i++;
            continue;
        }
        if (code === 34 /* " */) {
            inString = true;
            i++;
            continue;
        }
        // byte[] 字面量：x'D7A3…' → null（只在值位置出现，不在字符串里）
        if (code === 120 /* x */ && text.charCodeAt(i + 1) === 39 /* ' */) {
            const end = text.indexOf("'", i + 2);
            if (end > 0) {
                if (i > segStart)
                    out.push(text.slice(segStart, i));
                out.push('null');
                i = end + 1;
                segStart = i;
                continue;
            }
        }
        // Java 数字后缀：123L / 0.5F / 1.0D，只在这个字符后面紧跟分隔符时才算
        if (code === 100 || code === 68 || /* d D */
            code === 108 || code === 76 || /* l L */
            code === 102 || code === 70 /* f F */) {
            const prev = i > 0 ? text.charCodeAt(i - 1) : 0;
            if (prev >= 48 && prev <= 57 && i + 1 < len) {
                const next = text.charCodeAt(i + 1);
                const isSep = next === 44 /* , */ ||
                    next === 125 /* } */ ||
                    next === 93 /* ] */ ||
                    next === 32 ||
                    next === 10 ||
                    next === 13 ||
                    next === 9;
                if (isSep || /\s/.test(text[i + 1])) {
                    if (i > segStart)
                        out.push(text.slice(segStart, i));
                    i++;
                    segStart = i;
                    continue;
                }
            }
        }
        i++;
    }
    if (segStart === 0)
        return text;
    if (segStart < len)
        out.push(text.slice(segStart));
    return out.join('');
}
export class AttributeQuery {
    dataServiceUrl;
    datasourceName;
    datasetName;
    idField;
    _fields;
    _chunkSize;
    _formatOption;
    _fetch;
    _authenticate;
    _cache = new Map();
    /** 进行中的分片请求（按 id 序列去重） */
    _inflight = new Map();
    _schema = null;
    _schemaPromise = null;
    _resolvedFields = null;
    _format = null;
    _formatPromise = null;
    _stats = { requests: 0, bytes: 0, ms: 0 };
    constructor(options) {
        if (!options?.dataServiceUrl)
            throw new Error('[s3m] AttributeQuery 缺少 dataServiceUrl');
        const full = options.datasetName?.includes(':') ? options.datasetName : `DataSource:${options.datasetName ?? ''}`;
        const [ds, name] = full.split(':');
        if (!name)
            throw new Error(`[s3m] datasetName 格式应为 "数据源:数据集"，收到 "${options.datasetName}"`);
        // 数据源也不能为空：`":foo"` 会拼出 `/datasources/name//datasets/name/foo`，
        // 服务端 404，报错信息里看不出是配置写错了。
        if (!ds)
            throw new Error(`[s3m] datasetName 缺少数据源（收到 "${options.datasetName}"）`);
        this.dataServiceUrl = options.dataServiceUrl.replace(/\/+$/, '');
        this.datasourceName = ds;
        this.datasetName = name;
        this.idField = options.idField ?? DEFAULT_ID_FIELD;
        this._fields = options.fields?.length ? options.fields : null;
        // `??` 只挡 null / undefined，NaN / 0 / 负数会原样进来：
        //   NaN → `todo.slice(0, 0 + NaN)` 是空数组，于是发出一个 `SmID IN ()` 的空查询，
        //         之后再也不会请求（i += NaN 直接跳出循环）—— 表现是「查不到任何属性」。
        //   0 / 负数 → 每轮切出空块，死循环发空请求。
        const cs = options.chunkSize;
        this._chunkSize =
            typeof cs === 'number' && Number.isFinite(cs) && cs >= 1 ? Math.floor(cs) : DEFAULT_CHUNK_SIZE;
        this._formatOption = options.format ?? 'auto';
        this._fetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
        this._authenticate = options.authenticate;
    }
    /** 数据集的 REST 路径：.../datasources/name/{ds}/datasets/name/{name} */
    get datasetPath() {
        return `${this.dataServiceUrl}/datasources/name/${encodeURIComponent(this.datasourceName)}/datasets/name/${encodeURIComponent(this.datasetName)}`;
    }
    /** 带鉴权的请求：走本查询的传输层（`fetchImpl` 或全局 fetch，未配鉴权时参数原样透传；401 时触发一次带上下文的续期重试） */
    async _request(url, init) {
        const res = await authFetch(url, this._authenticate, 'attributes', init, this._fetch);
        if (res.status === 401 && this._authenticate && !init?.signal?.aborted) {
            return authFetch(url, this._authenticate, 'attributes', init, this._fetch, {
                attempt: 1,
                lastStatus: 401,
            });
        }
        return res;
    }
    /** 累计的请求代价（不清零，用来观察整体开销） */
    get stats() {
        return { ...this._stats };
    }
    /** 字段表（顺手也用来判断「这个数据集到底有没有属性表」） */
    async loadSchema() {
        if (this._schema)
            return this._schema;
        if (this._schemaPromise)
            return this._schemaPromise;
        this._schemaPromise = (async () => {
            const res = await this._request(`${this.datasetPath}/fields.json`);
            this._stats.requests++;
            if (!res.ok)
                throw new Error(`[s3m] 读取字段表失败 ${res.status}：${this.datasetPath}/fields.json`);
            const json = (await res.json());
            this._schema = (json.fieldNames ?? []).map((name) => ({ name }));
            return this._schema;
        })().finally(() => {
            this._schemaPromise = null;
        });
        return this._schemaPromise;
    }
    /** 已经缓存过、不需要再请求的 id */
    hasCached(smid) {
        return this._cache.has(smid);
    }
    clearCache() {
        this._cache.clear();
        this._stats = { requests: 0, bytes: 0, ms: 0 };
    }
    /**
     * 按 SmID 批量取属性。自动跳过已缓存的、按 chunkSize 分片，并丢弃几何。
     * 缓存的是**整行**（全部字段），所以换专题字段时不会再发请求。
     */
    async queryBySmids(smids) {
        const ids = [...new Set(smids.filter((n) => Number.isFinite(n)))];
        const result = new Map();
        for (const id of ids) {
            const hit = this._cache.get(id);
            if (hit)
                result.set(id, hit);
        }
        const todo = ids.filter((id) => !this._cache.has(id));
        if (!todo.length)
            return result;
        const fields = await this._resolveFields();
        // 先预热一次响应格式，避免下方并发分片同时发出重复的 features.json 探测请求
        await this._resolveFormat();
        const chunks = [];
        for (let i = 0; i < todo.length; i += this._chunkSize) {
            chunks.push(todo.slice(i, i + this._chunkSize));
        }
        const CONCURRENCY = 4;
        let cursor = 0;
        const runWorker = async () => {
            while (cursor < chunks.length) {
                const chunk = chunks[cursor++];
                // 同一批 id 的并发查询（多个图层 / 多次 hover 同时触发）共享同一次请求
                const key = chunk.join(',');
                let inflight = this._inflight.get(key);
                if (!inflight) {
                    inflight = this._queryChunk(chunk, fields).finally(() => this._inflight.delete(key));
                    this._inflight.set(key, inflight);
                }
                const rows = await inflight;
                for (const [id, row] of rows) {
                    this._cache.set(id, row);
                    result.set(id, row);
                }
            }
        };
        const workers = Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, () => runWorker());
        await Promise.all(workers);
        return result;
    }
    async _resolveFields() {
        if (this._resolvedFields)
            return this._resolvedFields;
        if (this._fields) {
            this._resolvedFields = this._fields;
            return this._resolvedFields;
        }
        const schema = await this.loadSchema();
        const fields = schema.map((f) => f.name).filter((n) => !SKIP_FIELDS.has(n.toLowerCase()));
        this._resolvedFields = fields.length ? fields : [this.idField];
        return this._resolvedFields;
    }
    /**
     * 选响应格式。
     *
     * 模型数据集的体积几乎全是 `geometry.model`（byte[]），fastjson 用 hex 表示只要 2 字符/字节，
     * json 是十进制数字数组（3~4 字符/字节），所以 fastjson 又快又小；
     * 二维数据集的几何是坐标数组（double），hex 反而比十进制更胖（实测 3.9KB vs 2.4KB/条），
     * 这种就留在 json。用 `features.json` 返回的 geometryType 判断，一次几十字节，跟着实例缓存。
     */
    async _resolveFormat() {
        if (this._format)
            return this._format;
        if (this._formatOption !== 'auto')
            return (this._format = this._formatOption);
        if (this._formatPromise)
            return this._formatPromise;
        this._formatPromise = (async () => {
            try {
                const res = await this._request(`${this.datasetPath}/features.json?fromIndex=0&toIndex=1`);
                this._stats.requests++;
                // 必须先看 res.ok：404 / 500 的响应体往往是一段 HTML 或 `{"error":…}`，
                // `res.json()` 要么抛、要么解出没有 geometryType 的对象 —— 后者会被判成
                // 「二维数据集」从而永久锁死在 json 格式（模型数据集的体积要翻好几倍）。
                if (!res.ok)
                    throw new Error(`HTTP ${res.status}`);
                const json = (await res.json());
                const isModel = String(json.geometryType ?? '').toUpperCase().includes('MODEL');
                this._format = isModel ? 'fastjson' : 'json';
            }
            catch {
                // 探测失败就当模型数据集处理：S3M 场景下这是绝大多数
                this._format = 'fastjson';
            }
            return this._format;
        })().finally(() => {
            this._formatPromise = null;
        });
        return this._formatPromise;
    }
    async _queryChunk(ids, fields) {
        const body = {
            getFeatureMode: 'SQL',
            datasetNames: [`${this.datasourceName}:${this.datasetName}`],
            // 服务端会忽略它，但留着：将来遇到真的听话的版本就能省下全部几何
            queryOption: 'ATTRIBUTE',
            queryParameter: {
                attributeFilter: `${this.idField} IN (${ids.join(',')})`,
                fields,
            },
        };
        const format = await this._resolveFormat();
        const raw = await this._post(body, format);
        let json;
        try {
            json = this._parse(raw);
        }
        catch (e) {
            // fastjson 的方言没吃透时留一条退路，别让一次格式变更把功能整个弄挂
            if (format !== 'fastjson')
                throw e;
            json = this._parse(await this._post(body, 'json'));
        }
        if (json.error)
            throw new Error(`[s3m] 属性查询失败：${json.error.errorMsg ?? '未知错误'}`);
        const out = new Map();
        for (const f of json.features ?? []) {
            const names = f.fieldNames ?? [];
            const values = f.fieldValues ?? [];
            const row = {};
            for (let i = 0; i < names.length; i++)
                row[names[i]] = values[i];
            // 优先用 idField（SmID）关联，拿不到才退回要素 ID。
            // `Number('')` 和 `Number(null)` 都是 0 —— 空字符串 / null 的 ID 会被当成
            // 「SmID = 0 的那一行」写进结果与缓存，之后查 0 号永远命中这条假数据。
            const rawId = row[this.idField] ?? f.ID;
            const id = typeof rawId === 'number'
                ? rawId
                : typeof rawId === 'string' && rawId.trim() !== ''
                    ? Number(rawId)
                    : NaN;
            if (Number.isFinite(id))
                out.set(id, row);
        }
        return out;
    }
    async _post(body, format) {
        const t0 = performance.now();
        const res = await this._request(`${this.dataServiceUrl}/featureResults.${format}?returnContent=true`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const text = await res.text();
        this._stats.requests++;
        this._stats.bytes += text.length;
        this._stats.ms += Math.round(performance.now() - t0);
        if (!res.ok)
            throw new Error(`[s3m] 属性查询失败 ${res.status}：${text.slice(0, 200)}`);
        return text;
    }
    _parse(text) {
        // 判据要和净化器认的后缀集合一致：漏了 f/F 时 `{"v":0.5F}` 不触发净化，
        // JSON.parse 直接抛语法错，整次属性查询失败。
        const needsFix = text.includes("x'") || /\d[dDlLfF](?=\s*[,}\]])/.test(text);
        return JSON.parse(needsFix ? sanitizeFastjson(text) : text);
    }
}
//# sourceMappingURL=AttributeQuery.js.map