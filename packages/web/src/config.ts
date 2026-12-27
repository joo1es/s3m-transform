import type {
  BakeMode,
  ErrorPolicy,
  Locale,
  MeshCompressionMode,
  MessageKey,
  TargetTextureFormat,
} from '@s3m-transform/core';

export type TargetOutputFormat = '3dtiles' | '3tz' | 'glb';

export interface WorkbenchPipelineConfig {
  to: TargetOutputFormat;
  textureFormat: TargetTextureFormat;
  textureQuality: number;
  meshCompression: MeshCompressionMode;
  bakeMode: BakeMode;
  smidFilter?: number | undefined;
  heightOffset: number;
  errorPolicy: ErrorPolicy;
  concurrency: number;
  verify: boolean;
  resume: boolean;
}

export const DEFAULT_PIPELINE_CONFIG: WorkbenchPipelineConfig = {
  to: '3dtiles',
  textureFormat: 'webp',
  textureQuality: 90,
  meshCompression: 'none',
  bakeMode: 'auto',
  heightOffset: 0,
  errorPolicy: 'repair',
  concurrency: 4,
  verify: true,
  resume: false,
};

export interface EngineeringProfile {
  readonly id: 'cesium-prod' | 'web-webp' | 'dcc-glb' | 'audit-qa';
  readonly nameKey: MessageKey;
  readonly descKey: MessageKey;
  readonly config: WorkbenchPipelineConfig;
}

export const ENGINEERING_PROFILES: readonly EngineeringProfile[] = [
  {
    id: 'cesium-prod',
    nameKey: 'ui.preset.cesiumProd.name',
    descKey: 'ui.preset.cesiumProd.desc',
    config: {
      to: '3dtiles',
      textureFormat: 'webp',
      textureQuality: 90,
      meshCompression: 'meshopt',
      bakeMode: 'auto',
      heightOffset: 0,
      errorPolicy: 'repair',
      concurrency: 4,
      verify: true,
      resume: false,
    },
  },
  {
    id: 'web-webp',
    nameKey: 'ui.preset.webWebp.name',
    descKey: 'ui.preset.webWebp.desc',
    config: {
      to: '3dtiles',
      textureFormat: 'webp',
      textureQuality: 85,
      meshCompression: 'none',
      bakeMode: 'auto',
      heightOffset: 0,
      errorPolicy: 'repair',
      concurrency: 4,
      verify: true,
      resume: false,
    },
  },
  {
    id: 'dcc-glb',
    nameKey: 'ui.preset.dccGlb.name',
    descKey: 'ui.preset.dccGlb.desc',
    config: {
      to: 'glb',
      textureFormat: 'png',
      textureQuality: 100,
      meshCompression: 'none',
      bakeMode: 'bake-diffuse',
      heightOffset: 0,
      errorPolicy: 'repair',
      concurrency: 4,
      verify: false,
      resume: false,
    },
  },
  {
    id: 'audit-qa',
    nameKey: 'ui.preset.auditQa.name',
    descKey: 'ui.preset.auditQa.desc',
    config: {
      to: '3tz',
      textureFormat: 'png',
      textureQuality: 100,
      meshCompression: 'none',
      bakeMode: 'auto',
      heightOffset: 0,
      errorPolicy: 'fail',
      concurrency: 4,
      verify: true,
      resume: false,
    },
  },
] as const;

export function serializeWorkbenchConfig(config: WorkbenchPipelineConfig): string {
  return JSON.stringify({ $schema: 's3m-transform.config.v1', pipeline: config }, null, 2);
}

export function parseWorkbenchConfig(raw: string): WorkbenchPipelineConfig {
  const parsed = JSON.parse(raw) as { pipeline?: Partial<WorkbenchPipelineConfig> } & Partial<WorkbenchPipelineConfig>;
  const src = parsed.pipeline ?? parsed;
  const to: TargetOutputFormat = src.to === '3tz' || src.to === 'glb' ? src.to : '3dtiles';
  const validTex: readonly TargetTextureFormat[] = ['webp', 'png', 'jpeg', 'ktx2-uastc', 'ktx2-etc1s'];
  const textureFormat: TargetTextureFormat =
    src.textureFormat && validTex.includes(src.textureFormat) ? src.textureFormat : 'webp';
  const meshCompression: MeshCompressionMode =
    src.meshCompression === 'quantize' || src.meshCompression === 'meshopt' ? src.meshCompression : 'none';
  const bakeMode: BakeMode =
    src.bakeMode === 'occlusion' || src.bakeMode === 'bake-diffuse' ? src.bakeMode : 'auto';
  const errorPolicy: ErrorPolicy =
    src.errorPolicy === 'fail' || src.errorPolicy === 'skip' ? src.errorPolicy : 'repair';
  const textureQuality = Number.isFinite(src.textureQuality)
    ? Math.max(50, Math.min(100, Math.round(Number(src.textureQuality))))
    : 90;
  const heightOffset = Number.isFinite(src.heightOffset) ? Number(src.heightOffset) : 0;
  const concurrency = Number.isFinite(src.concurrency)
    ? Math.max(1, Math.min(16, Math.round(Number(src.concurrency))))
    : 4;
  const smidFilter =
    src.smidFilter !== undefined && Number.isFinite(Number(src.smidFilter))
      ? Math.round(Number(src.smidFilter))
      : undefined;

  return {
    to,
    textureFormat,
    textureQuality,
    meshCompression,
    bakeMode,
    ...(smidFilter !== undefined ? { smidFilter } : {}),
    heightOffset,
    errorPolicy,
    concurrency,
    verify: src.verify !== undefined ? Boolean(src.verify) : true,
    resume: Boolean(src.resume),
  };
}

function quoteArg(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

export function buildCliCommand(
  config: WorkbenchPipelineConfig,
  opts: { input?: string; output?: string; locale?: Locale } = {},
): string {
  const input = opts.input || './dataset/config.scp';
  const defaultOut =
    config.to === '3tz' ? './out/tileset.3tz' : config.to === 'glb' ? './out/model.glb' : './out-3dtiles';
  const output = opts.output || defaultOut;

  const args: string[] = [
    's3m-transform',
    quoteArg(input),
    quoteArg(output),
    '--to',
    config.to,
    '--texture',
    config.textureFormat,
    '--quality',
    String(config.textureQuality),
    '--mesh',
    config.meshCompression,
    '--bake-mode',
    config.bakeMode,
    '--on-error',
    config.errorPolicy,
    '--concurrency',
    String(config.concurrency),
  ];

  if (config.to === 'glb' && config.smidFilter !== undefined) {
    args.push('--smid', String(config.smidFilter));
  }
  if (config.heightOffset !== 0) {
    args.push('--height-offset', String(config.heightOffset));
  }
  if (config.verify && config.to !== 'glb') {
    args.push('--verify');
  }
  if (config.resume && config.to !== 'glb') {
    args.push('--resume');
  }
  if (opts.locale) {
    args.push('--lang', opts.locale.startsWith('zh') ? 'zh' : 'en');
  }
  return args.join(' ');
}
