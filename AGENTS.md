# AGENTS.md — AI 编码代理开发指南

在新会话中接手 `c:\server\s3m-transform` 开发时，先读完 [ARCHITECTURE.md](./ARCHITECTURE.md) 与 [ROADMAP.md](./ROADMAP.md)，并遵守以下约定。

---

## 1. 四条核心不变式

1. **核心包 `packages/core` 严禁耦合宿主环境**
   - 不得直接 `import 'node:fs'`、`import 'sharp'` 或访问 `window` / `document`；
   - 文件 IO 一律走 `TileFS`，图像编解码一律走 `ImageCodec`，保证同一份代码同时跑通 Bun/Node CLI、Local Studio 与纯浏览器 Web Worker。
2. **先写失败测试，再写实现（TDD）**
   - 坐标矩阵、OBB、`geometricError`、`TextureCoordMatrix` 裁切、GLB 结构、S3MB 二进制写出、错误码与双语字典，全部先补单测再写实现；
   - 任何涉及视觉输出（贴图方向、平铺接缝、烘焙阴影、坐标对齐）的改动，必须实机浏览器渲染对照原 S3M 肉眼验收，不能只看单测绿灯。
3. **复用 `../s3m-maplibre` 的 S3M 解析真相源，不盲目另造一套**
   - S3M 解析的真实踩坑记录全部沉淀在 `../s3m-maplibre/packages/s3m-three/docs/FORMAT-NOTES.md`，动手前务必查阅；
   - 本地样例路径：
     - `../s3m-maplibre/demo/data/`（CBD v3.0 7 块完整树、comModel、sculpture）
     - `../s3m-spec/S3M_SDK/S3M_JS/data/`（CBD v1.0 等官方样例）
4. **原生中英双语（`zh-CN` / `en-US`）与离线自包含铁律**
   - CLI、Web 工作台、错误诊断（`E1xxx–E5xxx`）与质检报告中**严禁散落硬编码用户可见文案**，全部统一走 `packages/core/src/i18n` 强类型 Key，且 `zh-CN` / `en-US` 键集合与插值变量必须通过单测 100% 对齐校验；
   - `packages/web` 必须保持 **100% 离线自包含（零外部 CDN 请求）**，所有字体、图标、WASM 编解码器均本地打包，以适配涉密及内网隔离环境。

---

## 2. Windows 本地环境坑

- 本机 Shell 环境注入了 `NODE_OPTIONS=--use-system-ca`，会导致 `bun` / `pnpm` / `npx` 静默退出；**所有命令前必须清空 `NODE_OPTIONS`**：
  - PowerShell：`$env:NODE_OPTIONS=''; bun test`
  - cmd.exe：`set "NODE_OPTIONS=" && bun test`
- 一次性 `bun -e` 诊断脚本若引用了 Worker 池，末尾务必加 `process.exit(0)`，避免挂起等待 Worker 事件循环。

---

## 3. 验收标准

- `bun run typecheck` 通过
- `bun test ./tests/unit` 全绿（0 fail，含 `i18n` 双语键对齐门禁）
- 真实样例端到端转换 `--verify` 全部通过（包围盒偏差 < 1cm、面数守恒、`SmID` 一致、`gltf-validator` 0 Error）
- 浏览器双屏对照（S3M vs 输出的 3D Tiles 1.1）肉眼无贴图翻转、无阴影丢失、无错位空洞，中英双语切换与离线断网加载正常
