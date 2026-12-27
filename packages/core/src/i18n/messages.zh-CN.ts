import type { MessageCatalog } from './messages.en-US.ts';

export const MESSAGES_ZH_CN: MessageCatalog = {
  // CLI 与应用信息
  'cli.app.name': 's3m-transform',
  'cli.app.tagline': '工业级 SuperMap S3M ↔ OGC 3D Tiles 1.1 无损双向 ETL 与质检工具链',
  'cli.help.usage': '用法: s3m-transform <输入路径> <输出路径> [选项] | s3m-transform studio [--port 4310]',
  'cli.help.lang': '界面与日志语言：zh | en（默认自动探测系统区域设置）',
  'cli.help.to': '目标输出格式：3dtiles | 3tz | s3m | glb',
  'cli.help.verify': '转换完成后执行审计级 QA 验收门禁',
  'cli.help.studio': '启动内置离线双语 Web 工作台（底层直连原生多核引擎）',
  'cli.status.starting': '正在启动转换流水线（{direction}）...',
  'cli.status.completed': '转换完成：共处理 {tiles} 块瓦片，耗时 {elapsedSec}s（体积压缩比：{ratio}x）。',

  // 专业工作台界面（Web / Studio）
  'ui.nav.mode.browser': '纯浏览器离线模式（零外联）',
  'ui.nav.mode.studio': '本地原生 Studio 引擎',
  'ui.nav.langSwitch': '中文 / EN',
  'ui.nav.copyCli': '复制 CLI 命令',
  'ui.nav.presets': '工程预设配方',
  'ui.panel.inspector': '转换前数据集体检',
  'ui.panel.pipeline': '转换管线参数配置',
  'ui.panel.viewport': '双屏质检视口',
  'ui.panel.telemetry': '实时遥测与结构化日志',
  'ui.panel.report': '审计级质检报告',
  'ui.viewport.mode.split': '左右分屏',
  'ui.viewport.mode.curtain': '卷帘对比',
  'ui.viewport.mode.heatmap': '像素差异热力图',
  'ui.viewport.shader.pbr': '标准 PBR',
  'ui.viewport.shader.wireframe': '线框模式',
  'ui.viewport.shader.obb': 'OBB 包围盒',
  'ui.viewport.shader.lod': 'LOD 层级伪彩',
  'ui.viewport.shader.uv': 'UV 棋盘格',
  'ui.viewport.shader.ao': '烘焙 AO / 阴影通道',
  'ui.viewport.shader.normal': '法线视图',
  'ui.viewport.shader.smid': 'SmID 单体伪彩',

  // 结构化错误码 E1xxx（IO / 网络 / 鉴权）
  'err.E1001.message': '未找到源文件或数据集入口：{path}',
  'err.E1001.hint': '请检查输入路径（.scp / tileset.json / URL）及目录读取权限。',
  'err.E1004.message': '上游子瓦片返回 HTTP 404 或文件缺失：{path}',
  'err.E1004.hint': '已安全剪枝该死链；完整缺块清单请查阅质检报告。',
  'err.E1010.message': '访问在线 iServer 服务鉴权失败：{url}',
  'err.E1010.hint': '请通过 --token 或 --header 提供有效的授权凭据。',

  // 结构化错误码 E2xxx（格式解析与脏数据）
  'err.E2001.message': '检测到 {path} 非 UTF-8 编码，已自动回退使用 {encoding} 解码。',
  'err.E2001.hint': '早期中文 SuperMap 缓存常采用 GBK/GB18030，请在体检面板核对字段名称。',
  'err.E2005.message': '瓦片二进制流截断或损坏：{path}（期望 {expected} B，实际 {actual} B）。',
  'err.E2005.hint': '请重新导出该源瓦片，或使用 --on-error skip 跳过损坏瓦片继续批处理。',
  'err.E2012.message': '已在 {path} 中自动修复 {count} 处退化或含 NaN 的几何图元。',
  'err.E2012.hint': '若需严格拒绝脏几何数据，请指定 --on-error fail。',

  // 结构化错误码 E3xxx（空间参考与地理坐标）
  'err.E3001.message': '检测到局部平面工程坐标系（{crs}），缺少 WGS84 地理锚点。',
  'err.E3001.hint': '请通过 --anchor <经度,纬度,高程> 指定落位坐标，以正确落入 3D Tiles ECEF 空间。',
  'err.E3004.message': '数据集 position 与 geoBounds 中心偏差达 {deltaDeg}°（阈值：0.5°）。',
  'err.E3004.hint': '已自动采用 geoBounds 中心作为权威锚点；如需强制覆盖请传入 --anchor。',

  // 结构化错误码 E4xxx（纹理与几何编解码）
  'err.E4002.message': '请求的 KTX2 编码器（{tool}）不可用，已回退至 {fallback}。',
  'err.E4002.hint': '请安装 Khronos KTX-Software（toktx）并加入 PATH，或改用 WebP/PNG 纹理输出。',
  'err.E4008.message': '解码 {path} 中的压缩纹理块（{format}）失败。',
  'err.E4008.hint': '请核查源纹理是否使用了非标准压缩编码或存在截断的 Mipmap 链。',

  // 结构化错误码 E5xxx（审计级质检门禁）
  'err.E5001.message': 'OBB 包围盒最大角点偏差（{deviationCm} cm）超出允许阈值（{maxCm} cm）。',
  'err.E5001.hint': '请核查 ENU↔ECEF 坐标矩阵、RTC 局部去中心化及父包子 OBB 合并逻辑。',
  'err.E5003.message': '单体 SmID 集合校验不一致：缺失 {missing} 个，多余 {extra} 个。',
  'err.E5003.hint': '请检查 EXT_mesh_features（_FEATURE_ID_0）映射与子图集分桶拆分逻辑。',
  'err.E5005.message': '{path} 未通过 glTF 2.0 标准合规校验，共 {errors} 个错误。',
  'err.E5005.hint': '请查阅 verify-report.json 中附带的 gltf-validator 详细诊断明细。',
};
