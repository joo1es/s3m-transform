import { TransformError } from '../errors/index.ts';
import { decodeTextAuto, normalizeRelPath, type DecodedText, type TileAbortSignal, type TileFS } from './index.ts';

export interface HttpTileFSOptions {
  /** Base HTTP(S) URL of the iServer dataset or tile directory. */
  readonly baseUrl: string;
  /** Optional SuperMap iServer token query parameter. */
  readonly token?: string;
  /** Optional extra HTTP headers (Authorization, Cookie, etc.). */
  readonly headers?: Record<string, string>;
  /** Custom fetch function (defaults to globalThis.fetch). */
  readonly fetchFn?: (url: string, init?: { headers?: Record<string, string> }) => Promise<{
    ok: boolean;
    status: number;
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
}

/**
 * Read-only HTTP(S) TileFS for online iServer / static 3D tile services.
 * Host-agnostic (uses standard WHATWG fetch across Bun, Node 18+, and Browser).
 */
export class HttpReadTileFS implements TileFS {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly headers: Record<string, string>;
  private readonly fetchFn: NonNullable<HttpTileFSOptions['fetchFn']>;

  constructor(options: HttpTileFSOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.headers = { ...(options.headers ?? {}) };
    const defaultFetch = (globalThis as unknown as { fetch?: HttpTileFSOptions['fetchFn'] }).fetch;
    if (!options.fetchFn && !defaultFetch) {
      throw new Error('globalThis.fetch is unavailable; provide fetchFn to HttpReadTileFS');
    }
    this.fetchFn = options.fetchFn ?? defaultFetch!;
  }

  resolveUrl(relPath: string): string {
    const clean = normalizeRelPath(relPath);
    const rawUrl = clean ? `${this.baseUrl}/${clean}` : this.baseUrl;
    if (!this.token) return rawUrl;
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}token=${encodeURIComponent(this.token)}`;
  }

  async readBytes(relPath: string, signal?: TileAbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) return null;
    const url = this.resolveUrl(relPath);
    const res = await this.fetchFn(url, { headers: this.headers });
    if (res.status === 404 || res.status === 410) return null;
    if (res.status === 401 || res.status === 403) {
      throw new TransformError('E1010', { params: { url } });
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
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
