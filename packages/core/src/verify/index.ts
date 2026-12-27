/// <reference path="./gltf-validator.d.ts" />
import * as validatorNs from 'gltf-validator';
import { TransformError, type DiagnosticRecord } from '../errors/index.ts';
import type { TileFS } from '../fs/index.ts';
import type { Locale } from '../i18n/index.ts';
import { obbMaxCornerDeviation, type ObbBox } from '../math/index.ts';
import type { ConversionSummary, TilesetJson, TilesetNodeJson } from '../pipeline/s3mTo3dTiles.ts';
import { renderAuditReportHtml } from './htmlReport.ts';
import { validateTilesetSchema, type TilesetSchemaIssue } from './tilesetSchema.ts';

export { renderAuditReportHtml } from './htmlReport.ts';
export { validateTilesetSchema, type TilesetSchemaIssue } from './tilesetSchema.ts';

export interface TileGltfValidationEntry {
  readonly uri: string;
  readonly byteLength: number;
  readonly gltfErrors: number;
  readonly gltfWarnings: number;
  readonly sampleMessages: readonly string[];
}

export interface AuditVerificationReport {
  readonly passed: boolean;
  readonly generatedAt: string;
  readonly tilesVerified: number;
  readonly tilesMissing: readonly string[];
  readonly totalTriangles: number;
  readonly uniqueSmIdCount: number;
  readonly maxObbDeviationCm: number;
  readonly schemaErrors: number;
  readonly totalGltfErrors: number;
  readonly totalGltfWarnings: number;
  readonly schemaIssues: readonly TilesetSchemaIssue[];
  readonly tiles: readonly TileGltfValidationEntry[];
  readonly diagnostics: readonly DiagnosticRecord[];
}

export interface VerifyOptions {
  readonly outputFs: TileFS;
  readonly summary: ConversionSummary;
  readonly expectedRootBox?: ObbBox;
  readonly expectedSmIds?: readonly number[];
  /** Maximum allowed OBB corner deviation in centimeters (default 1.0 cm). */
  readonly maxObbDeviationCm?: number;
  /** Run Khronos gltf-validator on every .glb tile (default true). */
  readonly runGltfValidator?: boolean;
  readonly locale?: Locale;
}

function collectGlbUris(node: TilesetNodeJson, out: string[] = []): string[] {
  if (node.content?.uri && node.content.uri.endsWith('.glb')) {
    out.push(node.content.uri);
  }
  for (const child of node.children ?? []) {
    collectGlbUris(child, out);
  }
  return out;
}

/**
 * Audit-grade `--verify` verification gate:
 * 1. OGC 3D Tiles 1.1 JSON Schema & spatial invariants
 * 2. Mathematical invariants (OBB deviation < 1 cm -> E5001, SmID parity -> E5003)
 * 3. Khronos gltf-validator 0-Error gate on every produced .glb (-> E5005)
 */
export async function verify3dTilesOutput(options: VerifyOptions): Promise<AuditVerificationReport> {
  const locale = options.locale ?? 'en-US';
  const maxAllowedCm = options.maxObbDeviationCm ?? 1.0;
  const runGltfValidator = options.runGltfValidator !== false;
  const diagnostics: DiagnosticRecord[] = [...options.summary.warnings];

  // 1. Validate tileset.json schema
  const tilesetText = await options.outputFs.readText('tileset.json');
  const tileset: TilesetJson = tilesetText ? (JSON.parse(tilesetText) as TilesetJson) : options.summary.tileset;
  const schemaIssues = await validateTilesetSchema(tileset, options.outputFs);
  const schemaErrors = schemaIssues.filter((i) => i.severity === 'error').length;

  // 2. OBB deviation check
  let maxObbDeviationCm = 0;
  if (options.expectedRootBox) {
    const devM = obbMaxCornerDeviation(options.expectedRootBox, options.summary.rootBoundingBox);
    maxObbDeviationCm = devM * 100;
    if (maxObbDeviationCm > maxAllowedCm) {
      diagnostics.push(
        new TransformError('E5001', {
          params: { deviationCm: maxObbDeviationCm.toFixed(2), maxCm: maxAllowedCm.toFixed(2) },
        }).format(locale),
      );
    }
  }

  // 3. SmID parity check
  if (options.expectedSmIds) {
    const expSet = new Set(options.expectedSmIds);
    const gotSet = new Set(options.summary.uniqueSmIds);
    let missing = 0;
    let extra = 0;
    for (const id of expSet) if (!gotSet.has(id)) missing++;
    for (const id of gotSet) if (!expSet.has(id)) extra++;
    if (missing > 0 || extra > 0) {
      diagnostics.push(
        new TransformError('E5003', { params: { missing, extra } }).format(locale),
      );
    }
  }

  // 4. Khronos gltf-validator check across all GLBs
  const glbUris = collectGlbUris(tileset.root);
  const tileEntries: TileGltfValidationEntry[] = [];
  let totalGltfErrors = 0;
  let totalGltfWarnings = 0;

  for (const uri of glbUris) {
    const bytes = await options.outputFs.readBytes(uri);
    if (!bytes) continue;

    let gltfErrors = 0;
    let gltfWarnings = 0;
    const sampleMessages: string[] = [];

    if (runGltfValidator) {
      const validateBytes =
        validatorNs.validateBytes ??
        (validatorNs as unknown as { default?: { validateBytes?: typeof validatorNs.validateBytes } }).default
          ?.validateBytes;
      if (!validateBytes) throw new Error('gltf-validator validateBytes unavailable');
      const report = await validateBytes(bytes, {
        // Ignore non-standard custom glTF attributes from OGC extensions (_FEATURE_ID_0, _SCALE, _ROTATION, _OPACITY)
        ignoredIssues: ['MESH_PRIMITIVE_ATTRIBUTES_NON_STANDARD', 'UNSUPPORTED_EXTENSION'],
      });
      gltfErrors = report.issues.numErrors;
      gltfWarnings = report.issues.numWarnings;
      for (const m of report.issues.messages.slice(0, 5)) {
        sampleMessages.push(`[${m.code}] ${m.message}`);
      }
      if (gltfErrors > 0) {
        diagnostics.push(
          new TransformError('E5005', {
            params: { path: uri, errors: gltfErrors },
            tilePath: uri,
          }).format(locale),
        );
      }
    }

    totalGltfErrors += gltfErrors;
    totalGltfWarnings += gltfWarnings;
    tileEntries.push({
      uri,
      byteLength: bytes.byteLength,
      gltfErrors,
      gltfWarnings,
      sampleMessages,
    });
  }

  const hardErrors = diagnostics.filter((d) => d.severity === 'error').length;
  const passed = schemaErrors === 0 && totalGltfErrors === 0 && hardErrors === 0;

  const report: AuditVerificationReport = {
    passed,
    generatedAt: new Date().toISOString(),
    tilesVerified: tileEntries.length,
    tilesMissing: options.summary.tilesMissing,
    totalTriangles: options.summary.totalTriangles,
    uniqueSmIdCount: options.summary.uniqueSmIds.length,
    maxObbDeviationCm,
    schemaErrors,
    totalGltfErrors,
    totalGltfWarnings,
    schemaIssues,
    tiles: tileEntries,
    diagnostics,
  };

  return report;
}

/** Write both `verify-report.json` and bilingual `verify-report.html` into outputFs. */
export async function writeAuditReports(
  outputFs: TileFS,
  report: AuditVerificationReport,
  locale: Locale = 'zh-CN',
): Promise<void> {
  await outputFs.writeText('verify-report.json', `${JSON.stringify(report, null, 2)}\n`);
  await outputFs.writeText('verify-report.html', renderAuditReportHtml(report, locale));
}
