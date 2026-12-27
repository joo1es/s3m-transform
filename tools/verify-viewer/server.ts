import path from 'node:path';
import { existsSync } from 'node:fs';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const S3M_MAPLIBRE_ROOT = path.resolve(REPO_ROOT, '../s3m-maplibre');
const S3M_SPEC_ROOT = path.resolve(REPO_ROOT, '../s3m-spec');

const MOUNTS: Array<{ prefix: string; dir: string }> = [
  { prefix: '/s3m-v3/', dir: path.join(S3M_MAPLIBRE_ROOT, 'demo/data/CBD') },
  { prefix: '/tiles-v3/', dir: path.join(REPO_ROOT, 'out-cbd-v3') },
  { prefix: '/s3m-v1/', dir: path.join(S3M_SPEC_ROOT, 'S3M_SDK/S3M_JS/data/CBD') },
  { prefix: '/tiles-v1/', dir: path.join(REPO_ROOT, 'out-cbd-v1') },
  { prefix: '/s3m-com/', dir: path.join(S3M_MAPLIBRE_ROOT, 'demo/data/comModel') },
  { prefix: '/tiles-com/', dir: path.join(REPO_ROOT, 'out-commodel') },
  { prefix: '/vendor/three/', dir: path.join(S3M_MAPLIBRE_ROOT, 'node_modules/three') },
  { prefix: '/vendor/s3m-three/', dir: path.join(S3M_MAPLIBRE_ROOT, 'packages/s3m-three/dist') },
];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.scp': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.s3mb': 'application/octet-stream',
  '.s3m': 'application/octet-stream',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
};

const PORT = Number(process.env.VERIFY_PORT ?? '4399');

const server = Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  async fetch(req) {
    const url = new URL(req.url);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/' || pathname === '/index.html') {
      const htmlPath = path.join(import.meta.dir, 'index.html');
      return new Response(Bun.file(htmlPath), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    for (const m of MOUNTS) {
      if (pathname.startsWith(m.prefix)) {
        const rel = pathname.slice(m.prefix.length);
        const full = path.resolve(m.dir, rel);
        if (!full.startsWith(path.resolve(m.dir))) {
          return new Response('Forbidden', { status: 403 });
        }
        if (!existsSync(full)) {
          return new Response(`Not Found: ${pathname}`, { status: 404 });
        }
        const ext = path.extname(full).toLowerCase();
        return new Response(Bun.file(full), {
          headers: {
            'content-type': MIME[ext] ?? 'application/octet-stream',
            'cache-control': 'no-store',
          },
        });
      }
    }

    return new Response(`Not Found: ${pathname}`, { status: 404 });
  },
});

console.log(`[s3m-transform QA] Dual-Screen Viewer ready at http://127.0.0.1:${server.port}/`);
