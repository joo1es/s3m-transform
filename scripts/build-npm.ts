import { chmod, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const CORE_DIR = path.join(REPO_ROOT, 'packages/core');
const CLI_DIR = path.join(REPO_ROOT, 'packages/cli');
const WEB_DIST = path.join(REPO_ROOT, 'packages/web/dist');

const args = process.argv.slice(2);
const verIdx = args.indexOf('--version');
const releaseVersion = verIdx >= 0 && args[verIdx + 1] ? args[verIdx + 1]!.replace(/^v/i, '') : null;

const RUNTIME_EXTERNALS = [
  '@gltf-transform/core',
  '@gltf-transform/extensions',
  '@gltf-transform/functions',
  'gltf-validator',
  'meshoptimizer',
  'sharp',
];

// 1. Build 100% offline Web Workbench static bundle
const webRes = Bun.spawnSync(['bun', 'packages/web/build.ts'], {
  cwd: REPO_ROOT,
  stdout: 'inherit',
  stderr: 'inherit',
});
if (webRes.exitCode !== 0) process.exit(webRes.exitCode);

// 2. Build self-contained `s3m-transform` package (CLI bin + Studio web-dist + Core SDK export)
await rm(path.join(CLI_DIR, 'dist'), { recursive: true, force: true });
await rm(path.join(CLI_DIR, 'web-dist'), { recursive: true, force: true });

// 2a. Bundle host-agnostic Core SDK -> packages/cli/dist/core.js
const coreBuild = await Bun.build({
  entrypoints: [path.join(CORE_DIR, 'src/index.ts')],
  outdir: path.join(CLI_DIR, 'dist'),
  target: 'browser',
  format: 'esm',
  naming: 'core.js',
  external: RUNTIME_EXTERNALS,
});
if (!coreBuild.success) {
  for (const log of coreBuild.logs) console.error(log);
  process.exit(1);
}

// 2b. Bundle CLI & Studio -> packages/cli/dist/index.js (inlining @s3m-transform/core, Node 20+ & Bun)
const cliBuild = await Bun.build({
  entrypoints: [path.join(CLI_DIR, 'src/index.ts')],
  outdir: path.join(CLI_DIR, 'dist'),
  target: 'node',
  format: 'esm',
  naming: 'index.js',
  external: RUNTIME_EXTERNALS,
});
if (!cliBuild.success) {
  for (const log of cliBuild.logs) console.error(log);
  process.exit(1);
}

const cliOutPath = path.join(CLI_DIR, 'dist/index.js');
const cliCode = await Bun.file(cliOutPath).text();
const stripped = cliCode.replace(/^#!.*\r?\n/, '');
await writeFile(cliOutPath, `#!/usr/bin/env node\n${stripped}`);
await chmod(cliOutPath, 0o755);

// 2c. Emit TypeScript declarations for Core SDK -> packages/cli/dist/core.d.ts
await mkdir(path.join(CLI_DIR, 'dist/types'), { recursive: true });
Bun.spawnSync(
  [
    'bunx',
    'tsc',
    '-p',
    'packages/core/tsconfig.json',
    '--noEmit',
    'false',
    '--emitDeclarationOnly',
    '--declaration',
    '--outDir',
    'packages/cli/dist/types',
  ],
  { cwd: REPO_ROOT, stdout: 'inherit', stderr: 'inherit' },
);
await writeFile(
  path.join(CLI_DIR, 'dist/core.d.ts'),
  `export * from './types/src/index.js';\n`,
);

// 2d. Copy offline Web Workbench dist + LICENSE + README into packages/cli
await mkdir(path.join(CLI_DIR, 'web-dist'), { recursive: true });
await cp(WEB_DIST, path.join(CLI_DIR, 'web-dist'), { recursive: true });
await cp(path.join(REPO_ROOT, 'LICENSE'), path.join(CLI_DIR, 'LICENSE'));

// Rewrite relative image & doc links to absolute GitHub URLs so images & links render cleanly on npmjs.com
const rawReadme = await readFile(path.join(REPO_ROOT, 'README.md'), 'utf8');
const npmReadme = rawReadme
  .replace(/\]\(\.\/docs\/assets\//g, '](https://raw.githubusercontent.com/joo1es/s3m-transform/main/docs/assets/')
  .replace(/\]\(\.\/([A-Za-z0-9._-]+\.(?:md)|LICENSE)\)/g, '](https://github.com/joo1es/s3m-transform/blob/main/$1)');
await writeFile(path.join(CLI_DIR, 'README.md'), npmReadme);

// 3. When invoked in CI Release (`--version 0.1.0`), stamp package version & strip workspace devDep
if (releaseVersion) {
  const pkgPath = path.join(CLI_DIR, 'package.json');
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as {
    version: string;
    devDependencies?: Record<string, string>;
  };
  pkg.version = releaseVersion;
  delete pkg.devDependencies;
  await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`[build-npm] Stamped s3m-transform@${releaseVersion} for OIDC npm Trusted Publishing`);
}

console.log('[build-npm] Built self-contained npm package: packages/cli/dist (CLI + Core SDK + offline Studio)');
