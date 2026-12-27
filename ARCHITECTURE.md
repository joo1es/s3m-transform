# ARCHITECTURE.md — 工业级 S3M ↔ 3D Tiles 1.1 无损转换与质检平台技术设计

本文档定义 `s3m-transform` 的工业级总体架构、零臃肿桌面交付策略、全链路中英双语（`zh-CN` / `en-US`）规范、专业 GIS/DCC 工作台交互设计、五大核心无损算法、脏数据容错与错误码体系，以及审计级合规校验门禁。

---

## 1. 仓库目录规划（Monorepo）

```text
s3m-transform/
├── packages/
│   ├── core/                  # 宿主无关纯 TS 核心（零 node:fs / DOM 强依赖，CLI/Studio/Browser 共用）
│   │   ├── src/
│   │   │   ├── i18n/          # 强类型中英双语字典（zh-CN / en-US）、专业术语表、Locale 探测与插值引擎
│   │   │   ├── errors/        # 结构化错误码目录（E1xxx–E5xxx）与双语排错建议
│   │   │   ├── math/          # WGS84 ENU↔ECEF 4×4、Z-up↔Y-up、OBB 合并、SSE↔geometricError 双向换算
│   │   │   ├── fs/            # TileFS 接口 + HttpTileFS / MemoryTileFS / ZipTileFS
│   │   │   ├── codec/         # ImageCodec & MeshCodec 抽象接口
│   │   │   ├── ir/            # 统一中间表示（TileTreeIR / TileMeshIR / MaterialIR / FeatureTableIR）
│   │   │   ├── inspect/       # 转换前数据集深度体检引擎（CRS / 版本 / 编码 / 压缩 / 图集 / 风险扫描）
│   │   │   ├── s3m/           # S3M 读取适配（复用 s3m-three 纯解析层）+ S3M v3.01 二进制写出器
│   │   │   ├── tiles3d/       # 3D Tiles 1.1 / glTF 2.0 读写（@gltf-transform + 扩展 + Schema 校验）
│   │   │   ├── transforms/    # 5 大无损算法：图集拆解 / 烘焙阴影 / 坐标变换 / OBB&GE / 单体属性 + ROI 裁切
│   │   │   ├── pipeline/      # 有界并发调度器、流式队列、去重缓存、断点续传、配置文件与 CLI 生成器
│   │   │   └── verify/        # 审计级自动校验器（数学不变量 + gltf-validator + 3D Tiles Schema + HTML/JSON 报告）
│   │   └── package.json
│   ├── cli/                   # Bun / Node CLI 入口 + 本地 Studio 服务 + 原生编解码器
│   │   └── src/
│   │       ├── index.ts       # 双语 CLI 参数解析、终端遥测 UI、NDJSON (--format json) 输出
│   │       ├── studio.ts      # 本地 Studio 服务（内置打包后的 web 静态资源 + 原生多核转换 RPC/WS）
│   │       ├── nodeFs.ts      # node:fs 原子流式读写 + 断点续传
│   │       ├── nodeCodec.ts   # sharp(libvips) + toktx(KTX-Software) + worker_threads 池
│   │       └── worker.ts
│   └── web/                   # 100% 离线自包含专业工作台（Vite + 零外部 CDN + 双屏质检视口）
│       └── src/
│           ├── i18n/          # 绑定 core/i18n 的响应式语言上下文（无刷新切换 + localStorage 持久化）
│           ├── transport/     # 双传输层自动适配：Direct Browser (FileSystem API) 或 Local Studio (Native RPC)
│           ├── browserFs.ts   # File System Access API (showDirectoryPicker) + fflate ZIP/.3tz 兜底
│           ├── browserCodec.ts# OffscreenCanvas + 本地打包 WASM (basis_universal / meshopt / draco)
│           ├── worker.ts      # Web Worker 池
│           ├── components/    # 专业暗色停靠式面板（Inspector / Configurator / Telemetry / Log / Report）
│           └── viewer/        # DualQAViewer：分屏/卷帘/热力图 + 诊断着色器 + 双向 SmID 拾取 + 坐标探针
├── tests/
│   ├── unit/                  # 纯数学、i18n 键对齐、错误码、编解码单测（bun test）
│   └── integration/           # 基于 ../s3m-maplibre/demo/data 与 ../s3m-spec 的真实数据端到端测试
├── package.json               # Bun Workspace 根配置
├── tsconfig.base.json         # 严格 TS 基线
├── ARCHITECTURE.md
├── ROADMAP.md
├── AGENTS.md
├── README.md                  # English README
└── README.zh-CN.md            # 简体中文 README
```

---

## 2. 三端合一与「零臃肿桌面壳」交付策略

工业用户常见两类部署诉求：一是服务器/CI 批量无人值守，二是桌面端可视化调参、质检与内网离线交付。**我们明确不引入 Electron（避免 150–250 MB Chromium 运行时膨胀与高内存开销）**，而是通过三层同构交付覆盖全部场景：

| 形态 | 适用场景 | 体积与依赖 | 性能与能力 |
|---|---|---|---|
| **1. 原生 CLI** | 服务器批处理、CI/CD 流水线、超大城市百 GB 场景 | 单文件二进制 ~50 MB（`bun build --compile`） | 原生多线程、`sharp`/`toktx`、恒定内存、NDJSON 日志流 |
| **2. Local Studio（`s3m-transform studio`）** | 桌面专业工程师可视化转换与双屏质检 | **与 CLI 共享同一个 ~50 MB 单文件二进制** | 内置 `packages/web` 离线静态包，自动唤起系统浏览器，后端走原生多核引擎与本地直读写，兼具桌面软件性能与零安装轻量体验 |
| **3. 纯静态浏览器工作台** | 涉密/内网零安装即开即用、GitHub Pages 在线体验 | 纯静态文件（< 15 MB 含全部本地 WASM） | File System Access API + Web Worker + 本地 WASM，数据 100% 不出本机、零后端、零外网请求 |

> 若未来有客户强制要求系统托盘/原生 OS 窗口，可在 M6 之后以 **Tauri（~10 MB，复用系统 WebView2）** 作为极薄可选外壳，核心代码零改动。

---

## 3. 全链路原生中英双语架构（`zh-CN` / `en-US`）

双语能力从 M0 起作为一等公民基础设施内置于 `packages/core/src/i18n`，严禁在业务逻辑、UI 组件或 CLI 中散落硬编码提示文本：

1. **强类型字典与 100% 键对齐门禁**：
   - 支持 `Locale = 'zh-CN' | 'en-US'`；
   - `t(key, params?, locale?)` 使用 TypeScript 模板字面量与键名联合类型编译期检查；
   - 单测 `tests/unit/i18n.test.ts` 强制校验 `zh-CN` 与 `en-US` 的键集合、插值变量占位符完全一致，缺失或拼错直接 CI 失败。
2. **四端统一覆盖**：
   - **Web 工作台**：顶栏提供 `中 / EN` 一键即时切换（无刷新、记住 `localStorage`、首次加载自动探测 `navigator.language`），所有专业技术参数均配双语原理与权衡 Tooltip；
   - **CLI**：支持 `--lang zh|en`（默认探测 `S3M_TRANSFORM_LANG` / `LC_ALL` / `LANG` / OS Locale），双语 `--help`、终端进度面板、错误诊断；
   - **审计质检报告**：JSON 保留结构化 `code` + `params` + 本地化文案，HTML 交付报告支持按指定语言生成或内嵌页内语言切换；
   - **工程文档**：`README.md`（英文）与 `README.zh-CN.md`（中文）同步维护。
3. **统一 GIS / 3D 专业术语词表（强制对齐）**：

| 中文术语 | 英文规范术语 | 说明 |
|---|---|---|
| 子图集无损拆解 | Sub-Atlas De-tiling | 针对 S3M `TextureCoordMatrix` / `.s3mblock` |
| 烘焙阴影 / 烘焙光照图 | Baked Occlusion / Lightmap | `unit[1]` + `uv2` 映射至 `occlusionTexture` 或 `bake-diffuse` |
| 单体化 / 要素批次 | Feature Batching (`SmID`) | `EXT_mesh_features` + `EXT_structural_metadata` |
| 屏幕空间误差 | Screen Space Error (SSE) | 3D Tiles LOD 切换度量 |
| 有向包围盒 | Oriented Bounding Box (OBB) | `boundingVolume.box` 12 浮点表示 |
| 局部坐标去中心化 | RTC Local Centering | 防 float32 远距离顶点抖动 |
| 倾斜摄影 | Oblique Photogrammetry | 连续三角网城市实景三维 |
| 空间参考系 | Coordinate Reference System (CRS) | EPSG / WKT / CGCS2000 / 局部工程坐标 |
| 转换前体检 | Pre-flight Dataset Inspection | 转换前全量元数据与风险扫描 |

---

## 4. 专业 GIS / DCC Web 工作台规范

`packages/web` 面向测绘、BIM 与数字孪生专业工程师设计，坚持「**精密仪表盘 / 暗色工程工作台**」美学（参考 Houdini / CloudCompare / Cesium ion），绝不做成消费级表单页：

- **停靠式多区布局**：
  - **顶栏**：工作模式标识（*Browser Local* / *Native Studio*）、工程预设下拉、配置导入/导出、`复制 CLI 命令` 按钮、`中 / EN` 语言切换；
  - **左侧面板 — 数据体检与管线配置**：
    - Pre-flight Inspector：展示 CRS/EPSG、锚点 WGS84/ENU、S3M 版本、压缩类型、图集与烘焙检测、编码探测（UTF-8/GBK）、预估输出体积、前置告警列表；
    - 管线参数：目标格式（3D Tiles 1.1 / `.3tz` / S3M v3.01 / 单体 `.glb`）、纹理编码（WebP / PNG / KTX2 UASTC / KTX2 ETC1S）、几何压缩（None / Quantization / MeshOpt / Draco）、烘焙阴影策略（`auto` / `occlusion` / `bake-diffuse`）、坐标系修正（高程偏移、锚点覆盖、GeoJSON ROI 裁切）、容错策略（`fail` / `skip` / `repair`）。
  - **主视口 — 专业双屏质检视口（Dual QA Viewport）**：
    - 三种对比模式：**左右分屏同相机** / **卷帘滑块（Swipe Curtain）** / **像素差异热力图（实时 SSIM / PSNR）**；
    - 诊断渲染通道：**标准 PBR** / **线框** / **OBB 包围体** / **LOD 层级伪彩** / **UV 棋盘格** / **纯 AO 烘焙通道** / **法线** / **`SmID` 单体伪彩**；
    - **双向交互拾取与属性 Diff**：点选任意建筑，双侧同步高亮对应 `SmID` 并展示源 `.s3md` 与目标 `EXT_structural_metadata` 逐字段对比；
    - **毫米级坐标探针**：悬停/点击实时读出 WGS84、ECEF、ENU 与双侧位置误差 `Δmm`。
  - **底部面板 — 实时遥测、结构化日志与审计报告**：
    - 瓦片树处理进度（Queued / Parsing / Transcoding / Written / Skipped / 404 / Failed）、实时吞吐曲线（tiles/s、MB/s）、内存与 Worker 负载；
    - 按级别与错误码过滤的结构化日志，支持一键导出排错诊断包（Diagnostic Bundle）。
- **100% 内网离线自包含约束**：
  - 禁止运行时请求任何公网 CDN（字体、图标、WASM、底图瓦片均本地打包或内置离线程序化网格/坐标系背景），满足涉密内网零外联要求。

---

## 5. 复用的兄弟仓库资产（`../s3m-maplibre`）

`s3m-three`（位于 `../s3m-maplibre/packages/s3m-three`，`0.4.71`）已完整覆盖 S3M v1.x / v2 / v3.0 / v3.01 / `.s3mblock` 解析且无 DOM/WebGL 依赖。

| 来源模块（`../s3m-maplibre/packages/s3m-three/src/`） | 能力 | 说明 |
|---|---|---|
| `core/S3MBParser.ts` | `.s3mb` v1/v2/v3/v3.01 全解析 | 含 zlib/Gzip/LZ4/Zstd、量化顶点、Draco、MeshOpt、SPZ、instanceMode=29 |
| `core/S3M1Parser.ts` | S3M 1.x (`.s3m`) 解析 | 兼容历史 OSGB 缓存服务 |
| `core/S3MBlockParser.ts` | `.s3mblock` + `.texblock` 解析 | 配合 `tileset/BlockAtlas.ts` 的外挂图集拼装逻辑 |
| `core/TileGeometry.ts` | 顶点解交错、图元三角化、2 分量 `TextureCoordMatrix` 拆分 | 已将 `[z0, z1]` 拆为 `aTexCoordZ` 与 `aSecTexCoordZ` |
| `core/TexCoordZ.ts` | `decodeTexMatrix` / `sampleTexCoord` 官方数学 | 图集拆解核心真相源 |
| `core/*TextureDecode.ts` | 全压缩纹理软解为 RGBA8 | 含 DXT1/3/5、CRN（`compressType=26/27/50000`）、ETC1/2、PVRTC、KTX2、WebP |
| `core/CrsProjection.ts` | EPSG 投影转 WGS84 经纬度 | 含国内 CGCS2000 / 高斯-克吕格 / UTM |
| `tileset/config.ts` | `.scp` / XML / JSON 配置解析 | 兼容 `position.x/y/z` 与 v3.01 `position.point3D` |
| `render/GeoAdapter.ts` | WGS84 椭球常数、ENU ↔ LngLat 换算 | 本仓 `packages/core/src/math/` 对齐其椭球常数并补齐 ENU ↔ ECEF 4×4 |

> **工程复用策略**：在 `packages/core/src/s3m/` 通过轻量适配层按需引入 `s3m-three` 纯解析模块（避免任何 `three` 渲染器强绑定），后续同步在 `s3m-three` 补齐 `./parser` 轻量子出口，确保零代码分叉。

---

## 6. 双端极薄适配接口

### 6.1 `TileFS`（文件系统抽象）

```ts
export interface TileFS {
  /** 读取相对路径字节；文件不存在时返回 null（便于区分上游 404 缺块与真实错误） */
  readBytes(relPath: string, signal?: AbortSignal): Promise<Uint8Array | null>;
  /** 读取文本文件（自动处理 UTF-8 BOM 与可选 GBK/GB18030 解码） */
  readText(relPath: string, signal?: AbortSignal): Promise<string | null>;
  /** 原子写入二进制文件（自动创建父目录） */
  writeBytes(relPath: string, data: Uint8Array): Promise<void>;
  /** 原子写入文本文件（JSON / SCP / HTML 报告） */
  writeText(relPath: string, text: string): Promise<void>;
  /** 可选：检查是否存在（用于断点续传） */
  exists?(relPath: string): Promise<boolean>;
}
```

### 6.2 `ImageCodec`（图像裁切与编解码抽象）

```ts
export interface RawImage {
  width: number;
  height: number;
  rgba: Uint8Array; // width * height * 4，顶行优先（glTF UV 左上角原点约定）
  hasAlpha: boolean;
}

export type TargetTextureFormat = 'webp' | 'png' | 'jpeg' | 'ktx2-uastc' | 'ktx2-etc1s';

export interface ImageCodec {
  decodeEncoded(bytes: Uint8Array, mime?: string): Promise<RawImage>;
  crop(src: RawImage, x: number, y: number, w: number, h: number): RawImage;
  encode(img: RawImage, format: TargetTextureFormat, quality?: number): Promise<{ bytes: Uint8Array; mimeType: string }>;
}
```

---

## 7. 五大核心无损转换算法

### 算法 ①：`TextureCoordMatrix` 与 `.s3mblock` 子图集无损拆解
1. 按三角形所属 `(xTran, yTran, scale)` 分桶：
   - **白色哨兵桶（`z < -99900`）**：拆为无 `baseColorTexture` 的纯色材质 Primitive；
   - **整图平铺桶（`-99900 <= z < -9000` 或 `z == 0`）**：保持整图与原始 `uv`，`wrapS = REPEAT`, `wrapT = REPEAT`；
   - **图集子区域桶（`z > 0`）**：调用 `decodeTexMatrix(z)` 裁切独立子图（按 `hash(texId, xTran, yTran, scale)` 跨图元去重），标准 `REPEAT` 采样并保留原始米制 `uv`。
2. **`.s3mblock` 图集**：先用钉住缓存引用的 `BlockAtlas` 完整拼装外部 `.texblock`，再按 `aAtlasRect` 去右侧 1/3 内联 mip 列并保留 `alphaMode = MASK`（`alphaCutoff = max(m.alphaCutoff, 0.01)`）。
3. **纹理 Y 轴翻转铁律**：统一在单测锁定 `flipY` 或 `v' = 1 - v` 口径，绝不双翻。

### 算法 ②：双纹理烘焙阴影（`unit[1]` + `uv2`）无损迁移
- 提供 `--bake-mode auto | occlusion | bake-diffuse`：
  - 先按算法 ① 解码 `aSecTexCoordZ` 并重映射到标准 `TEXCOORD_1`；
  - 灰度阴影图默认输出标准 glTF 2.0 `material.occlusionTexture`（`texCoord = 1, strength = 1.0`），兼顾标准兼容性与主纹理高密平铺清晰度；
  - 彩色光照烘焙或追求与 S3M 像素级一致深阴影时，支持 `--bake-mode bake-diffuse` 离屏预合成。

### 算法 ③：WGS84 坐标系、Z-up → Y-up 旋转与 RTC 防浮点抖动
- **WGS84 椭球常数**（与 `s3m-three/GeoAdapter.ts` 及 Cesium 完全一致）：`a = 6378137.0`, `f = 1 / 298.257223563`, `e² = 2f - f²`。
- **ENU → ECEF 4×4 列主序矩阵**（用于 3D Tiles `root.transform`，与 Cesium `Transforms.eastNorthUpToFixedFrame` 精度误差 `< 1e-9`）：
  - 列 0（East）：`[-sin(lon), cos(lon), 0, 0]`
  - 列 1（North）：`[-sin(lat)cos(lon), -sin(lat)sin(lon), cos(lat), 0]`
  - 列 2（Up）：`[cos(lat)cos(lon), cos(lat)sin(lon), sin(lat), 0]`
  - 列 3（ECEF 原点）：`[(N + h)cos(lat)cos(lon), (N + h)cos(lat)sin(lon), (N(1 - e²) + h)sin(lat), 1]`
- **Z-up ↔ Y-up 互逆变换**：
  - S3M（Z-up ENU）→ glTF（Y-up）：`(x, y, z) ↦ (x, z, -y)`（绕 X 轴 `-90°`），法线、切线、节点矩阵同步共轭变换 $M_{\text{gltf}} = R_{-90} M_{\text{enu}} R_{+90}$；
  - glTF（Y-up）→ S3M（Z-up ENU）：`(x, y, z) ↦ (x, -z, y)`（绕 X 轴 `+90°`）。
- **RTC 局部去中心化**：当单瓦片顶点偏离原点较远（如 `> 1 km`），自动将瓦片中心提取到 glTF 根 `Node.translation`（float64 序列化），顶点归零后再写 float32/量化缓冲，消除大场景浮点抖动。

### 算法 ④：LOD 树、OBB（`boundingVolume.box`）与 `geometricError` 换算
- **有界并发树展开**：边解析 `.s3mb` 边递归收集 `pageLods[].childTile`，剪枝上游 404 死链；大场景（`> 5000` 瓦片）自动切分外部子 `tileset.json` 或 3D Tiles 1.1 Implicit Tiling。
- **OBB 1:1 映射与父包子不变量**：`[cx, cy, cz, xx, xy, xz, yx, yy, yz, zx, zy, zz]`，自底向上合并确保父包围体严格包裹全部子包围体 8 个角点。
- **`geometricError` 精确双向换算**（以标准 `SSE = 16` 对齐）：
  - `rangeMode = 1`（`PixelSizeOnScreen`，像素直径阈值 $R_{\text{px}}$）：
    $$\text{geometricError} = \frac{16 \times 2 \times \text{radius}}{R_{\text{px}}}$$
  - `rangeMode = 0`（`DistanceFromEyePoint`，距离阈值 $D_m$，参考视口高 $H = 1080$、$\text{fov} = 60^\circ$）：
    $$\text{geometricError} = \frac{16 \times D_m \times 2 \tan(\text{fov}/2)}{H}$$
  - 叶子节点强制 `geometricError = 0`；自底向上强制单调约束 `parent.geometricError >= max(child.geometricError)`。

### 算法 ⑤：单体化 `SmID`、属性表、特殊数据类型与空间 ROI
- **单体与属性**：`aBatchId` → `EXT_mesh_features`（`_FEATURE_ID_0`）+ `.s3md`/REST → `EXT_structural_metadata`；
- **管线实例化**：`instanceMode = 17/29` → `EXT_mesh_gpu_instancing`；
- **点云与 3DGS**：glTF `POINTS`（ASPRS 分类色兜底）与 `KHR_gaussian_splatting`；
- **空间工程扩展**：支持 `--height-offset` 高程基准偏移、`--anchor` 局部工程坐标落位（如 `epsg:0`）、`--roi <geojson>` 多边形/BBOX 空间裁切、以及 `--to glb [--smid <id>]` 单模型精准提取。

---

## 8. 脏数据容错与结构化错误码体系

面对生产环境中的残缺数据，提供 `--on-error fail | skip | repair` 三级策略（默认 `repair` 并记录 Warning），所有错误与告警统一编目：

| 码段 | 类别 | 示例 |
|---|---|---|
| `E1001–E1999` | IO / 网络 / 鉴权 | `E1001` 源文件不存在、`E1004` 上游子瓦片 404（可安全剪枝）、`E1010` iServer 鉴权失败 |
| `E2001–E2999` | 格式解析与脏数据 | `E2001` `.scp`/XML 编码异常（已自动 GBK 回退）、`E2005` 截断的 `.s3mb` 字节流、`E2012` 退化/NaN 顶点已修复 |
| `E3001–E3999` | 空间参考与坐标 | `E3001` 局部平面坐标 `epsg:0` 缺少地理锚点、`E3004` `position` 与 `geoBounds` 偏差超过 0.5° |
| `E4001–E4999` | 纹理与几何编解码 | `E4002` `toktx` 未安装回退至 WebP、`E4008` CRN/DXT 纹理块损坏 |
| `E5001–E5999` | 质检门禁失败 | `E5001` 包围盒偏差超阈值（`> 1cm`）、`E5003` `SmID` 集合不一致、`E5005` `gltf-validator` 报错 |

每条错误对象包含 `{ code, severity, tilePath?, params, message, hint }`，CLI 支持 `--format json` 输出 NDJSON 事件流供上游平台实时消费。

---

## 9. 反向管线：3D Tiles 1.0 / 1.1 → S3M v3.01

通过对称 `TileIR` 实现双向闭环：
- 解析 `tileset.json` / `.3tz` 与 `.glb`/`.b3dm`/`.i3dm`/`.pnts`，反向还原 ENU、`Y-up → Z-up`、`SmID` 与 `rangeValue`；
- `S3MBWriter` 写出标准 **S3M v3.01**（`.s3mb` + `.scp` + `.s3md`，支持 MeshOpt 与 OBB）；
- 往返回归闭环测试直接喂给 `s3m-three` 解析并实机浏览器渲染验收。

---

## 10. 审计级 `--verify` 验收门禁

1. **数学不变量**：源有效瓦片数 vs 输出瓦片数（单列上游 404）、三角面数守恒、OBB 8 角点最大偏差 `< 1 cm`、`SmID` 集合 100% 一致、UV 越界检查；
2. **国际规范合规**：集成 **Khronos `gltf-validator`**（0 Error）与 **OGC 3D Tiles 1.1 JSON Schema** 校验；
3. **可交付双语报告**：同步生成 `verify-report.json` 与独立单页 `verify-report.html`（内置中英切换、打印友好 PDF 样式、体积压缩比、瓦片明细与风险告警汇总）。
