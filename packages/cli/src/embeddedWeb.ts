/**
 * Embedded offline Web Workbench assets for `bun build --compile` single-file executables.
 * In dev mode this map is empty and Studio serves directly from `packages/web/dist`.
 * During binary compilation, `scripts/build-binary.ts` populates `embeddedWeb.generated.ts`.
 */
export interface EmbeddedWebAssets {
  readonly 'index.html'?: string;
  readonly 'app.css'?: string;
  readonly 'app.js'?: string;
}

export let EMBEDDED_WEB_ASSETS: EmbeddedWebAssets = {};

export function registerEmbeddedWebAssets(assets: EmbeddedWebAssets): void {
  EMBEDDED_WEB_ASSETS = assets;
}
