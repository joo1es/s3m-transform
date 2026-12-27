# s3m-transform

[English](./README.md) | **简体中文**

**工业级 SuperMap S3M ↔ OGC 3D Tiles 1.1 / glTF 2.0 无损双向 ETL 与质检工具链（CLI + 本地 Studio + 纯浏览器零后端工作台）**

无需 SuperMap iDesktop / FME 商业授权，面向测绘院、数字孪生生产流水线与内网涉密环境，将 SuperMap S3M（v1.x / v2 / v3.0 / v3.01 / `.s3mblock`）与标准 OGC 3D Tiles 1.0/1.1（原生 glTF 2.0 `.glb` + `tileset.json` / `.3tz`）进行高保真双向转换，完整保留**烘焙阴影、平铺图集、`SmID` 单体化与属性、OBB 与毫米级精确地理坐标**。

---

## 工业级核心特性

- **真正无损的视觉与语义还原**
  - **`TextureCoordMatrix` 子图集无损拆解**：将 S3M v3.0 的压缩顶点矩阵子区域自动裁切为标准 glTF `REPEAT` 贴图，在 Cesium / Three.js / MapLibre / Unreal 中零自定义 Shader 100% 还原平铺细节。
  - **双纹理烘焙阴影保留**：自动识别 `unit[1]` + `uv2`（含 2 分量 `TextureCoordMatrix` 烘焙图集），映射到 glTF 2.0 `occlusionTexture` 或预合成 `bake-diffuse`，彻底告别转换后阴影消失、模型平白。
  - **单体与属性完整迁移**：S3M `batchId`（`SmID`）直写 `EXT_mesh_features`（`_FEATURE_ID_0`），配套 `.s3md` / iServer REST 属性写入 `EXT_structural_metadata`。
  - **多源全分支支持**：倾斜摄影、城市精模、BIM、白模、点云（glTF `POINTS`）、管线实例化（`EXT_mesh_gpu_instancing`）、3D 高斯泼溅（`KHR_gaussian_splatting`）。
- **一套内核，三种运行形态（拒绝臃肿桌面壳）**
  - **原生 CLI（Bun / 单文件二进制）**：多核 Worker 池有界并发流水线，恒定内存处理百 GB 级城市场景；支持 `bun build --compile` 打包成 Win/Mac/Linux 单文件可执行程序（~50 MB）。
  - **本地 Studio 模式（`s3m-transform studio`）**：单文件二进制内置本地服务，自动拉起系统浏览器打开离线专业工作台，底层直调原生多核 `sharp` / `toktx` / 本地文件系统——获得桌面软件级性能，同时彻底省去 200 MB+ 的 Electron/Chromium 冗余外壳。
  - **纯浏览器离线工作台（零后端）**：基于 File System Access API（`showDirectoryPicker`）+ Web Worker + `OffscreenCanvas` / 本地打包 WASM，**零外部 CDN 请求、100% 断网可用、数据不出本机**，天然满足涉密与内网隔离验收。
- **专业 GIS/DCC 质检工作台 & 审计级 `--verify` 门禁**
  - **转换前深度体检（Pre-flight Inspector）**：自动诊断坐标系（EPSG/WKT）、锚点经纬度、编码（UTF-8/GBK）、纹理/几何压缩方式、图集/烘焙阴影结构、LOD 深度与 404 风险。
  - **专业双屏质检视口**：支持左右分屏、卷帘对比、像素差异热力图（实时 SSIM/PSNR）、诊断着色器（线框 / OBB / LOD 伪彩 / UV 棋盘格 / AO 阴影 / 法线 / `SmID` 伪彩）、双向 `SmID` 单体拾取属性 Diff 与毫米级坐标探针。
  - **国际标准合规校验**：内置数学不变量（OBB 偏差 < 1 cm、面数守恒、`SmID` 100% 一致）+ Khronos `gltf-validator` + OGC 3D Tiles 1.1 Schema 校验，输出可交付的独立双语 HTML / JSON 审计报告。
- **全链路原生中英双语（`zh-CN` / `en-US`）**
  - Web 工作台顶栏无刷新一键切换中/英、CLI `--lang zh|en` 自动适配系统语言、结构化双语错误码诊断（`E1xxx`–`E5xxx`）、双语质检报告与统一 GIS/3D 专业术语词表。

---

## 整体架构

```mermaid
flowchart LR
  subgraph Input["输入源 (TileFS)"]
    FS1["本地目录 (node:fs / FileSystemDirectoryHandle)"]
    HTTP1["在线 iServer / HTTP(S) 鉴权"]
    ZIP1["ZIP / .3tz 归档"]
  end

  subgraph Core["共享纯 TS 内核 (零 DOM/Node 耦合)"]
    I18N["强类型双语 i18n (zh-CN / en-US)\n与错误码目录 (E1xxx-E5xxx)"]
    S3M["S3M 解析层\n(复用 s3m-three 纯解析器)"]
    IR["统一中间表示 (TileIR)\n几何 / 材质 / 烘焙图 / OBB / SmID / LOD树"]
    T3D["3D Tiles 1.1 读写层\n(@gltf-transform + EXT_mesh_features)"]
    S3MW["S3M v3.01 写出层\n(反向转换)"]
    S3M <--> IR <--> T3D
    IR --> S3MW
  end

  subgraph Codec["可插拔编解码适配器 (ImageCodec / MeshCodec)"]
    BCodec["浏览器: OffscreenCanvas + 本地 WASM (MeshOpt/Draco/BasisU)"]
    NCodec["原生 CLI/Studio: sharp(libvips) + toktx + meshoptimizer"]
  end

  subgraph Verify["审计级质检门禁 (--verify)"]
    V1["数学不变量: OBB / 面数 / SmID / UV"]
    V2["规范合规: gltf-validator + 3D Tiles 1.1 Schema"]
    V3["双屏质检视口: 分屏 / 卷帘 / 热力图 / 双向拾取"]
  end

  Input --> Core
  Codec <--> Core
  Core --> Verify
```

---

## 预期用法

### CLI 与本地 Studio
```bash
# S3M → 3D Tiles 1.1（本地目录 + 审计级验收）
s3m-transform ./data/CBD/cbd.scp ./out-cbd-3dtiles --to 3dtiles --texture webp --mesh meshopt --verify

# S3M → 3D Tiles 1.1（在线服务直抓转离线 KTX2，英文日志输出）
s3m-transform https://www.supermapol.com/realspace/services/3D-CBD/rest/realspace/datas/Building@CBD/config ./out-cbd \
  --to 3dtiles --texture ktx2 --concurrency 8 --lang en --verify

# 启动本地 Studio（单文件二进制内置本地服务 + 原生多核加速 + 离线双语工作台）
s3m-transform studio --port 4310

# 3D Tiles 1.0/1.1 → S3M v3.01（反向转换）
s3m-transform ./tileset.json ./out-s3m --to s3m --version 3.01 --mesh meshopt --verify

# 导出单文件 GLB（整场景合并 / 按 SmID 精准拆单体）
s3m-transform ./data/CBD/cbd.scp ./cctv.glb --to glb --smid 236
```

### 纯浏览器离线工作台
```bash
bun run dev:web
```

---

## 文档导航

- [README.md](./README.md) — English Documentation
- [ARCHITECTURE.md](./ARCHITECTURE.md) — 详细技术架构、五大无损算法、专业工作台规范、错误码目录、双语 `i18n` 与离线架构
- [ROADMAP.md](./ROADMAP.md) — 分阶段 TDD 开发里程碑（M0–M6）、真实测试样例清单与验收门禁
- [AGENTS.md](./AGENTS.md) — 工程不变式、Windows 环境说明与 AI 编码代理开发约定
