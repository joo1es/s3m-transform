# s3m-transform

[English](./README.md) | **简体中文**

[![npm version](https://img.shields.io/npm/v/s3m-transform.svg)](https://www.npmjs.com/package/s3m-transform)
[![CI](https://github.com/joo1es/s3m-transform/actions/workflows/ci.yml/badge.svg)](https://github.com/joo1es/s3m-transform/actions/workflows/ci.yml)
[![纯浏览器离线工作台](https://github.com/joo1es/s3m-transform/actions/workflows/pages.yml/badge.svg)](https://joo1es.github.io/s3m-transform/)
[![Release](https://github.com/joo1es/s3m-transform/actions/workflows/release.yml/badge.svg)](https://github.com/joo1es/s3m-transform/releases)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](./LICENSE)

**工业级 SuperMap S3M ↔ OGC 3D Tiles 1.1 / glTF 2.0 无损双向 ETL 与质检工具链（CLI + 本地 Studio + 纯浏览器零后端工作台）**

无需 SuperMap iDesktop / FME 商业授权，面向测绘院、数字孪生生产流水线与内网涉密环境，将 SuperMap S3M（v1.x / v2 / v3.0 / v3.01 / `.s3mblock`）与标准 OGC 3D Tiles 1.0/1.1（原生 glTF 2.0 `.glb` + `tileset.json` / `.3tz`，以及 `.b3dm` / `.i3dm` / `.pnts`）进行高保真双向转换，完整保留**烘焙阴影、平铺子图集、镂空透明、GPU 实例化、`SmID` 单体化与属性、OBB 与毫米级精确地理坐标**。

> **在线纯前端零后端工作台（100% 本地计算、数据零上传、零外部 CDN）：** [https://joo1es.github.io/s3m-transform/](https://joo1es.github.io/s3m-transform/)

---

## 实机工作台与双屏质检预览

### 本地 Studio 中文工作台 — 转换前体检、左右分屏对照与审计级质检报告（`PASS`）
![s3m-transform 中文 Studio 工作台](./docs/assets/workbench-zh.png)

### 原生中英双语无刷新切换（`zh-CN` / `en-US`）
![s3m-transform 英文 Studio 工作台](./docs/assets/workbench-en.png)

### 双向往返无损验证（`S3M → 3D Tiles 1.1 → S3M v3.01`，`ΔBox: 0.00 mm`）
![双向往返 S3M v3.01 双屏实机验收](./docs/assets/roundtrip-s3m-v301.png)

---

## 工业级核心特性

- **真正无损的视觉与语义还原**
  - **`TextureCoordMatrix` 子图集无损拆解**：将 S3M v3.0 的压缩顶点矩阵子区域自动裁切为标准 glTF `REPEAT` 贴图，在 Cesium / Three.js / MapLibre / Unreal 中零自定义 Shader 100% 还原平铺细节。
  - **双纹理烘焙阴影与镂空透明保留**：自动映射 `unit[1]` + `uv2` 烘焙阴影至 glTF 2.0 `occlusionTexture`（或 `bake-diffuse`），自动识别 DXT5 镂空栏杆/格栅并提升为无损 Alpha `MASK`。
  - **GPU 实例化与单体属性完整迁移**：完整保留 `instanceMode=16` ↔ `EXT_mesh_gpu_instancing`，将 `SmID` 与 `.s3md` 业务属性无损写入 `EXT_mesh_features`（`_FEATURE_ID_0`）+ `EXT_structural_metadata`，支持点云（`POINTS`）与 3DGS 高斯泼溅。
  - **完整双向链路**：正向（`S3M v1/v2/v3/v3.01/.s3mblock` → `3D Tiles 1.1` / `.3tz` / 单体 `.glb [--smid]`）与反向（`3D Tiles 1.0/1.1` `.glb`/`.b3dm`/`.i3dm`/`.pnts` → 标准 `S3M v3.01` `.s3mb` + `.scp` + `.s3md`）。
- **一套内核，三种运行形态（拒绝 Electron 臃肿外壳）**
  - **npm 全局 CLI 与纯 TS 核心包**：`npm install -g s3m-transform`（兼容 Node.js 20+ 与 Bun）或引入 `@s3m-transform/core`。
  - **单文件跨平台二进制**：在 [GitHub Releases](https://github.com/joo1es/s3m-transform/releases) 自动构建 Windows / macOS / Linux 单文件可执行程序，内置离线 Studio 前端资源，开箱即用。
  - **本地 Studio（`s3m-transform studio`）与纯浏览器离线工作台**：中性深石墨专业 DCC 工作站界面，集成转换前体检、工程预设配方、一键复制 CLI 命令、左右分屏 / 卷帘滑块 / 实时像素差异热力图（PSNR & SSIM）、8 种诊断着色器、双向 `SmID` & 毫米级坐标探针与可打印中英双语审计报告。**100% 离线零外部 CDN 请求。**

---

## 实测性能基准与审计门禁

基于真实 SuperMap 数据集实测（`bun run bench` 与 `bun test ./tests/integration`）：

| 基准 / 门禁项 | 实测结果 |
|---|---|
| **CBD v3.0 正向转换（`S3M → 3D Tiles 1.1 WebP Q85`）** | 7 块瓦片 `1.64 s`（`5.57 MB → 4.82 MB`），`ΔBox = 5.66 mm`，叶子面数 `4815 / 4815` 100% 守恒 |
| **CBD v3.0 MeshOpt + `.3tz` 单文件归档** | 7 块瓦片 `1.34 s`（`5.57 MB → 4.17 MB`，**1.34×**），通过 OGC `@3dtilesIndex1@` 索引校验 |
| **CBD v3.0 反向往返（`3D Tiles 1.1 → S3M v3.01`）** | 7 块瓦片 **`81 ms`**（`86.9 tiles/s`），`bytesRead === bytesTotal`，**`ΔBox = 0.00 mm`** |
| **`comModel` GPU 实例化双向往返** | 5 块瓦片（`137` 实例化网格 / `1,410` 实例）耗时 **`88 ms`**，`ΔBox = 0.00 mm` |
| **Khronos `gltf-validator` 与 OGC 3D Tiles 1.1 Schema** | 全量 GLB 与瓦片树 **0 Errors** |
| **峰值内存（RSS）与离线零外联审计** | `317 MB`（`< 1024 MB`），**外部 CDN 请求 = 0** |

---

## 快速上手

### 1. 通过 npm 安装（Node.js 20+ / Bun）
```bash
npm install -g s3m-transform
# 或免安装直接运行：
npx s3m-transform --help
```

### 2. 启动本地 Studio 工作台
```bash
s3m-transform studio --port 4310
```

### 3. 常用 CLI 工程配方
```bash
# 转换前数据集体检（自动诊断坐标系、编码、锚点与潜在风险）
s3m-transform inspect ./data/CBD/cbd.scp --lang zh

# S3M → 3D Tiles 1.1（MeshOpt + WebP + 审计级验收门禁 + 双语 HTML/JSON 报告）
s3m-transform ./data/CBD/cbd.scp ./out-cbd-3dtiles --to 3dtiles --texture webp --mesh meshopt --verify

# S3M → OGC .3tz 单文件归档（支持断点续传 --resume）
s3m-transform ./data/CBD/cbd.scp ./out/cbd.3tz --to 3tz --texture webp --mesh meshopt --resume --verify

# 在线 iServer 服务直抓转离线 3D Tiles 1.1（支持 --token 鉴权）
s3m-transform https://www.supermapol.com/realspace/services/3D-CBD/rest/realspace/datas/Building@CBD/config ./out-cbd \
  --to 3dtiles --texture webp --concurrency 8 --lang zh --verify

# 导出单文件 GLB（整场景合并或按 SmID 精准提取单栋建筑）
s3m-transform ./data/CBD/cbd.scp ./building_236.glb --to glb --smid 236 --bake-mode bake-diffuse

# 反向转换：3D Tiles 1.0/1.1（GLB / b3dm / i3dm / pnts）→ SuperMap S3M v3.01
s3m-transform ./out-cbd-3dtiles/tileset.json ./out-s3m/cbd.scp --to s3m
```

### 4. 本地开发与构建脚本
```bash
bun install
bun run typecheck      # 全仓库严格 TypeScript 类型检查
bun run test           # 单元测试（含中英双语键 100% 对齐门禁）
bun run test:all       # 单元 + 真实样例集成与双向往返回归测试
bun run build:web      # 构建 100% 离线零外联 Web 工作台（packages/web/dist）
bun run build:npm      # 构建可发布的 @s3m-transform/core 与 s3m-transform npm 包
bun run build:binary   # 编译内置离线 Studio 的单文件可执行程序
bun run bench          # 运行性能基准与零 CDN 门禁
```

---

## 文档导航

- [README.md](./README.md) — English Documentation
- [ARCHITECTURE.md](./ARCHITECTURE.md) — 详细技术架构、五大无损算法、专业工作台规范、错误码目录（`E1xxx–E5xxx`）与双语 `i18n` 设计
- [ROADMAP.md](./ROADMAP.md) — 分阶段 TDD 开发里程碑（M0–M6）与验收门禁
- [AGENTS.md](./AGENTS.md) — 工程不变式、Windows 环境说明与开发约定
