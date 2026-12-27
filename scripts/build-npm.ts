import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const CORE_DIR = path.join(REPO_ROOT, 'packages/core');
const CLI_DIR = path.join(REPO_ROOT, 'packages/cli');
const WEB_DIST = path.join(REPO_ROOT, 'packages/web/dist');

const args = process.argv.slice(2);
const verIdx = args.indexOf('--version');
const releaseVersion = verIdx >= 0 && args[verIdx + 1] ? args[verIdx + 1]!.replace(/^v/i, '') : null;

// 1. Build offline Web Workbench static bundle
const webRes = Bun.spawnSync(['bun', 'packages/web/build.ts'], {
  cwd: REPO_ROOT,
  stdout: 'inherit',
  stderr: 'inherit',
});
if (webRes.exitCode !== 0) process.exit(webRes.exitCode);

// 2. Bundle @s3m-transform/core -> packages/core/dist/index.js + declarations
await rm(path.join(CORE_DIR, 'dist'), { recursive: true, force: true });
const coreBuild = await Bun.build({
  entrypoints: [path.join(CORE_DIR, 'src/index.ts')],
  outdir: path.join(CORE_DIR, 'dist'),
  target: 'browser',
  format: 'esm',
  naming: 'index.js',
  external: [
    '@gltf-transform/core',
    '@gltf-transform/extensions',
    '@gltf-transform/functions',
    'gltf-validator',
    'meshoptimizer',
  ],
});
if (!coreBuild.success) {
  for (const log of coreBuild.logs) console.error(log);
  process.exit(1);
}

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
    'packages/core/dist',
  ],
  { cwd: REPO_ROOT, stdout: 'inherit', stderr: 'inherit' },
);

// 3. Bundle s3m-transform CLI -> packages/cli/dist/index.js (Node 20+ & Bun) + web-dist
await rm(path.join(CLI_DIR, 'dist'), { recursive: true, force: true });
await rm(path.join(CLI_DIR, 'web-dist'), { recursive: true, force: true });
const cliBuild = await Bun.build({
  entrypoints: [path.join(CLI_DIR, 'src/index.ts')],
  outdir: path.join(CLI_DIR, 'dist'),
  target: 'node',
  format: 'esm',
  naming: 'index.js',
  external: ['sharp', '@s3m-transform/core'],
});
if (!cliBuild.success) {
  for (const log of cliBuild.logs) console.error(log);
  process.exit(1);
}

const cliOutPath = path.join(CLI_DIR, 'dist/index.js');
const cliCode = await Bun.file(cliOutPath).text();
const stripped = cliCode.replace(/^#!.*\r?\n/, '');
await writeFile(cliOutPath, `#!/usr/bin/env node\n${stripped}`);

await mkdir(path.join(CLI_DIR, 'web-dist'), { recursive: true });
await cp(WEB_DIST, path.join(CLI_DIR, 'web-dist'), { recursive: true });

// Copy LICENSE & README into publishable package directories
for (const pkgDir of [CORE_DIR, CLI_DIR]) {
  await cp(path.join(REPO_ROOT, 'LICENSE'), path.join(pkgDir, 'LICENSE'));
  await cp(path.join(REPO_ROOT, 'README.md'), path.join(pkgDir, 'README.md'));
}

// When invoked in CI Release (`--version 0.1.0`), stamp versions & replace `workspace:*` for npm publish
if (releaseVersion) {
  for (const pkgDir of [CORE_DIR, CLI_DIR]) {
    const pkgPath = path.join(pkgDir, 'package.json');
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as {
      version: string;
      dependencies?: Record<string, string>;
    };
    pkg.version = releaseVersion;
    if (pkg.dependencies && pkg.dependencies['@s3m-transform/core'] === 'workspace:*') {
      pkg.dependencies['@s3m-transform/core'] = `^${releaseVersion}`;
    }
    await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  console.log(`[build-npm] Stamped release version ${releaseVersion} for npm publish`);
}

console.log('[build-npm] Built publishable packages: packages/core/dist & packages/cli/dist + web-dist');
