export interface GlossaryTerm {
  readonly id: string;
  readonly zh: string;
  readonly en: string;
  readonly noteZh: string;
  readonly noteEn: string;
}

/**
 * Standardized GIS / 3D Graphics bilingual terminology glossary.
 * Shared across CLI, Web Workbench tooltips, audit reports, and docs.
 */
export const GLOSSARY: readonly GlossaryTerm[] = [
  {
    id: 'sub-atlas-detiling',
    zh: '子图集无损拆解',
    en: 'Sub-Atlas De-tiling',
    noteZh: '针对 S3M TextureCoordMatrix / .s3mblock，将打包子区域裁切为标准 glTF REPEAT 纹理。',
    noteEn: 'Splits S3M TextureCoordMatrix / .s3mblock packed sub-regions into standard glTF REPEAT textures.',
  },
  {
    id: 'baked-occlusion',
    zh: '烘焙阴影 / 烘焙光照图',
    en: 'Baked Occlusion / Lightmap',
    noteZh: '将 S3M 双纹理 unit[1] + uv2 无损映射至 glTF occlusionTexture 或预合成漫反射。',
    noteEn: 'Preserves S3M dual-texture unit[1] + uv2 via glTF occlusionTexture or bake-diffuse compositing.',
  },
  {
    id: 'feature-batching',
    zh: '单体化 / 要素批次 (SmID)',
    en: 'Feature Batching (SmID)',
    noteZh: '通过 EXT_mesh_features 与 EXT_structural_metadata 保留逐构件 SmID 与业务属性表。',
    noteEn: 'Preserves per-feature SmID and attribute tables via EXT_mesh_features and EXT_structural_metadata.',
  },
  {
    id: 'sse',
    zh: '屏幕空间误差 (SSE)',
    en: 'Screen Space Error (SSE)',
    noteZh: 'OGC 3D Tiles 驱动 LOD 细化的屏幕像素几何误差度量（Cesium 默认阈值 16px）。',
    noteEn: 'OGC 3D Tiles screen-space geometric error metric driving LOD refinement (default 16px in Cesium).',
  },
  {
    id: 'obb',
    zh: '有向包围盒 (OBB)',
    en: 'Oriented Bounding Box (OBB)',
    noteZh: '3D Tiles boundingVolume.box 的 12 浮点中心与三半轴表示。',
    noteEn: '12-float center and three half-axes representation for 3D Tiles boundingVolume.box.',
  },
  {
    id: 'rtc-centering',
    zh: '局部坐标去中心化 (RTC)',
    en: 'RTC Local Centering',
    noteZh: '将大偏移顶点中心提取至 float64 节点平移，消除 GPU float32 远距离抖动。',
    noteEn: 'Extracts large tile offsets into float64 node translation to eliminate GPU float32 vertex jitter.',
  },
  {
    id: 'oblique-photogrammetry',
    zh: '倾斜摄影',
    en: 'Oblique Photogrammetry',
    noteZh: '多视角航拍重建的连续三维实景网格（常见于 OSGB / S3M 缓存）。',
    noteEn: 'Continuous reality mesh reconstructed from multi-angle aerial imagery (OSGB / S3M caches).',
  },
  {
    id: 'crs',
    zh: '空间参考系 (CRS)',
    en: 'Coordinate Reference System (CRS)',
    noteZh: '定义地理基准与投影方式（EPSG / WKT / CGCS2000 / 局部工程坐标）。',
    noteEn: 'Defines geodetic datum and map projection (EPSG / WKT / CGCS2000 / local planar coordinates).',
  },
  {
    id: 'preflight-inspection',
    zh: '转换前数据集体检',
    en: 'Pre-flight Dataset Inspection',
    noteZh: '正式转换前扫描坐标系、编码、压缩格式、图集结构与 404 风险。',
    noteEn: 'Scans CRS, text encoding, compression codecs, atlas layout, and 404 risks prior to conversion.',
  },
] as const;
