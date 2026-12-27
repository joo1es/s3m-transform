# ROADMAP.md — 工业级分阶段 TDD 实施计划

所有阶段严格遵循 **先写失败单测 → 实现 → 单测全绿 → 真实数据端到端 + 实机浏览器双屏视觉验收** 的闭环，且从 M0 起强制执行 **中英双语键对齐** 与 **零外部 CDN 离线自包含** 门禁。

---

## 本地与在线验证样例清单（开箱即用）

| 样例 | 路径 / URL | 覆盖特性 |
|---|---|---|
| **CBD v3.0（7 块完整树）** | `../s3m-maplibre/demo/data/CBD/cbd.scp` | S3M v3.0、2 分量 `TextureCoordMatrix`、双纹理烘焙阴影、OBB、`SmID` 单体、0 404 |
| **CBD v1.0（经典非图集）** | `../s3m-spec/S3M_SDK/S3M_JS/data/CBD/cbd.scp` | S3M v1.0、非图集双纹理烘焙阴影 |
| **comModel（实例化单体）** | `../s3m-maplibre/demo/data/comModel/comModel.scp` | `instanceMode` 实例化细构件、多级 LOD、`position` 占位修正 |
| **sculpture（3DGS 局部米）** | `../s3m-maplibre/demo/data/sculpture/sculpture.scp` | `crs=epsg:0`、`position.unit=Meter`、Draco 3DGS |
| **Building@CBD（在线）** | `https://www.supermapol.com/realspace/services/3D-CBD/rest/realspace/datas/Building@CBD/config` | `.s3mblock` + 外部 `.texblock` 高并发图集拼接 |
| **SubwayStationCombined（在线）** | `https://www.supermapol.com/realspace/services/3D-local3DCache-SubwayStationCombined/rest/realspace/datas/SubwayStationCombined/config` | S3M v3.01、CRN 纹理（`compressType=50000`）、地下工程 OBB |
| **寿宁阁（在线）** | `https://www.supermapol.com/realspace/services/3D-ShouNingGe/rest/realspace/datas/寿宁阁/config` | v3.01 + MeshOpt 3DGS 无索引包 |
| **索菲亚教堂（在线）** | `https://www.supermapol.com/realspace/services/3D-suofeiya_church/rest/realspace/datas/Config/config` | S3M 1.x XML + `.s3m` 倾斜摄影 |

---

## 里程碑规划

### M0 — 工程骨架、双语基建与纯数学基石（1~2 天）
- [x] 初始化 Bun workspace（`packages/core`、`packages/cli`、`packages/web`），配置严格 TypeScript（`tsconfig.base.json`）与 `bun test`。
- [x] 搭建原生中英双语基础设施（`packages/core/src/i18n`：`zh-CN` / `en-US` 强类型字典、专业术语表、Locale 探测、插值引擎）与结构化错误码目录（`packages/core/src/errors`：`E1xxx–E5xxx`），用单测锁死 100% 键与占位符对齐。
- [x] 实现并 TDD 锁定基础地理与 3D 数学（`packages/core/src/math`）：
  - WGS84 椭球 ENU ↔ ECEF 4×4 列主序矩阵及逆矩阵（与 Cesium `Transforms.eastNorthUpToFixedFrame` 精度误差 `< 1e-9`）；
  - Z-up ↔ Y-up 坐标 / 法线 / 4×4 矩阵共轭互逆变换与 RTC 局部去中心化；
  - OBB 12 浮点表示、8 角点展开、AABB/球体转 OBB 与父严格包裹子合并；
  - `rangeMode` + `rangeValue` ↔ `geometricError` 双向换算与自底向上单调约束。

### M1 — S3M → 3D Tiles 1.1 最小闭环 MVP & Pre-flight 体检（3~4 天）
- [x] 接入 `../s3m-maplibre/packages/s3m-three` 纯解析模块，实现 `TileFS`（`NodeTileFS` + `MemoryTileFS`，支持 UTF-8/GBK 自动探测）与 `ImageCodec`（CLI `sharp` 版，WebP/PNG）。
- [x] 实现转换前数据集深度体检引擎（`inspectDataset`）与双语 CLI 基础命令（`inspect`、`convert`，支持 `--lang zh|en`、`--format json`）。
- [x] 打通 `S3M → TileIR → @gltf-transform GLB + tileset.json` 主链路（含 `TextureCoordMatrix` 无损子图集拆解与双纹理烘焙阴影 `occlusionTexture` 映射）。
- [x] 跑通本地 **CBD v3.0（7 块）** 与 **CBD v1.0**，在真实浏览器双屏对照验收：位置偏差 `< 1cm`（实测 `5.66 mm`）、面数 100% 守恒、贴图方向不翻转、烘焙阴影对齐保留、中英双语切换与控制台 0 报错。

### M2 — 攻克复杂分支、高压缩管线与脏数据容错（4~5 天）
- [x] 完整实现 **`TextureCoordMatrix` 2 分量无损子图裁切**（白哨兵桶 / 整图桶 / 子图桶 + 跨图元纹理去重 + 自动 `OPAQUE → MASK` 镂空透明保留 + `bake-diffuse` 烘焙合图）。
- [x] 完整实现 **`.s3mblock` + `.texblock`** 外挂图集适配与 `HttpReadTileFS`（支持在线 iServer 鉴权直抓与本地目录）。
- [x] 补齐 S3M 1.x `.osgb → .s3m` 路径适配与 `comModel` GPU 实例化（**`EXT_mesh_gpu_instancing`**，实机验收 `67,226 vs 67,226` 面、`ΔBox = 0.00 mm`）。
- [x] 接入 **KTX2（`toktx` UASTC/ETC1S + 缺失自动 `E4002` 回退 WebP）** 纹理编码与 **MeshOpt（`EXT_meshopt_compression` + `KHR_mesh_quantization`）** 几何压缩。
- [x] 支持输出单文件 **`.3tz`（OGC 3D Tiles 1.1 Archive 含 `@3dtilesIndex1@` 二进制索引）**、外部子 `tileset.json` 切分、GeoJSON ROI 裁切、`--height-offset` 高程偏移与 `--on-error fail|skip|repair` 分级容错。

### M3 — 单体化属性、点云、3DGS 与审计级 `--verify` 门禁（3~4 天）
- [x] 写入 **`EXT_mesh_features`（`_FEATURE_ID_0`）** + **`EXT_structural_metadata`** + **`EXT_texture_webp`**，补齐 `.s3md`（zlib JSON）属性解析；支持 `--to glb [--smid <id>]` 单体精准导出。
- [x] 支持点云（glTF `POINTS` + ASPRS 分类色）与 3DGS（`gsScale`/`gsRotation` → `_SCALE`/`_ROTATION`/`_OPACITY`）。
- [x] 实现审计级 `--verify` 门禁：数学不变量（OBB `< 1cm`、`SmID` 一致性）+ **Khronos `gltf-validator`（0 Error）** + **OGC 3D Tiles 1.1 Schema** 校验，生成 `verify-report.json` 与零外联可打印双语单页 `verify-report.html`；补齐有界并发池（`--concurrency`）与 `--resume` 断点续传。

### M4 — 专业级中英双语 Web 工作台 + Local Studio 模式（4~5 天）
- [x] 实现 `DirectoryHandleTileFS`（File System Access API）+ `ZipWriteTileFS`（`fflate`）+ `BrowserImageCodec`（`OffscreenCanvas` + 本地打包 WASM）+ 离线纯浏览器管线（100% 离线零外部 CDN）。
- [x] 搭建专业暗色停靠式工作台（`packages/web`）：
  - 原生中英无刷新切换（`中 / EN`）与双语参数原理解析 Tooltip；
  - Pre-flight 体检面板、工程预设配方（导入/导出 `s3m-transform.config.json` + 一键复制等效 CLI 命令）、实时瓦片遥测与结构化错误日志；
  - **专业双屏质检视口（Dual QA Viewport）**：左右分屏 / 卷帘滑块 / 像素差异热力图（SSIM/PSNR）、诊断着色器（线框 / OBB / LOD / UV / AO / 法线 / `SmID` 伪彩）、双向 `SmID` 拾取属性 Diff 与毫米级坐标探针。
- [x] 实现 `s3m-transform studio` 本地服务模式：将离线 Web 工作台内嵌至 CLI，自动连接原生多核后端，实现零 Electron 臃肿的桌面级体验。

### M5 — 反向转换：3D Tiles 1.0 / 1.1 → S3M v3.01（4~5 天）
- [x] 实现 `Tiles3DReader`（1.1 `.glb` + 1.0 `.b3dm`/`.i3dm`/`.pnts`，支持 `EXT_mesh_gpu_instancing` / `EXT_meshopt_compression` / `KHR_mesh_quantization` / `EXT_structural_metadata`）→ Z-up ENU 中间表示。
- [x] 实现 `S3MBWriter`（标准 S3M v3.01 `.s3mb` + `.scp` + `.s3md`，支持 WebP / PF_RGBA8 镂空透明、PBR + 烘焙 AO、GPU 实例化 `instanceMode=16`、单体 `pickInfo` 与权威 OBB）。
- [x] 双向往返回归测试：`CBD S3M → 3D Tiles 1.1 → S3M v3.01` 与 `comModel` GPU 实例化往返全部通过，喂给 `s3m-three` 实机双屏渲染对比验收（`ΔBox = 0.00 mm`、面数 `4815 vs 4815`、贴图/阴影/透明/单体 0 漂移）。

### M6 — 单文件二进制交付、性能基准、预览展示与自动化发布（2 天）
- [x] `bun build --compile` 输出 Windows / macOS / Linux 单文件二进制（内置 CLI + Local Studio 离线前端资源）+ npm 包（`@s3m-transform/core` + `s3m-transform`）构建与发布配置。
- [x] 建立性能基准门禁（`bun run bench`：瓦片/秒吞吐、峰值内存上限、体积压缩比、离线无外联检测）。
- [x] 采集并嵌入高清实机预览图至 `README.md` 与 `README.zh-CN.md`（中英双语双屏工作台、审计报告、双向往返 `ΔBox = 0.00 mm` 验收图）。
- [x] 配置 GitHub Actions **GitHub Pages 自动发布**（`.github/workflows/pages.yml` 自动构建 `packages/web/dist` 纯前端离线在线工作台并发布至 Pages）。
- [x] 配置 GitHub Actions **自动发版流水线**（`.github/workflows/release.yml`：`v*` tag 触发全量单测门禁 + Win/Mac/Linux 三端二进制打包 + GitHub Releases 自动发版 + npm 自动发布）。
- [x] 完善中英文文档与示例配方。
