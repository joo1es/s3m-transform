/** Minimal host-agnostic AbortSignal interface (compatible with standard DOM/Node AbortSignal). */
export interface TileAbortSignal {
  readonly aborted: boolean;
}

export interface TileFS {
  /** Read relative path bytes; return null when missing (distinguishes 404 from hard I/O error). */
  readBytes(relPath: string, signal?: TileAbortSignal): Promise<Uint8Array | null>;
  /** Read text file with automatic UTF-8 / GB18030 detection. */
  readText(relPath: string, signal?: TileAbortSignal): Promise<string | null>;
  /** Read text file along with detected character encoding. */
  readTextWithEncoding?(relPath: string, signal?: TileAbortSignal): Promise<DecodedText | null>;
  /** Write binary bytes atomically (creating parent directories automatically). */
  writeBytes(relPath: string, data: Uint8Array): Promise<void>;
  /** Write UTF-8 text atomically. */
  writeText(relPath: string, text: string): Promise<void>;
  /** Optional existence check (used for --resume). */
  exists?(relPath: string): Promise<boolean>;
}

export interface DecodedText {
  readonly text: string;
  readonly encoding: 'utf-8' | 'gb18030';
}

interface WhatwgTextDecoder {
  decode(input?: Uint8Array): string;
}
interface WhatwgTextDecoderCtor {
  new (label?: string, options?: { fatal?: boolean; ignoreBOM?: boolean }): WhatwgTextDecoder;
}
interface WhatwgTextEncoder {
  encode(input?: string): Uint8Array;
}
interface WhatwgTextEncoderCtor {
  new (): WhatwgTextEncoder;
}

function getTextDecoderCtor(): WhatwgTextDecoderCtor {
  return (globalThis as unknown as { TextDecoder: WhatwgTextDecoderCtor }).TextDecoder;
}

function getTextEncoderCtor(): WhatwgTextEncoderCtor {
  return (globalThis as unknown as { TextEncoder: WhatwgTextEncoderCtor }).TextEncoder;
}

/**
 * Decode raw text bytes with strict UTF-8 validation (stripping UTF-8 BOM),
 * falling back to GB18030/GBK for legacy Chinese SuperMap .scp / XML caches.
 */
export function decodeTextAuto(bytes: Uint8Array): DecodedText {
  const TD = getTextDecoderCtor();
  const payload =
    bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes;
  try {
    const text = new TD('utf-8', { fatal: true }).decode(payload);
    return { text, encoding: 'utf-8' };
  } catch {
    const text = new TD('gb18030').decode(payload);
    return { text, encoding: 'gb18030' };
  }
}

export function encodeUtf8(text: string): Uint8Array {
  const TE = getTextEncoderCtor();
  return new TE().encode(text);
}

/** Normalize a relative path to clean POSIX format (no leading ./, no backslashes, collapsed ..). */
export function normalizeRelPath(raw: string): string {
  const parts = raw.replace(/\\/g, '/').split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') {
        out.pop();
      } else {
        out.push('..');
      }
    } else {
      out.push(part);
    }
  }
  return out.join('/');
}

/** POSIX dirname for relative paths (returns '' at root). */
export function dirnameRelPath(relPath: string): string {
  const norm = normalizeRelPath(relPath);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

/** Join POSIX relative path segments cleanly. */
export function joinRelPath(...segments: readonly string[]): string {
  return normalizeRelPath(segments.filter(Boolean).join('/'));
}

/** Pure in-memory TileFS for unit tests and browser scratch workflows. */
export class MemoryTileFS implements TileFS {
  private readonly files = new Map<string, Uint8Array>();

  constructor(initial?: Record<string, Uint8Array | string>) {
    if (initial) {
      for (const [k, v] of Object.entries(initial)) {
        this.files.set(normalizeRelPath(k), typeof v === 'string' ? encodeUtf8(v) : new Uint8Array(v));
      }
    }
  }

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    const buf = this.files.get(normalizeRelPath(relPath));
    return buf ? new Uint8Array(buf) : null;
  }

  async readTextWithEncoding(relPath: string): Promise<DecodedText | null> {
    const buf = this.files.get(normalizeRelPath(relPath));
    return buf ? decodeTextAuto(buf) : null;
  }

  async readText(relPath: string): Promise<string | null> {
    const decoded = await this.readTextWithEncoding(relPath);
    return decoded ? decoded.text : null;
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    this.files.set(normalizeRelPath(relPath), new Uint8Array(data));
  }

  async writeText(relPath: string, text: string): Promise<void> {
    this.files.set(normalizeRelPath(relPath), encodeUtf8(text));
  }

  async exists(relPath: string): Promise<boolean> {
    return this.files.has(normalizeRelPath(relPath));
  }

  listPaths(): string[] {
    return Array.from(this.files.keys()).sort();
  }
}
