import type { Anchor } from '../core/types.js';
import type { AnchorOverride, DatasetKind, GeoBounds, SpatialReference } from './types.js';
export type { AnchorOverride, SpatialReference } from './types.js';
export declare function usableGeoBounds(b: unknown): GeoBounds | null;
/** 兼容解析 JSON 与 XML 格式的 SuperMap .scp / config 配置文件（导出以便单测与自建数据集列表复用） */
export declare function parseConfigText(text: string): Record<string, unknown>;
/**
 * 按 config 的类型标记识别数据集类别。
 *
 * 同一个 `…/datas/<名>/config` URL 底下可能是模型、地形、影像三种完全不同的缓存
 * （FORMAT-NOTES 第二章）。地形/影像是按 Level0 金字塔寻址的栅格缓存，**没有瓦片清单**，
 * 当模型加载只会一路走到「配置中缺少 root tile」，把「类型不支持」伪装成「配置缺字段」
 * （issue #7：混合服务第一个数据集 beijingdem 是 Terrainz 地形缓存）。
 *
 * 判别字段取自实测（supermapol 3D-OlympicGreen_Plan，2026-10-30）：
 *   地形 XML： FileExtentName = Terrainz
 *   影像 XML： FileExtentName = jpg_png（扩展名样式，不可靠）+ Type = Image
 *   模型 XML： FileType = OSGBFile / OSGBCacheFile，无 FileExtentName / Type
 *
 * 保守原则：只有认出确凿的非模型标记才判 terrain / imagery，其余（含 JSON 配置、
 * 无标记的 XML）一律 'model' —— 保证「认不出」时行为与旧版一致（不变式 ①）。
 */
export declare function classifyDatasetKind(config: Record<string, unknown> | null | undefined): DatasetKind;
/** 拼一句能区分 config 形态的上下文（FileExtentName / Type / fileType / dataType），供报错使用 */
export declare function configTypeHint(config: Record<string, unknown>): string;
/**
 * 从 config 的 `extensions.attachFiles` 里挑出数据集级水面特效文件（`*.water`）。
 *
 * 实测形态（supermapol 3D-CBD-2 / datas/Lake@CBD）：
 * ```json
 * "extensions": { "attachFiles": [ { "attachFile": "955833.water" } ] }
 * ```
 *
 * 返回**文件名**而不是绝对 URL：URL 由调用方按 configUrl 解析（和 rootTiles 同一条规则），
 * 这样本函数保持纯函数、可单测。没有 .water 附件时返回 `null` —— 调用方据此完全不发请求。
 */
export declare function readWaterAttachFile(config: Record<string, unknown> | null | undefined): string | null;
/** 从 configUrl 里抠出数据集名（…/datas/<名>/config）；抠不出就原样返回，报错时能对上服务里的数据集 */
export declare function datasetNameOf(configUrl: string): string;
/**
 * 定位锚点。规范里 position 是局部 ENU 坐标系原点，
 * 但实际数据里 position 偶尔是生产时的占位值（与 geoBounds 不符），
 * 所以这里做一次一致性检查，不一致就退回 geoBounds 中心。
 *
 * 前提是 geoBounds 真的可用：OSGB/SuperMapCache 这类配置只给米制局部包围盒，
 * 全 0 的退化框不能反过来否定一个正常的 position —— 那等于把模型甩到 (0,0)。
 */
export declare function resolveAnchor(config: Record<string, unknown>): Anchor;
/**
 * 读 .scp 的空间参考字段。
 *
 * 只做记录与判别：库不引 proj4、不做 EPSG 反算——按超图官方 JS SDK 的口径，
 * 投影由生产端负责，运行时最多按 `position.unit` 决定「要不要再投一次」
 * （S3M_JS/S3M_module/S3MTiles/S3MTilesLayer.js:410-425）。这里把信息暴露出来，
 * 让上层能识别「这份数据不是经纬度」，而不是等模型被摆到大西洋才纳闷。
 */
export declare function readSpatialReference(config: Record<string, unknown>): SpatialReference;
/**
 * 把「没有地理参考」的数据整体挂到指定经纬度上：改写 position，并把 geoBounds
 * 一起搬过去，否则 `getBounds()` / `fitBounds()` 仍会拿原始米值当经纬度、把镜头
 * 甩到几内亚湾。
 *
 * 顶点不动：它们本来就是相对 position 原点的局部 ENU 米，换原点后照常使用。
 * 不修改入参，返回新 config —— App 还能拿原始 config 做诊断。
 */
export declare function applyAnchorOverride(config: Record<string, unknown>, override: AnchorOverride): Record<string, unknown>;
/**
 * 若 `.scp` 声明了受支持的投影坐标系（如 Web Mercator / CGCS2000 高斯-克吕格 / UTM）
 * 且坐标单位为米，则将 `position` 与 `geoBounds` 自动反算为经纬度并返回一个新 config。
 * 无法反算或已是地理坐标系时返回 `null`（不修改入参）。
 */
export declare function reprojectConfigToGeographic(config: Record<string, unknown>): Record<string, unknown> | null;
//# sourceMappingURL=config.d.ts.map