import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const WEB_DIST = path.join(REPO_ROOT, 'packages/web/dist');
const ENTRY_TMP = path.join(REPO_ROOT, 'packages/cli/src/.binary-entry.tmp.ts');
const BUNDLE_TMP = path.join(REPO_ROOT, 'packages/cli/src/.binary-bundle.tmp.mjs');

const args = process.argv.slice(2);
const targetIdx = args.indexOf('--target');
const target = targetIdx >= 0 ? args[targetIdx + 1] : undefined;
const outIdx = args.indexOf('--outfile');
const defaultExt =
  (target ? target.includes('windows') : process.platform === 'win32') ? '.exe' : '';
const outfile =
  outIdx >= 0 && args[outIdx + 1]
    ? path.resolve(REPO_ROOT, args[outIdx + 1]!)
    : path.join(REPO_ROOT, `dist/s3m-transform${defaultExt}`);

// 1. Build 100% offline Web Workbench bundle
const webBuild = Bun.spawnSync(['bun', 'packages/web/build.ts'], {
  cwd: REPO_ROOT,
  stdout: 'inherit',
  stderr: 'inherit',
});
if (webBuild.exitCode !== 0) process.exit(webBuild.exitCode);

// 2. Embed index.html / app.css / app.js into a temporary compiler entrypoint
const indexHtml = await readFile(path.join(WEB_DIST, 'index.html'), 'utf8');
const appCss = await readFile(path.join(WEB_DIST, 'app.css'), 'utf8');
const appJs = await readFile(path.join(WEB_DIST, 'app.js'), 'utf8');

await writeFile(
  ENTRY_TMP,
  [
    `import { registerEmbeddedWebAssets } from './embeddedWeb.ts';`,
    `import { runCli } from './index.ts';`,
    `registerEmbeddedWebAssets({`,
    `  'index.html': ${JSON.stringify(indexHtml)},`,
    `  'app.css': ${JSON.stringify(appCss)},`,
    `  'app.js': ${JSON.stringify(appJs)},`,
    `});`,
    `const code = await runCli(process.argv.slice(2));`,
    `process.exit(code);`,
  ].join('\n'),
);

try {
  // Pre-bundle with a virtual sharp stub so @gltf-transform/functions & native sharp .node addons
  // do not fail inside a single-file compiled executable (SharpImageCodec gracefully uses pure-TS PNG fallback).
  const stubSharpPlugin: Bun.BunPlugin = {
    name: 'stub-sharp-for-binary',
    setup(build) {
      build.onResolve({ filter: /^sharp$/ }, () => ({ path: 'sharp', namespace: 'sharp-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'sharp-stub' }, () => ({
        contents: 'export default null;',
        loader: 'js',
      }));
    },
  };

  const pre = await Bun.build({
    entrypoints: [ENTRY_TMP],
    target: 'bun',
    format: 'esm',
    minify: true,
    plugins: [stubSharpPlugin],
  });
  if (!pre.success) {
    for (const log of pre.logs) console.error(log);
    process.exit(1);
  }
  await writeFile(BUNDLE_TMP, await pre.outputs[0]!.text());

  await mkdir(path.dirname(outfile), { recursive: true });
  const cmd = ['bun', 'build', '--compile', BUNDLE_TMP, '--outfile', outfile];
  if (target) cmd.push('--target', target);
  const res = Bun.spawnSync(cmd, {
    cwd: REPO_ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (res.exitCode !== 0) process.exit(res.exitCode);
  const stat = Bun.file(outfile);
  console.log(
    `[build-binary] Compiled standalone executable: ${outfile} (${(stat.size / (1024 * 1024)).toFixed(2)} MB, embedded offline Studio included)`,
  );
} finally {
  await rm(ENTRY_TMP, { force: true });
  await rm(BUNDLE_TMP, { force: true });
}
