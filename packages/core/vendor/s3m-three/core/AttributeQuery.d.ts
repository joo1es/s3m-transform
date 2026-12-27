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
import { type AuthenticateFn } from './AuthFetch.js';
export interface AttributeQueryOptions {
    /** 数据服务根地址，形如 https://host/iserver/services/data-xxx/rest/data */
    dataServiceUrl: string;
    /** 数据集，支持 "DataSource:zhoubian" 或只写 "zhoubian"（默认补 DataSource:） */
    datasetName: string;
    /** 与 S3M 单体 ID 对应的字段，默认 SmID（对应 scp 里的 idFieldName） */
    idField?: string;
    /** 只取这些字段，默认取字段表里除几何/索引外的全部（推荐留空，全字段进缓存后换字段零请求） */
    fields?: string[];
    /** 每次请求带多少个 id，默认 200 */
    chunkSize?: number;
    /** 响应格式，默认 'auto'：模型数据集用 fastjson（模型是 byte[]，hex 比数字数组省 43%），
     *  二维数据集用 json（坐标是 double，hex 反而更胖）。也可以强制指定 */
    format?: 'auto' | 'fastjson' | 'json';
    /** 便于测试时替换，默认用全局 fetch */
    fetchImpl?: typeof fetch;
    /**
     * 鉴权适配函数（不填则用图层级的 `authenticate`）。请求发出前过一遍，
     * 可改写 URL（加 `?token=`）或附加请求头。见 `AuthenticateFn`。
     */
    authenticate?: AuthenticateFn;
}
export interface AttributeField {
    name: string;
    type?: string;
    alias?: string;
}
export type AttributeRow = Record<string, string | number>;
/** 一次查询的代价，用来在 UI 上展示「查了多大、发了几个请求」 */
export interface AttributeQueryStats {
    requests: number;
    bytes: number;
    ms: number;
}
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
export declare function sanitizeFastjson(text: string): string;
export declare class AttributeQuery {
    readonly dataServiceUrl: string;
    readonly datasourceName: string;
    readonly datasetName: string;
    readonly idField: string;
    private readonly _fields;
    private readonly _chunkSize;
    private readonly _formatOption;
    private readonly _fetch;
    private readonly _authenticate;
    private readonly _cache;
    /** 进行中的分片请求（按 id 序列去重） */
    private readonly _inflight;
    private _schema;
    private _schemaPromise;
    private _resolvedFields;
    private _format;
    private _formatPromise;
    private _stats;
    constructor(options: AttributeQueryOptions);
    /** 数据集的 REST 路径：.../datasources/name/{ds}/datasets/name/{name} */
    get datasetPath(): string;
    /** 带鉴权的请求：走本查询的传输层（`fetchImpl` 或全局 fetch，未配鉴权时参数原样透传；401 时触发一次带上下文的续期重试） */
    private _request;
    /** 累计的请求代价（不清零，用来观察整体开销） */
    get stats(): AttributeQueryStats;
    /** 字段表（顺手也用来判断「这个数据集到底有没有属性表」） */
    loadSchema(): Promise<AttributeField[]>;
    /** 已经缓存过、不需要再请求的 id */
    hasCached(smid: number): boolean;
    clearCache(): void;
    /**
     * 按 SmID 批量取属性。自动跳过已缓存的、按 chunkSize 分片，并丢弃几何。
     * 缓存的是**整行**（全部字段），所以换专题字段时不会再发请求。
     */
    queryBySmids(smids: number[]): Promise<Map<number, AttributeRow>>;
    private _resolveFields;
    /**
     * 选响应格式。
     *
     * 模型数据集的体积几乎全是 `geometry.model`（byte[]），fastjson 用 hex 表示只要 2 字符/字节，
     * json 是十进制数字数组（3~4 字符/字节），所以 fastjson 又快又小；
     * 二维数据集的几何是坐标数组（double），hex 反而比十进制更胖（实测 3.9KB vs 2.4KB/条），
     * 这种就留在 json。用 `features.json` 返回的 geometryType 判断，一次几十字节，跟着实例缓存。
     */
    private _resolveFormat;
    private _queryChunk;
    private _post;
    private _parse;
}
//# sourceMappingURL=AttributeQuery.d.ts.map