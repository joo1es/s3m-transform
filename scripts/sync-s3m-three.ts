import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '..');
const SRC_S3M_THREE = path.resolve(REPO_ROOT, '../s3m-maplibre/packages/s3m-three');
const DST_VENDOR = path.join(REPO_ROOT, 'packages/core/vendor/s3m-three');

async function copyDirNoMaps(src: string, dst: string): Promise<void> {
  await mkdir(dst, { recursive: true });
  const entries = await readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      await copyDirNoMaps(s, d);
    } else if (!e.name.endsWith('.map')) {
      await cp(s, d);
    }
  }
}

await rm(DST_VENDOR, { recursive: true, force: true });
await copyDirNoMaps(path.join(SRC_S3M_THREE, 'dist/core'), path.join(DST_VENDOR, 'core'));
await copyDirNoMaps(path.join(SRC_S3M_THREE, 'dist/vendor'), path.join(DST_VENDOR, 'vendor'));
await mkdir(path.join(DST_VENDOR, 'tileset'), { recursive: true });
for (const f of ['config.js', 'config.d.ts', 'water.js', 'water.d.ts', 'url.js', 'url.d.ts']) {
  await cp(path.join(SRC_S3M_THREE, 'dist/tileset', f), path.join(DST_VENDOR, 'tileset', f));
}
await mkdir(path.join(DST_VENDOR, 'render'), { recursive: true });
for (const f of ['GeoAdapter.js', 'GeoAdapter.d.ts']) {
  await cp(path.join(SRC_S3M_THREE, 'dist/render', f), path.join(DST_VENDOR, 'render', f));
}
await writeFile(
  path.join(DST_VENDOR, 'ATTRIBUTION.md'),
  `Vendored pure-TS core & config parser from \`s3m-three@0.4.71\` (Apache-2.0, https://github.com/joo1es/s3m-maplibre).\nSynced via \`bun scripts/sync-s3m-three.ts\` so \`@s3m-transform/core\` remains 100% standalone with zero Three.js/DOM coupling.\n`,
);

console.log(`[sync-s3m-three] Synced pure parser modules to ${DST_VENDOR}`);
