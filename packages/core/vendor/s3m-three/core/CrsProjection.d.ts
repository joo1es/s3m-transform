/**
 * 常用投影坐标系（EPSG）→ 经纬度（WGS84 / CGCS2000）零依赖精确反算
 *
 * 覆盖国内 GIS 与国际工程三维最常见投影：
 *   - Web Mercator：`EPSG:3857` / `EPSG:900913`
 *   - CGCS2000 高斯-克吕格 3°带（带带号 `4513..4533`，无带号 `4534..4554`）
 *   - CGCS2000 高斯-克吕格 6°带（带带号 `4491..4501`，无带号 `4502..4512`）
 *   - Xian 1980 高斯-克吕格 3°带（`2349..2390`）与 6°带（`2327..2348`）
 *   - Beijing 1954 高斯-克吕格 3°带（`2401..2442`）
 *   - WGS84 UTM 北半球（`32601..32660`）与南半球（`32701..32760`）
 *   - 自定义扩展：`registerCrsConverter(epsg, fn)` 支持挂载 proj4 或业务局部坐标系转换
 */
export type CrsConverterFn = (x: number, y: number) => {
    lon: number;
    lat: number;
} | null;
/** 注册自定义 EPSG → 经纬度反算函数；传 null 注销 */
export declare function registerCrsConverter(epsg: number, fn: CrsConverterFn | null): void;
/** 是否为内置或已注册的投影 EPSG 代码 */
export declare function isSupportedProjectedEpsg(epsg: number | null | undefined): boolean;
/** 将投影坐标 (x, y)（米）反算为经纬度 (lon, lat)（度）；不支持的 EPSG 返回 null */
export declare function projectToLonLat(epsg: number, x: number, y: number): {
    lon: number;
    lat: number;
} | null;
//# sourceMappingURL=CrsProjection.d.ts.map