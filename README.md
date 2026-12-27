# s3m-transform

**English** | [简体中文](./README.zh-CN.md)

**Industrial-Grade Bidirectional SuperMap S3M ↔ OGC 3D Tiles 1.1 / glTF 2.0 Lossless ETL & QA Toolchain (CLI + Studio + Zero-Backend Browser Workbench)**

Transform SuperMap S3M (`v1.x` / `v2` / `v3.0` / `v3.01` / `.s3mblock`) and OGC 3D Tiles 1.0/1.1 (native glTF 2.0 `.glb` + `tileset.json` / `.3tz`) with high fidelity—without commercial SuperMap iDesktop or FME licenses. Built for surveying institutes, digital twin factories, and air-gapped intranet pipelines, preserving **baked shadows, tiled sub-atlases, `SmID` feature batching & attributes, OBBs, and millimeter-grade geodetic coordinates**.

---

## Industrial-Grade Capabilities

- **Lossless Visual & Semantic Fidelity**
  - **`TextureCoordMatrix` Sub-Atlas De-tiling**: Automatically splits S3M v3.0 packed vertex-matrix sub-regions into standard glTF `REPEAT` textures—100% accurate tiled detail in Cesium, Three.js, MapLibre, and Unreal Engine with zero custom shaders.
  - **Dual-Texture Baked Shadow Preservation**: Detects `unit[1]` + `uv2` (including 2-component `TextureCoordMatrix` baked atlases) and maps to standard glTF 2.0 `occlusionTexture` or pre-multiplied `bake-diffuse`, eliminating washed-out models.
  - **Feature Batching & Structural Metadata**: Maps S3M `batchId` (`SmID`) directly to `EXT_mesh_features` (`_FEATURE_ID_0`) and migrates `.s3md` / iServer REST attributes into `EXT_structural_metadata`.
  - **Full Format Matrix**: Oblique photogrammetry, urban refined models, BIM, white-box buildings, point clouds (`POINTS`), GPU-instanced pipelines (`EXT_mesh_gpu_instancing`), and 3D Gaussian Splatting (`KHR_gaussian_splatting`).
- **One Core, Three Deployment Modes (Zero Electron Bloat)**
  - **Native CLI (`bun` / Single Binary)**: Multi-worker streaming pipeline with bounded memory for 100 GB+ city scenes; compiles via `bun build --compile` into a single ~50 MB Win/Mac/Linux executable.
  - **Local Studio Mode (`s3m-transform studio`)**: Embedded zero-install local server bundled inside the same binary—launches the offline Web Workbench in your browser backed by native `sharp` / `toktx` / multi-core OS threads (desktop-class performance without a 200 MB Chromium shell).
  - **Zero-Backend Air-Gapped Browser Workbench**: Pure static web app using File System Access API (`showDirectoryPicker`) + Web Workers + `OffscreenCanvas` / WASM. **100% offline, zero external CDN requests, data never leaves the local machine**—natively compliant with classified and intranet environments.
- **Professional GIS/DCC Workbench & Audit-Grade QA (`--verify`)**
  - **Pre-Flight Dataset Inspector**: Diagnoses CRS/EPSG, anchor coordinates, compression codecs, atlas layout, LOD depth, encoding (UTF-8/GBK), and 404 risks before conversion.
  - **Dual QA Viewport**: Synchronized Split View, Swipe Curtain, and Pixel-Diff Heatmap (live SSIM/PSNR), diagnostic shaders (Wireframe, OBB, LOD level, UV Checker, AO/Shadow, Normal, `SmID` False Color), bidirectional `SmID` attribute diff picking, and millimeter coordinate probing.
  - **Standards Compliance Gate**: Built-in mathematical invariants (OBB deviation < 1 cm, triangle conservation, `SmID` parity) + Khronos `gltf-validator` + OGC 3D Tiles 1.1 schema validation + exportable bilingual HTML/JSON audit reports.
- **First-Class Chinese / English Bilingual Support (`zh-CN` / `en-US`)**
  - Instant UI language toggle, `--lang zh|en` CLI localization, bilingual error code diagnostics (`E1xxx`–`E5xxx`), bilingual audit reports, and standardized GIS/3D terminology glossary.

---

## System Architecture

```mermaid
flowchart LR
  subgraph Input["Input Sources (TileFS)"]
    FS1["Local Directory (node:fs / FileSystemDirectoryHandle)"]
    HTTP1["iServer / HTTP(S) with Auth"]
    ZIP1["ZIP / .3tz Archive"]
  end

  subgraph Core["Shared Pure-TS Core (Zero DOM/Node Coupling)"]
    I18N["Typed i18n (zh-CN / en-US)\n& Error Code Catalog (E1xxx-E5xxx)"]
    S3M["S3M Reader\n(s3m-three pure parser)"]
    IR["Unified TileIR\nGeometry / Material / Bake / OBB / SmID / LOD"]
    T3D["3D Tiles 1.1 I/O\n(@gltf-transform + EXT_mesh_features)"]
    S3MW["S3M v3.01 Writer\n(Reverse Pipeline)"]
    S3M <--> IR <--> T3D
    IR --> S3MW
  end

  subgraph Codec["Pluggable Codecs (ImageCodec / MeshCodec)"]
    BCodec["Browser: OffscreenCanvas + Local WASM (MeshOpt/Draco/BasisU)"]
    NCodec["Native CLI/Studio: sharp(libvips) + toktx + meshoptimizer"]
  end

  subgraph Verify["Audit-Grade QA (--verify)"]
    V1["Math Invariants: OBB / Triangles / SmID / UV"]
    V2["Standards Gate: gltf-validator + 3D Tiles 1.1 Schema"]
    V3["Dual QA Viewport: Split / Curtain / Heatmap / SmID Diff"]
  end

  Input --> Core
  Codec <--> Core
  Core --> Verify
```

---

## Planned Usage

### CLI & Local Studio
```bash
# S3M → 3D Tiles 1.1 (local directory with audit verification)
s3m-transform ./data/CBD/cbd.scp ./out-cbd-3dtiles --to 3dtiles --texture webp --mesh meshopt --verify

# S3M → 3D Tiles 1.1 (iServer online archive to offline KTX2 3D Tiles, English output)
s3m-transform https://www.supermapol.com/realspace/services/3D-CBD/rest/realspace/datas/Building@CBD/config ./out-cbd \
  --to 3dtiles --texture ktx2 --concurrency 8 --lang en --verify

# Launch Local Studio (Native multi-core backend + offline bilingual Web Workbench)
s3m-transform studio --port 4310

# 3D Tiles 1.0/1.1 → S3M v3.01 (reverse conversion)
s3m-transform ./tileset.json ./out-s3m --to s3m --version 3.01 --mesh meshopt --verify

# Export standalone GLB (whole scene or surgical SmID extraction)
s3m-transform ./data/CBD/cbd.scp ./cctv.glb --to glb --smid 236
```

### Zero-Backend Browser Workbench
```bash
bun run dev:web
```

---

## Documentation

- [README.zh-CN.md](./README.zh-CN.md) — 中文完整说明
- [ARCHITECTURE.md](./ARCHITECTURE.md) — Detailed technical design, lossless algorithms, industrial workbench spec, error codes, and bilingual i18n architecture
- [ROADMAP.md](./ROADMAP.md) — Phased TDD milestones (M0–M6), real-world verification datasets, and acceptance gates
- [AGENTS.md](./AGENTS.md) — Engineering invariants, Windows environment notes, and coding agent guidelines
