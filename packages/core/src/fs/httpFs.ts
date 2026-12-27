import { TransformError } from '../errors/index.ts';
import { decodeTextAuto, normalizeRelPath, type DecodedText, type TileAbortSignal, type TileFS } from './index.ts';

export interface HttpTileFSOptions {
  /** Base HTTP(S) URL of the iServer dataset or tile directory. */
  readonly baseUrl: string;
  /** Optional SuperMap iServer token query parameter. */
  readonly token?: string;
  /** Optional extra HTTP headers (Authorization, Cookie, etc.). */
  readonly headers?: Record<string, string>;
  /** Max retries for transient 429/5xx/network failures (default 3). */
  readonly maxRetries?: number;
  /** Custom fetch function (defaults to globalThis.fetch). */
  readonly fetchFn?: (url: string, init?: { headers?: Record<string, string> }) => Promise<{
    ok: boolean;
    status: number;
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
}

/**
 * Encode `+` -> `%2B` and space -> `%20` in URL path segments (leaving query/hash untouched).
 * SuperMap iServer Java URLDecoder turns unencoded `+` in OSGB/S3M tile names (`Tile_+002_+001`) into spaces -> 404.
 */
export function encodeTileUrlPath(url: string): string {
  const hashAt = url.indexOf('#');
  const hash = hashAt < 0 ? '' : url.slice(hashAt);
  const body = hashAt < 0 ? url : url.slice(0, hashAt);
  const queryAt = body.indexOf('?');
  const pathPart = queryAt < 0 ? body : body.slice(0, queryAt);
  const query = queryAt < 0 ? '' : body.slice(queryAt);
  return `${pathPart.replace(/\+/g, '%2B').replace(/ /g, '%20')}${query}${hash}`;
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const setTimer = (globalThis as unknown as { setTimeout: (fn: () => void, t: number) => void }).setTimeout;
    setTimer(resolve, ms);
  });
}

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * Read-only HTTP(S) TileFS for online iServer / static 3D tile services.
 * Host-agnostic (uses standard WHATWG fetch across Bun, Node 18+, and Browser).
 * Supports SuperMap iServer `+` -> `%2B` path encoding, adaptive `data/path/` tile routing,
 * and exponential backoff retry on transient 429/5xx responses.
 */
export class HttpReadTileFS implements TileFS {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly headers: Record<string, string>;
  private readonly maxRetries: number;
  private readonly fetchFn: NonNullable<HttpTileFSOptions['fetchFn']>;
  private readonly isIServerDatasUrl: boolean;
  private preferDataPathForS3m = false;

  constructor(options: HttpTileFSOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.headers = { ...(options.headers ?? {}) };
    this.maxRetries = Math.max(0, options.maxRetries ?? 3);
    this.isIServerDatasUrl = /\/datas\/[^/]+$/i.test(this.baseUrl);
    const defaultFetch = (globalThis as unknown as { fetch?: HttpTileFSOptions['fetchFn'] }).fetch;
    if (!options.fetchFn && !defaultFetch) {
      throw new Error('globalThis.fetch is unavailable; provide fetchFn to HttpReadTileFS');
    }
    // Always invoke globalThis.fetch unbound (never as a method on `this`) to avoid Browser `Illegal invocation`.
    this.fetchFn = options.fetchFn ?? ((url, init) => defaultFetch!(url, init));
  }

  resolveUrl(relPath: string): string {
    const clean = normalizeRelPath(relPath);
    const rawUrl = clean ? `${this.baseUrl}/${clean}` : this.baseUrl;
    const encoded = encodeTileUrlPath(rawUrl);
    if (!this.token) return encoded;
    const sep = encoded.includes('?') ? '&' : '?';
    return `${encoded}${sep}token=${encodeURIComponent(this.token)}`;
  }

  private async fetchSingle(url: string, signal?: TileAbortSignal): Promise<Uint8Array | null> {
    const hasHeaders = Object.keys(this.headers).length > 0;
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) return null;
      try {
        const res = await this.fetchFn(url, hasHeaders ? { headers: this.headers } : undefined);
        if (res.status === 404 || res.status === 410) return null;
        if (res.status === 401 || res.status === 403) {
          throw new TransformError('E1010', { params: { url } });
        }
        if (res.ok) {
          const ab = await res.arrayBuffer();
          return new Uint8Array(ab);
        }
        if (isTransientStatus(res.status) && attempt < this.maxRetries) {
          await delayMs(300 * (attempt + 1) * (attempt + 1));
          continue;
        }
        throw new Error(`HTTP ${res.status} fetching ${url}`);
      } catch (err) {
        if (err instanceof TransformError) throw err;
        lastError = err;
        if (attempt < this.maxRetries) {
          await delayMs(300 * (attempt + 1) * (attempt + 1));
          continue;
        }
        throw lastError;
      }
    }
    return null;
  }

  async readBytes(relPath: string, signal?: TileAbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) return null;
    const clean = normalizeRelPath(relPath);
    const canUseDataPath =
      this.isIServerDatasUrl &&
      Boolean(clean) &&
      !/^data\/path\//i.test(clean) &&
      /\.(s3m|s3mb|s3mblock|texblock|s3md)$/i.test(clean);

    // Once an iServer S3M 1.x service is observed serving child tiles under `data/path/`, try it first
    // to halve round-trip latency and reduce upstream rate-limit pressure.
    if (canUseDataPath && this.preferDataPathForS3m) {
      const viaDataPath = await this.fetchSingle(this.resolveUrl(`data/path/${clean}`), signal);
      if (viaDataPath !== null) return viaDataPath;
      return this.fetchSingle(this.resolveUrl(clean), signal);
    }

    const primary = await this.fetchSingle(this.resolveUrl(clean), signal);
    if (primary !== null) return primary;

    if (canUseDataPath) {
      const fallback = await this.fetchSingle(this.resolveUrl(`data/path/${clean}`), signal);
      if (fallback !== null) {
        this.preferDataPathForS3m = true;
        return fallback;
      }
    }

    return null;
  }

  async readTextWithEncoding(relPath: string, signal?: TileAbortSignal): Promise<DecodedText | null> {
    const bytes = await this.readBytes(relPath, signal);
    return bytes ? decodeTextAuto(bytes) : null;
  }

  async readText(relPath: string, signal?: TileAbortSignal): Promise<string | null> {
    const res = await this.readTextWithEncoding(relPath, signal);
    return res ? res.text : null;
  }

  async writeBytes(): Promise<void> {
    throw new Error('HttpReadTileFS is read-only');
  }

  async writeText(): Promise<void> {
    throw new Error('HttpReadTileFS is read-only');
  }
}
