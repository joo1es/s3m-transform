# s3m-transform

**English** | [简体中文](./README.zh-CN.md)

[![npm version](https://img.shields.io/npm/v/s3m-transform.svg)](https://www.npmjs.com/package/s3m-transform)
[![CI](https://github.com/joo1es/s3m-transform/actions/workflows/ci.yml/badge.svg)](https://github.com/joo1es/s3m-transform/actions/workflows/ci.yml)
[![Air-Gapped Web Workbench](https://github.com/joo1es/s3m-transform/actions/workflows/pages.yml/badge.svg)](https://joo1es.github.io/s3m-transform/)
[![Release](https://github.com/joo1es/s3m-transform/actions/workflows/release.yml/badge.svg)](https://github.com/joo1es/s3m-transform/releases)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](./LICENSE)

**Industrial-Grade Bidirectional SuperMap S3M ↔ OGC 3D Tiles 1.1 / glTF 2.0 Lossless ETL & QA Toolchain (CLI + Local Studio + Zero-Backend Air-Gapped Browser Workbench)**

Transform SuperMap S3M (`v1.x` / `v2` / `v3.0` / `v3.01` / `.s3mblock`) and OGC 3D Tiles 1.0/1.1 (native glTF 2.0 `.glb` + `tileset.json` / `.3tz`, plus `.b3dm` / `.i3dm` / `.pnts`) with lossless fidelity—without commercial SuperMap iDesktop or FME licenses. Built for surveying institutes, digital twin production pipelines, and air-gapped intranets, preserving **baked shadows, tiled sub-atlases, cutout alpha transparency, GPU instancing, `SmID` feature batching & attributes, OBBs, and millimeter-grade geodetic coordinates**.

> **Online Zero-Backend Workbench (100% Local Processing, Zero Upload):** [https://joo1es.github.io/s3m-transform/](https://joo1es.github.io/s3m-transform/)

---

## Live Studio & Dual QA Viewport Previews

### Studio Workbench — Split View, Pre-flight Inspector & Audit QA Report (`PASS`)
![s3m-transform Studio Workbench (English)](./docs/assets/workbench-en.png)

### Native Bilingual UI (`zh-CN` / `en-US` Instant Zero-Reload Toggle)
![s3m-transform Studio Workbench (Simplified Chinese)](./docs/assets/workbench-zh.png)

### Bidirectional Round-Trip Verification (`S3M → 3D Tiles 1.1 → S3M v3.01`, `ΔBox: 0.00 mm`)
![Bidirectional Round-Trip S3M v3.01 QA](./docs/assets/roundtrip-s3m-v301.png)

---

## Industrial-Grade Capabilities

- **Lossless Visual & Semantic Fidelity**
  - **`TextureCoordMatrix` Sub-Atlas De-tiling**: Automatically splits S3M v3.0 packed vertex-matrix sub-regions into standard glTF `REPEAT` textures—100% accurate tiled detail in Cesium, Three.js, MapLibre, and Unreal Engine with zero custom shaders.
  - **Dual-Texture Baked Shadow & Cutout Alpha Preservation**: Maps `unit[1]` + `uv2` baked shadows to glTF 2.0 `occlusionTexture` (or `bake-diffuse`) and auto-promotes transparent DXT5 railings/grates to lossless `MASK` cutouts.
  - **GPU Instancing & Feature Metadata**: Preserves `instanceMode=16` ↔ `EXT_mesh_gpu_instancing`, maps `SmID` ↔ `EXT_mesh_features` (`_FEATURE_ID_0`) + `EXT_structural_metadata` + `.s3md`, and supports Point Clouds (`POINTS`) & 3D Gaussian Splatting.
  - **Full Bidirectional Pipeline**: Forward (`S3M v1/v2/v3/v3.01/.s3mblock` → `3D Tiles 1.1` / `.3tz` / standalone `.glb [--smid]`) AND Reverse (`3D Tiles 1.0/1.1` `.glb`/`.b3dm`/`.i3dm`/`.pnts` → standard `S3M v3.01` `.s3mb` + `.scp` + `.s3md`).
- **One Core, Three Deployment Modes (Zero Electron Bloat)**
  - **npm CLI & Core SDK**: `npm install -g s3m-transform` (Node.js 20+ & Bun) or `npm install @s3m-transform/core`.
  - **Single-File Standalone Binary**: Compiled via `bun build --compile` for Windows / macOS / Linux on [GitHub Releases](https://github.com/joo1es/s3m-transform/releases) with the offline Studio frontend embedded inside.
  - **Local Studio (`s3m-transform studio`) & Zero-Backend Browser Workbench**: Neutral-graphite pro-DCC workstation with Pre-flight Inspector, Engineering Profiles, Copy CLI Command, Split / Swipe Curtain / Pixel-Diff Heatmap (live PSNR & SSIM), 8 Diagnostic Shaders, Bidirectional `SmID` & ENU/WGS84 Coordinate Probe, and printable bilingual HTML/JSON Audit QA Reports. **100% air-gapped with zero external CDN requests.**

---

## Verified Benchmarks & Audit Metrics

Measured on real SuperMap datasets (`bun run bench` & `bun test ./tests/integration`):

| Benchmark / Verification Gate | Result |
|---|---|
| **CBD v3.0 Forward (`S3M → 3D Tiles 1.1 WebP Q85`)** | 7 tiles in `1.64 s` (`5.57 MB → 4.82 MB`), `ΔBox = 5.66 mm`, `4815 / 4815` leaf tris |
| **CBD v3.0 MeshOpt + `.3tz` Archive** | 7 tiles in `1.34 s` (`5.57 MB → 4.17 MB`, **1.34×**), OGC `@3dtilesIndex1@` verified |
| **CBD v3.0 Reverse (`3D Tiles 1.1 → S3M v3.01`)** | 7 tiles in **`81 ms`** (`86.9 tiles/s`), `bytesRead === bytesTotal`, **`ΔBox = 0.00 mm`** |
| **`comModel` GPU Instancing Round-Trip** | 5 tiles (`137` instanced meshes / `1,410` instances) in **`88 ms`**, `ΔBox = 0.00 mm` |
| **Khronos `gltf-validator` & OGC 3D Tiles 1.1 Schema** | **0 Errors** across all GLBs & tilesets |
| **Peak Memory (RSS) & Air-Gapped Bundle Audit** | `317 MB` (`< 1024 MB`), **0 external CDN requests** |

---

## Quick Start

### 1. Install via npm (Node.js 20+ / Bun)
```bash
npm install -g s3m-transform
# or run directly without global install:
npx s3m-transform --help
```

### 2. Launch Local Studio Workbench
```bash
s3m-transform studio --port 4310
```

### 3. CLI Recipes
```bash
# Pre-flight inspect before conversion (auto-detects CRS, encoding, anchor & anomalies)
s3m-transform inspect ./data/CBD/cbd.scp --lang en

# S3M → 3D Tiles 1.1 (MeshOpt + WebP + Audit QA Gate + HTML/JSON report)
s3m-transform ./data/CBD/cbd.scp ./out-cbd-3dtiles --to 3dtiles --texture webp --mesh meshopt --verify

# S3M → OGC Single-File .3tz Archive (with checkpoint resume)
s3m-transform ./data/CBD/cbd.scp ./out/cbd.3tz --to 3tz --texture webp --mesh meshopt --resume --verify

# Online iServer S3M → Offline 3D Tiles 1.1 (with optional token)
s3m-transform https://www.supermapol.com/realspace/services/3D-CBD/rest/realspace/datas/Building@CBD/config ./out-cbd \
  --to 3dtiles --texture webp --concurrency 8 --lang en --verify

# Export standalone GLB (whole scene or surgical single-building SmID extraction)
s3m-transform ./data/CBD/cbd.scp ./building_236.glb --to glb --smid 236 --bake-mode bake-diffuse

# Reverse: 3D Tiles 1.0/1.1 (GLB / b3dm / i3dm / pnts) → SuperMap S3M v3.01
s3m-transform ./out-cbd-3dtiles/tileset.json ./out-s3m/cbd.scp --to s3m
```

### 4. Development & Build Scripts
```bash
bun install
bun run typecheck      # Strict TypeScript across core, cli, web, tests
bun run test           # Unit tests (including 100% zh-CN / en-US i18n parity gate)
bun run test:all       # Unit + Real-Dataset Integration & Round-Trip E2E tests
bun run build:web      # Build 100% offline air-gapped Web Workbench (packages/web/dist)
bun run build:npm      # Build publishable @s3m-transform/core & s3m-transform packages
bun run build:binary   # Compile single-file standalone executable with embedded Studio
bun run bench          # Run performance & zero-CDN air-gapped benchmark gate
```

---

## Documentation

- [README.zh-CN.md](./README.zh-CN.md) — 中文完整说明
- [ARCHITECTURE.md](./ARCHITECTURE.md) — Technical architecture, lossless algorithms, workbench spec, error codes (`E1xxx–E5xxx`), and bilingual i18n design
- [ROADMAP.md](./ROADMAP.md) — Phased TDD milestones (M0–M6) & acceptance gates
- [AGENTS.md](./AGENTS.md) — Core engineering invariants and coding agent conventions
