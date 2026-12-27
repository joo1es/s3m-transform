import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

const WEB_ROOT = import.meta.dir;
const DIST_DIR = path.join(WEB_ROOT, 'dist');
const THREE_ROOT = path.join(WEB_ROOT, 'node_modules/three');

await rm(DIST_DIR, { recursive: true, force: true });
await mkdir(DIST_DIR, { recursive: true });

// Deduplicate `three` so sibling s3m-three modules share the exact same Three.js runtime instance
const dedupeThreePlugin: Bun.BunPlugin = {
  name: 'dedupe-three',
  setup(build) {
    build.onResolve({ filter: /^three$/ }, () => ({
      path: path.join(THREE_ROOT, 'build/three.module.js'),
    }));
    build.onResolve({ filter: /^three\/examples\/jsm\// }, (args) => ({
      path: path.join(THREE_ROOT, args.path.replace(/^three\//, '')),
    }));
  },
};

const buildResult = await Bun.build({
  entrypoints: [path.join(WEB_ROOT, 'src/app.ts')],
  outdir: DIST_DIR,
  target: 'browser',
  format: 'esm',
  minify: true,
  sourcemap: 'none',
  naming: 'app.js',
  plugins: [dedupeThreePlugin],
});

if (!buildResult.success) {
  for (const log of buildResult.logs) {
    console.error(log);
  }
  process.exit(1);
}

await copyFile(path.join(WEB_ROOT, 'index.html'), path.join(DIST_DIR, 'index.html'));
await copyFile(path.join(WEB_ROOT, 'src/styles.css'), path.join(DIST_DIR, 'app.css'));

const jsOut = buildResult.outputs[0];
const kb = jsOut ? (jsOut.size / 1024).toFixed(1) : '?';
console.log(`[s3m-transform/web] Built 100% offline air-gapped bundle in ${DIST_DIR} (app.js: ${kb} KB)`);
