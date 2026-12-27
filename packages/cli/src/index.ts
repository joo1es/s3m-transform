#!/usr/bin/env bun
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  convertS3mTo3dTiles,
  createTranslator,
  inspectS3mDataset,
  resolveLocale,
  type BakeMode,
  type Locale,
  type TargetTextureFormat,
} from '@s3m-transform/core';
import { NodeTileFS } from './nodeFs.ts';
import { SharpImageCodec } from './nodeCodec.ts';

export function detectCliLocale(argv: readonly string[]): Locale {
  const langIdx = argv.indexOf('--lang');
  const explicit = langIdx >= 0 ? argv[langIdx + 1] : undefined;
  if (explicit) return resolveLocale(explicit);
  const envLang = process.env.S3M_TRANSFORM_LANG ?? process.env.LC_ALL ?? process.env.LANG;
  return resolveLocale(envLang, 'zh-CN');
}

export function formatCliHelp(locale: Locale): string {
  const tr = createTranslator(locale);
  return [
    `${tr('cli.app.name')} — ${tr('cli.app.tagline')}`,
    '',
    tr('cli.help.usage'),
    '',
    `  inspect <input.scp>       ${tr('ui.panel.inspector')}`,
    `  --to <format>             ${tr('cli.help.to')}`,
    `  --texture <webp|png|jpeg> Texture format (default: webp)`,
    `  --bake-mode <mode>        auto | occlusion | bake-diffuse`,
    `  --format <text|json>      text | json`,
    `  --verify                  ${tr('cli.help.verify')}`,
    `  --lang <zh|en>            ${tr('cli.help.lang')}`,
    `  studio                    ${tr('cli.help.studio')}`,
  ].join('\n');
}

function getFlagValue(argv: readonly string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const locale = detectCliLocale(argv);
  const tr = createTranslator(locale);

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    console.log(formatCliHelp(locale));
    return 0;
  }

  const format = getFlagValue(argv, '--format') === 'json' ? 'json' : 'text';

  if (argv[0] === 'inspect') {
    const inputPath = argv[1];
    if (!inputPath) {
      console.error(formatCliHelp(locale));
      return 1;
    }
    const absInput = path.resolve(inputPath);
    const inputFs = new NodeTileFS(path.dirname(absInput));
    const report = await inspectS3mDataset(inputFs, path.basename(absInput), { locale });
    if (format === 'json') {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`[${tr('ui.panel.inspector')}] ${absInput}`);
      console.log(`  Version:    ${report.version ?? 'unknown'} (${report.dataType ?? 'Model'})`);
      console.log(`  Encoding:   ${report.encoding}`);
      console.log(`  CRS:        ${report.spatialRef.crs ?? 'unspecified'} (unit=${report.spatialRef.unit ?? 'Degree'})`);
      console.log(`  Anchor:     lon=${report.anchor.lon.toFixed(6)}, lat=${report.anchor.lat.toFixed(6)}, h=${report.anchor.height.toFixed(3)}m`);
      console.log(`  LOD Refine: ${report.lodType} | Root Tiles: ${report.rootTiles.length}`);
      for (const w of report.warnings) {
        console.log(`  [WARN ${w.code}] ${w.message} (${w.hint})`);
      }
    }
    return 0;
  }

  // Default convert command: <input.scp> <outputDir>
  const positional = argv.filter((arg, idx) => {
    if (arg.startsWith('-')) return false;
    const prev = idx > 0 ? argv[idx - 1] : undefined;
    if (prev && ['--to', '--texture', '--quality', '--bake-mode', '--lang', '--format'].includes(prev)) {
      return false;
    }
    return true;
  });

  const inputPath = positional[0];
  const outputDir = positional[1];
  if (!inputPath || !outputDir) {
    console.error(formatCliHelp(locale));
    return 1;
  }

  const absInput = path.resolve(inputPath);
  const absOutput = path.resolve(outputDir);
  const textureFormat = (getFlagValue(argv, '--texture') ?? 'webp') as TargetTextureFormat;
  const quality = Number(getFlagValue(argv, '--quality') ?? '90');
  const bakeMode = (getFlagValue(argv, '--bake-mode') ?? 'auto') as BakeMode;

  if (format === 'text') {
    console.log(tr('cli.status.starting', { direction: 'S3M -> 3D Tiles 1.1' }));
  }

  const inputFs = new NodeTileFS(path.dirname(absInput));
  const outputFs = new NodeTileFS(absOutput);
  const codec = new SharpImageCodec();

  const summary = await convertS3mTo3dTiles({
    inputFs,
    outputFs,
    configPath: path.basename(absInput),
    imageCodec: codec,
    inflate: (data) => new Uint8Array(inflateSync(data)),
    locale,
    textureFormat,
    textureQuality: Number.isFinite(quality) ? quality : 90,
    bakeMode,
  });

  if (format === 'json') {
    console.log(
      JSON.stringify(
        {
          tilesConverted: summary.tilesConverted,
          tilesMissing: summary.tilesMissing,
          totalTriangles: summary.totalTriangles,
          totalVertices: summary.totalVertices,
          totalSubAtlasSplits: summary.totalSubAtlasSplits,
          totalTexturesEncoded: summary.totalTexturesEncoded,
          uniqueSmIds: summary.uniqueSmIds.length,
          elapsedMs: summary.elapsedMs,
          warnings: summary.warnings,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      tr('cli.status.completed', {
        tiles: summary.tilesConverted,
        elapsedSec: (summary.elapsedMs / 1000).toFixed(2),
        ratio: '1.00',
      }),
    );
    console.log(
      `  Triangles: ${summary.totalTriangles} | Vertices: ${summary.totalVertices} | Sub-Atlas Splits: ${summary.totalSubAtlasSplits} | Textures: ${summary.totalTexturesEncoded} | SmIDs: ${summary.uniqueSmIds.length}`,
    );
    for (const w of summary.warnings) {
      console.log(`  [${w.severity.toUpperCase()} ${w.code}] ${w.message}`);
    }
  }

  return 0;
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
