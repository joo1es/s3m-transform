/**
 * 地理坐标适配器（宿主无关）
 *
 * S3M 顶点是数据集局部 ENU 米制坐标，最终要落到宿主的「世界坐标」体系里
 * （MapLibre 的 Web 墨卡托归一化坐标、纯 three 场景的局部坐标……）。
 * 这个文件只定义接口与默认实现，不依赖任何宿主：
 *
 *   - `GeoAdapter`       —— 宿主需要提供的两个转换函数
 *   - `mercatorFromLngLat` / `lngLatFromMercator` —— 标准 Web 墨卡托换算（WGS84 椭球）
 *   - `worldFromLngLat` / `lngLatFromWorld` —— 带兜底的封装：
 *       有 adapter 用 adapter（自动适配 MapLibre v5+ 任意 CRS / 自定义投影），
 *       没有就平滑回退到标准 Web 墨卡托。
 *   - `enuToLngLat` / `lngLatToEnu` —— WGS84 椭球高精度局部坐标互转
 *
 * MapLibre / Mapbox 的 adapter 实现见 s3m-maplibre 包的 MapLibreGeoAdapter.ts。
 */
/** WGS84 椭球长半轴 a（米） */
export declare const WGS84_A = 6378137;
/** WGS84 椭球扁率 f */
export declare const WGS84_F: number;
/** WGS84 椭球短半轴 b（米） */
export declare const WGS84_B: number;
/** WGS84 椭球第一偏心率平方 e² = 2f - f² ≈ 0.0066943799901413165 */
export declare const WGS84_E2: number;
/**
 * 球面墨卡托（EPSG:3857）半径（米）。
 *
 * 宿主（MapLibre / Mapbox）算「1 米 = 多少世界单位」用的是**球面**这一个半径：
 * `pixelsPerMeter = mercatorZfromAltitude(1, lat) · worldSize`，而
 * `mercatorZfromAltitude(1, lat) = 1 / (2π · R · cosφ)`。
 * 换算成归一化世界单位就是 `pixelsPerMeter / worldSize = 1/(2πR·cosφ)`。
 */
export declare const MERCATOR_R = 6378137;
/** 保持向下兼容：EARTH_RADIUS 对应 WGS84 长半轴 */
export declare const EARTH_RADIUS = 6378137;
/**
 * 卯酉圈曲率半径 N(φ) = a / √(1 - e² sin²φ)（米）
 */
export declare function primeVerticalRadius(latRad: number): number;
/**
 * 子午圈曲率半径 M(φ) = a(1 - e²) / (1 - e² sin²φ)^(3/2)（米）
 */
export declare function meridianRadius(latRad: number): number;
/**
 * 球面墨卡托的竖向尺度：1 米 = 多少归一化世界单位。
 *
 * **为什么竖向用球面、横向用椭球**：
 *
 * - 横向（x / 北向 y）由**经纬度网格**决定：底图瓦片按经纬度铺，模型顶点的经纬度由
 *   `enuToLngLat`（WGS84 椭球积分）算出，所以「ENU 米 → 墨卡托」这条捷径必须用同一套
 *   `N(φ)` / `M(φ)`，否则模型与底图错开 0.14%（东西）/ 0.26%（南北）。
 * - 竖向（高度）**没有**经纬度约束，它的口径由宿主定：宿主把 z 列乘 `pixelsPerMeter`，
 *   而 `pixelsPerMeter = mercatorZfromAltitude(1, lat) · worldSize` → 归一化后正是
 *   `1/(2π·R·cosφ)`，R 是**球面**半径 6378137。用椭球 N 会让楼高多出 0.138%。
 *
 * 39.9°N：球面 3.25323e-8，椭球 N 3.24875e-8。
 */
export declare function mercatorUnitPerMeterUp(latRad: number): number;
/**
 * Web 墨卡托的有效纬度上限（度）：`atan(sinh(π)) ≈ 85.0511287798`。
 *
 * 纬度取到 ±90° 时 `(1+sin)/(1-sin)` 是 `Infinity` / `0`，`log` 之后 y 直接变成
 * ±Infinity，整条瓦片链与相机定位一起崩。钳到这里就是墨卡托本身的定义域边界
 * （再往外地图本来就不画），不损失任何真实可显示的范围。
 */
export declare const MERCATOR_MAX_LAT = 85.0511287798;
/** 把经度回绕到 [-180, 180]：`enuToLngLat` 在锚点靠近日界线时会算出 181° 这种值 */
export declare function wrapLon(lon: number): number;
/**
 * 局部 ENU 米坐标 (east, north) → 经纬度 [lon, lat] (度)
 * 基于 WGS84 椭球中点曲率半径反解，在 100 km 范围内误差 < 1 cm。
 */
export declare function enuToLngLat(anchorLon: number, anchorLat: number, east: number, north: number): [number, number];
/**
 * 经纬度 (lon, lat) → 局部 ENU 米坐标 [east, north]
 * enuToLngLat 的逆运算。
 */
export declare function lngLatToEnu(anchorLon: number, anchorLat: number, lon: number, lat: number): [number, number];
/** 坐标转换结果类型 */
export interface WorldCoordinateResult {
    x: number;
    y: number;
    z: number;
    /** 东向：1 米 = 多少世界单位 (Web Mercator 东西向尺度 1 / (2π N cosφ)) */
    meterInMercatorEast: number;
    /** 北向：1 米 = 多少世界单位 (Web Mercator 南北向尺度 1 / (2π M cosφ)) */
    meterInMercatorNorth: number;
    /** 竖向（高程）：1 米 = 多少世界单位（默认与宿主 pixelsPerMeter 同口径，走球面 3857：1 / (2π R cosφ)，R = 6378137） */
    meterInMercatorUp: number;
    /** 兼容旧代码：等同于 meterInMercatorEast。注意：从原先的正球近似更新为更精准的 WGS84 椭球东向尺度 */
    meterInMercator: number;
    altitude: number;
}
/** 宿主地理坐标系能力：S3M 渲染层用到的就只有这两个方向 */
export interface GeoAdapter {
    /** 经纬度 + 高程 → 归一化世界坐标，并给出「1 米 = 多少世界单位」（含各向异性 East / North） */
    worldFromLngLat(lng: number, lat: number, altitude?: number): WorldCoordinateResult;
    /** 可选轻量版：仅求归一化世界坐标 {x, y}，跳过各向异性尺度差分（供每帧相机 ENU 反算用） */
    worldPointFromLngLat?(lng: number, lat: number, altitude?: number): {
        x: number;
        y: number;
    };
    /** 归一化世界坐标 → 经纬度 [lng, lat] */
    lngLatFromWorld(x: number, y: number): [number, number];
}
/** 经纬度 → 墨卡托归一化坐标（世界为 1×1）—— 默认墨卡托兜底（WGS84 椭球曲率半径与各向异性尺度） */
export declare function mercatorFromLngLat(lon: number, lat: number, altitude?: number): WorldCoordinateResult;
/** 墨卡托归一化坐标 → 经纬度 —— 默认墨卡托兜底 */
export declare function lngLatFromMercator(x: number, y: number): [number, number];
/**
 * 经纬度 + 高程 → 归一化世界坐标与尺度换算。
 * 优先使用宿主 adapter（自动适配 MapLibre v5+ 任意 CRS），
 * 若宿主未就绪或为老版本则平滑回退至标准 Web 墨卡托。
 */
export declare function worldFromLngLat(adapter: GeoAdapter | null, lon: number, lat: number, altitude?: number): WorldCoordinateResult;
/**
 * 归一化世界坐标 → 经纬度 [lng, lat]
 */
export declare function lngLatFromWorld(adapter: GeoAdapter | null, x: number, y: number): [number, number];
/**
 * 两个世界坐标点之间的场景 ENU 偏移（米）：`[east, north, up]`。
 *
 * 收口全仓唯一的世界坐标差分口径（`tilePlacement`、`DatasetManager.layoutDataset`、`S3MViewer.lngLatToPoint` 共用）：
 * - Web Mercator `[0, 1)` 坐标系跨 ±180° 日界线时自动做 `[-0.5, 0.5]` 最短弧折叠；
 * - 自定义米制平面 CRS（`sEast >= 1e-4`）不触发模 1 折叠，保持原米制位移。
 */
export declare function worldOffsetToEnu(adapter: GeoAdapter | null, anchor: {
    x: number;
    y: number;
    z: number;
    meterInMercator: number;
    meterInMercatorEast?: number;
    meterInMercatorNorth?: number;
    meterInMercatorUp?: number;
}, target: {
    x: number;
    y: number;
    z: number;
}): [number, number, number];
//# sourceMappingURL=GeoAdapter.d.ts.map