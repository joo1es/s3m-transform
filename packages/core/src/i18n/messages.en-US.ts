export const MESSAGES_EN_US = {
  // CLI & Application
  'cli.app.name': 's3m-transform',
  'cli.app.tagline': 'Industrial-Grade Bidirectional SuperMap S3M <-> OGC 3D Tiles 1.1 Lossless ETL & QA Toolchain',
  'cli.help.usage': 'Usage: s3m-transform <input> <output> [options] | s3m-transform studio [--port 4310]',
  'cli.help.lang': 'Output language: zh | en (auto-detected from system locale by default)',
  'cli.help.to': 'Target format: 3dtiles | 3tz | s3m | glb',
  'cli.help.verify': 'Run audit-grade QA verification gate after conversion',
  'cli.help.studio': 'Launch embedded offline bilingual Web Workbench backed by native multi-core engine',
  'cli.status.starting': 'Starting pipeline ({direction})...',
  'cli.status.completed': 'Completed {tiles} tiles in {elapsedSec}s (compression: {ratio}x).',

  // Workbench UI (Web / Studio)
  'ui.nav.mode.browser': 'Browser Local (Air-Gapped)',
  'ui.nav.mode.studio': 'Native Studio Engine',
  'ui.nav.langSwitch': '中文 / EN',
  'ui.nav.copyCli': 'Copy CLI Command',
  'ui.nav.presets': 'Engineering Profiles',
  'ui.panel.inspector': 'Pre-flight Dataset Inspector',
  'ui.panel.pipeline': 'Pipeline Configuration',
  'ui.panel.viewport': 'Dual QA Viewport',
  'ui.panel.telemetry': 'Live Telemetry & Logs',
  'ui.panel.report': 'Audit QA Report',
  'ui.viewport.mode.split': 'Split View',
  'ui.viewport.mode.curtain': 'Swipe Curtain',
  'ui.viewport.mode.heatmap': 'Pixel Diff Heatmap',
  'ui.viewport.shader.pbr': 'Standard PBR',
  'ui.viewport.shader.wireframe': 'Wireframe',
  'ui.viewport.shader.obb': 'OBB Bounds',
  'ui.viewport.shader.lod': 'LOD Levels',
  'ui.viewport.shader.uv': 'UV Checker',
  'ui.viewport.shader.ao': 'Baked AO / Shadow',
  'ui.viewport.shader.normal': 'Normals',
  'ui.viewport.shader.smid': 'SmID False Color',

  // Structured Errors E1xxx (I/O, Network & Auth)
  'err.E1001.message': 'Source file or dataset entry not found: {path}',
  'err.E1001.hint': 'Verify the input path (.scp / tileset.json / URL) and directory read permissions.',
  'err.E1004.message': 'Upstream child tile returned HTTP 404 or is missing: {path}',
  'err.E1004.hint': 'Dead link pruned safely; review the missing tile manifest in the QA report.',
  'err.E1010.message': 'Authentication failed when accessing remote iServer endpoint: {url}',
  'err.E1010.hint': 'Provide a valid --token or --header credential with authorized access.',

  // Structured Errors E2xxx (Format Parsing & Dirty Data)
  'err.E2001.message': 'Non-UTF-8 text encoding detected in {path}; fell back to {encoding}.',
  'err.E2001.hint': 'Legacy Chinese SuperMap caches often use GBK/GB18030; verify field names in the inspector.',
  'err.E2005.message': 'Truncated or corrupt binary tile stream in {path} (expected {expected} B, got {actual} B).',
  'err.E2005.hint': 'Re-export the source tile or run with --on-error skip to continue batch processing.',
  'err.E2012.message': 'Repaired {count} degenerate or NaN geometry primitives in {path}.',
  'err.E2012.hint': 'Run with --on-error fail if strict rejection of dirty source geometry is required.',

  // Structured Errors E3xxx (CRS & Geodetic)
  'err.E3001.message': 'Local planar coordinate system ({crs}) has no geographic WGS84 anchor.',
  'err.E3001.hint': 'Pass --anchor <lon,lat,height> to place the model accurately in 3D Tiles ECEF space.',
  'err.E3004.message': 'Dataset position deviates from geoBounds center by {deltaDeg}° (threshold: 0.5°).',
  'err.E3004.hint': 'Used geoBounds center as authoritative anchor; pass --anchor to override explicitly.',

  // Structured Errors E4xxx (Texture & Mesh Codecs)
  'err.E4002.message': 'Requested KTX2 encoder ({tool}) is unavailable; fell back to {fallback}.',
  'err.E4002.hint': 'Install Khronos KTX-Software (toktx) on PATH or select WebP/PNG texture output.',
  'err.E4008.message': 'Failed to decode compressed texture block ({format}) in {path}.',
  'err.E4008.hint': 'Check whether the source texture uses an unsupported custom codec or truncated mip chain.',

  // Structured Errors E5xxx (Audit QA Verification)
  'err.E5001.message': 'OBB bounding volume deviation ({deviationCm} cm) exceeded tolerance ({maxCm} cm).',
  'err.E5001.hint': 'Inspect coordinate transform, RTC centering, and parent-encloses-child OBB merge.',
  'err.E5003.message': 'Feature SmID set mismatch: {missing} missing, {extra} unexpected.',
  'err.E5003.hint': 'Verify EXT_mesh_features (_FEATURE_ID_0) mapping and primitive bucket splitting.',
  'err.E5005.message': 'glTF 2.0 specification validation failed with {errors} error(s) in {path}.',
  'err.E5005.hint': 'Inspect the detailed gltf-validator diagnostics attached to verify-report.json.',
} as const;

export type MessageKey = keyof typeof MESSAGES_EN_US;
export type MessageCatalog = Record<MessageKey, string>;
