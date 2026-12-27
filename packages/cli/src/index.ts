#!/usr/bin/env bun
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  Archive3tzTileFS,
  HttpReadTileFS,
  convert3dTilesToS3m,
  convertS3mTo3dTiles,
  createTranslator,
  exportS3mToGlb,
  inspectS3mDataset,
  parseRoiGeoJson,
  parseS3mdAttributes,
  resolveLocale,
  verify3dTilesOutput,
  writeAuditReports,
  type AttributeTableMap,
  type BakeMode,
  type DiagnosticRecord,
  type ErrorPolicy,
  type Locale,
  type MeshCompressionMode,
  type SpatialRoi,
  type TargetTextureFormat,
  type TileFS,
} from '@s3m-transform/core';
import { NodeTileFS } from './nodeFs.ts';
import { SharpImageCodec } from './nodeCodec.ts';
import { startStudioServer } from './studio.ts';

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
    `  inspect <input.scp|url>           ${tr('ui.panel.inspector')}`,
    `  --to <3dtiles|3tz|glb>            ${tr('cli.help.to')}`,
    `  --smid <id>                       Extract single feature/building SmID (with --to glb)`,
    `  --s3md <path>                     Attach .s3md / JSON attribute table into EXT_structural_metadata`,
    `  --texture <webp|png|jpeg|ktx2-uastc|ktx2-etc1s>`,
    `  --mesh <none|quantize|meshopt>    Geometry compression (default: none)`,
    `  --bake-mode <auto|occlusion|bake-diffuse>`,
    `  --height-offset <meters>          Vertical datum offset`,
    `  --roi <geojson-path|minLon,minLat,maxLon,maxLat>`,
    `  --on-error <fail|skip|repair>     Dirty-data error policy (default: repair)`,
    `  --concurrency <n>                 Bounded tile concurrency (default: 4)`,
    `  --resume                          Resume interrupted job using .s3m-transform.state.json`,
    `  --token <token>                   Optional iServer auth token for HTTP URLs`,
    `  --format <text|json>              Output format`,
    `  --verify                          ${tr('cli.help.verify')}`,
    `  --lang <zh|en>                    ${tr('cli.help.lang')}`,
    `  studio                            ${tr('cli.help.studio')}`,
  ].join('\n');
}

const VALUE_FLAGS = new Set([
  '--to',
  '--smid',
  '--s3md',
  '--texture',
  '--quality',
  '--mesh',
  '--bake-mode',
  '--height-offset',
  '--roi',
  '--on-error',
  '--concurrency',
  '--token',
  '--lang',
  '--format',
  '--port',
  '--host',
]);

function getFlagValue(argv: readonly string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

function openInputFs(inputPath: string, token?: string): { inputFs: TileFS; configRel: string } {
  if (/^https?:\/\//i.test(inputPath)) {
    const u = new URL(inputPath);
    const parts = u.pathname.split('/');
    const configRel = parts.pop() || 'config';
    u.pathname = parts.join('/');
    return {
      inputFs: new HttpReadTileFS({ baseUrl: u.toString(), ...(token ? { token } : {}) }),
      configRel,
    };
  }
  const absInput = path.resolve(inputPath);
  return {
    inputFs: new NodeTileFS(path.dirname(absInput)),
    configRel: path.basename(absInput),
  };
}

async function loadRoi(rawRoi: string | undefined): Promise<SpatialRoi | undefined> {
  if (!rawRoi) return undefined;
  const parts = rawRoi.split(',').map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
    return parseRoiGeoJson(parts);
  }
  const text = await readFile(path.resolve(rawRoi), 'utf8');
  return parseRoiGeoJson(JSON.parse(text));
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const locale = detectCliLocale(argv);
  const tr = createTranslator(locale);

  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    console.log(formatCliHelp(locale));
    return 0;
  }

  const format = getFlagValue(argv, '--format') === 'json' ? 'json' : 'text';
  const token = getFlagValue(argv, '--token');

  if (argv[0] === 'studio') {
    const port = Number(getFlagValue(argv, '--port') ?? '4310');
    const host = getFlagValue(argv, '--host') ?? '127.0.0.1';
    startStudioServer({
      port: Number.isFinite(port) ? port : 4310,
      host,
      locale,
    });
    // Keep server process alive until terminated
    await new Promise<void>(() => {});
    return 0;
  }

  if (argv[0] === 'inspect') {
    const inputPath = argv[1];
    if (!inputPath) {
      console.error(formatCliHelp(locale));
      return 1;
    }
    const { inputFs, configRel } = openInputFs(inputPath, token);
    const report = await inspectS3mDataset(inputFs, configRel, { locale });
    if (format === 'json') {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`[${tr('ui.panel.inspector')}] ${inputPath}`);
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

  const positional = argv.filter((arg, idx) => {
    if (arg.startsWith('-')) return false;
    const prev = idx > 0 ? argv[idx - 1] : undefined;
    if (prev && VALUE_FLAGS.has(prev)) return false;
    return true;
  });

  const inputPath = positional[0];
  const outputPath = positional[1];
  if (!inputPath || !outputPath) {
    console.error(formatCliHelp(locale));
    return 1;
  }

  const toFormat = (
    getFlagValue(argv, '--to') ??
    (outputPath.toLowerCase().endsWith('.3tz')
      ? '3tz'
      : outputPath.toLowerCase().endsWith('.glb')
        ? 'glb'
        : inputPath.toLowerCase().endsWith('tileset.json') || outputPath.toLowerCase().endsWith('.scp')
          ? 's3m'
          : '3dtiles')
  ).toLowerCase();
  const textureFormat = (getFlagValue(argv, '--texture') ?? 'webp') as TargetTextureFormat;
  const quality = Number(getFlagValue(argv, '--quality') ?? '90');
  const bakeMode = (getFlagValue(argv, '--bake-mode') ?? 'auto') as BakeMode;
  const meshCompression = (getFlagValue(argv, '--mesh') ?? 'none') as MeshCompressionMode;
  const errorPolicy = (getFlagValue(argv, '--on-error') ?? 'repair') as ErrorPolicy;
  const heightOffset = Number(getFlagValue(argv, '--height-offset') ?? '0');
  const concurrency = Number(getFlagValue(argv, '--concurrency') ?? '4');
  const resume = argv.includes('--resume');
  const verify = argv.includes('--verify');
  const rawSmid = getFlagValue(argv, '--smid');
  const smidFilter = rawSmid !== undefined && Number.isFinite(Number(rawSmid)) ? Number(rawSmid) : undefined;
  const rawS3md = getFlagValue(argv, '--s3md');
  let attributeTable: AttributeTableMap | undefined;
  if (rawS3md) {
    const s3mdBuf = await readFile(path.resolve(rawS3md));
    attributeTable = parseS3mdAttributes(
      new Uint8Array(s3mdBuf.buffer, s3mdBuf.byteOffset, s3mdBuf.byteLength),
      (d) => new Uint8Array(inflateSync(d)),
    );
  }
  const roi = await loadRoi(getFlagValue(argv, '--roi'));

  const { inputFs, configRel } = openInputFs(inputPath, token);
  const absOutput = path.resolve(outputPath);
  const codecWarnings: DiagnosticRecord[] = [];
  const codec = new SharpImageCodec({
    locale,
    onWarning: (d) => codecWarnings.push(d),
  });

  if (toFormat === 's3m') {
    if (format === 'text') {
      console.log(tr('cli.status.starting', { direction: '3D Tiles 1.0/1.1 -> S3M v3.01' }));
    }
    const scpName = absOutput.toLowerCase().endsWith('.scp') ? path.basename(absOutput) : 'config.scp';
    const outDir = absOutput.toLowerCase().endsWith('.scp') ? path.dirname(absOutput) : absOutput;
    const rev = await convert3dTilesToS3m({
      inputFs,
      outputFs: new NodeTileFS(outDir),
      tilesetPath: configRel,
      scpFilename: scpName,
      imageCodec: codec,
      deflate: (d) => new Uint8Array(deflateSync(d)),
      locale,
      textureQuality: Number.isFinite(quality) ? quality : 90,
      concurrency: Number.isFinite(concurrency) ? concurrency : 4,
    });
    if (format === 'json') {
      console.log(JSON.stringify(rev, null, 2));
    } else {
      console.log(
        tr('cli.status.completed', {
          tiles: rev.tilesConverted,
          elapsedSec: (rev.elapsedMs / 1000).toFixed(2),
          ratio: '1.00',
        }),
      );
      console.log(
        `  Output: ${path.join(outDir, rev.scpPath)} | Triangles: ${rev.totalTriangles} | Instanced: ${rev.totalInstancedMeshes} (${rev.totalInstances} inst) | SmIDs: ${rev.uniqueSmIds.length}`,
      );
    }
    return 0;
  }

  if (toFormat === 'glb') {
    if (format === 'text') {
      console.log(tr('cli.status.starting', { direction: smidFilter !== undefined ? `S3M -> GLB (SmID=${smidFilter})` : 'S3M -> GLB' }));
    }
    const glbSummary = await exportS3mToGlb({
      inputFs,
      configPath: configRel,
      imageCodec: codec,
      inflate: (data) => new Uint8Array(inflateSync(data)),
      textureFormat,
      textureQuality: Number.isFinite(quality) ? quality : 90,
      bakeMode,
      meshCompression,
      ...(smidFilter !== undefined ? { smidFilter } : {}),
      ...(attributeTable ? { attributeTable } : {}),
    });
    const outFile = absOutput.toLowerCase().endsWith('.glb') ? absOutput : `${absOutput}.glb`;
    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, glbSummary.glb);
    if (format === 'json') {
      console.log(JSON.stringify({ ...glbSummary, glb: undefined, outputFile: outFile, byteLength: glbSummary.glb.byteLength }, null, 2));
    } else {
      console.log(`Exported ${outFile} (${(glbSummary.glb.byteLength / 1024).toFixed(1)} KB, ${glbSummary.totalTriangles} tris, ${glbSummary.totalPoints} pts)`);
    }
    return 0;
  }

  if (format === 'text') {
    console.log(tr('cli.status.starting', { direction: toFormat === '3tz' ? 'S3M -> 3D Tiles 1.1 (.3tz)' : 'S3M -> 3D Tiles 1.1' }));
  }

  const archiveFs = toFormat === '3tz' ? new Archive3tzTileFS() : null;
  const outputFs: TileFS = archiveFs ?? new NodeTileFS(absOutput);

  const summary = await convertS3mTo3dTiles({
    inputFs,
    outputFs,
    configPath: configRel,
    imageCodec: codec,
    inflate: (data) => new Uint8Array(inflateSync(data)),
    locale,
    textureFormat,
    textureQuality: Number.isFinite(quality) ? quality : 90,
    bakeMode,
    meshCompression,
    errorPolicy,
    heightOffset: Number.isFinite(heightOffset) ? heightOffset : 0,
    concurrency: Number.isFinite(concurrency) ? concurrency : 4,
    resume,
    ...(attributeTable ? { attributeTable } : {}),
    ...(roi ? { roi } : {}),
  });

  let verifyReport = null;
  if (verify) {
    verifyReport = await verify3dTilesOutput({ outputFs, summary, locale });
    await writeAuditReports(outputFs, verifyReport, locale);
  }

  if (archiveFs) {
    const outFile = absOutput.toLowerCase().endsWith('.3tz') ? absOutput : `${absOutput}.3tz`;
    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, archiveFs.finalize());
  }

  const allWarnings = [...summary.warnings, ...codecWarnings];

  if (format === 'json') {
    console.log(
      JSON.stringify(
        {
          tilesConverted: summary.tilesConverted,
          tilesResumed: summary.tilesResumed,
          tilesMissing: summary.tilesMissing,
          tilesPrunedByRoi: summary.tilesPrunedByRoi,
          externalSubtreesWritten: summary.externalSubtreesWritten,
          totalTriangles: summary.totalTriangles,
          totalVertices: summary.totalVertices,
          totalInstancedMeshes: summary.totalInstancedMeshes,
          totalInstances: summary.totalInstances,
          totalSubAtlasSplits: summary.totalSubAtlasSplits,
          totalTexturesEncoded: summary.totalTexturesEncoded,
          uniqueSmIds: summary.uniqueSmIds.length,
          elapsedMs: summary.elapsedMs,
          warnings: allWarnings,
          ...(verifyReport ? { verify: { passed: verifyReport.passed, gltfErrors: verifyReport.totalGltfErrors, schemaErrors: verifyReport.schemaErrors } } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      tr('cli.status.completed', {
        tiles: summary.tilesConverted + summary.tilesResumed,
        elapsedSec: (summary.elapsedMs / 1000).toFixed(2),
        ratio: '1.00',
      }),
    );
    console.log(
      `  Triangles: ${summary.totalTriangles} | Instanced: ${summary.totalInstancedMeshes} (${summary.totalInstances} inst) | Sub-Atlas Splits: ${summary.totalSubAtlasSplits} | Textures: ${summary.totalTexturesEncoded} | SmIDs: ${summary.uniqueSmIds.length}`,
    );
    if (verifyReport) {
      console.log(
        `  [${tr('ui.panel.report')}] ${verifyReport.passed ? 'PASS' : 'FAIL'} | glTF Errors: ${verifyReport.totalGltfErrors} | Schema Errors: ${verifyReport.schemaErrors} | OBB Max Dev: ${verifyReport.maxObbDeviationCm.toFixed(2)} cm`,
      );
    }
    for (const w of allWarnings) {
      console.log(`  [${w.severity.toUpperCase()} ${w.code}] ${w.message}`);
    }
  }

  return verifyReport && !verifyReport.passed ? 2 : 0;
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
