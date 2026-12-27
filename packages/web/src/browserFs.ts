import { unzipSync, unzlibSync, zipSync, type Zippable } from 'fflate';
import {
  decodeTextAuto,
  encodeUtf8,
  normalizeRelPath,
  type DecodedText,
  type TileAbortSignal,
  type TileFS,
} from '@s3m-transform/core';

export { unzipSync, unzlibSync };

export interface FileBlobLike {
  readonly name?: string;
  readonly relativePath?: string;
  readonly webkitRelativePath?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface FsWritableLike {
  write(data: Uint8Array | ArrayBuffer): Promise<void>;
  close(): Promise<void>;
}

export interface FsFileHandleLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<FileBlobLike>;
  createWritable?(): Promise<FsWritableLike>;
}

export interface FsDirHandleLike {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FsDirHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandleLike>;
  entries(): AsyncIterable<readonly [string, FsDirHandleLike | FsFileHandleLike]>;
}

/**
 * Read-only TileFS backed by browser `<input webkitdirectory>` or drag-and-drop File entries.
 * Automatically strips a common top-level folder prefix (e.g. `CBD/cbd.scp` -> `cbd.scp`).
 */
export class FileListTileFS implements TileFS {
  private readonly files = new Map<string, FileBlobLike>();
  private readonly lowerMap = new Map<string, string>();
  public readonly rootName: string;

  constructor(entries: readonly FileBlobLike[], rootName = 'local-dataset') {
    const rawPaths = entries.map((f) =>
      normalizeRelPath(f.relativePath || f.webkitRelativePath || f.name || ''),
    );
    const firstSegments = new Set(
      rawPaths
        .map((p) => (p.includes('/') ? p.split('/')[0]! : ''))
        .filter((s) => s.length > 0),
    );
    const stripPrefix =
      firstSegments.size === 1 && rawPaths.every((p) => p.includes('/'))
        ? `${[...firstSegments][0]}/`
        : '';

    this.rootName = stripPrefix ? stripPrefix.slice(0, -1) : rootName;

    for (let i = 0; i < entries.length; i++) {
      const raw = rawPaths[i]!;
      const rel = stripPrefix && raw.startsWith(stripPrefix) ? raw.slice(stripPrefix.length) : raw;
      const key = normalizeRelPath(rel);
      if (!key) continue;
      this.files.set(key, entries[i]!);
      this.lowerMap.set(key.toLowerCase(), key);
    }
  }

  get fileCount(): number {
    return this.files.size;
  }

  findEntryScp(): string | null {
    const candidates = [...this.files.keys()].filter(
      (k) => /\.(scp|json)$/i.test(k) || /(^|\/)config$/i.test(k),
    );
    const scp = candidates.find((k) => /\.scp$/i.test(k));
    if (scp) return scp;
    const cfg = candidates.find((k) => /(^|\/)config$/i.test(k));
    if (cfg) return cfg;
    return candidates[0] ?? null;
  }

  private resolveKey(relPath: string): string | undefined {
    const norm = normalizeRelPath(relPath);
    if (this.files.has(norm)) return norm;
    return this.lowerMap.get(norm.toLowerCase());
  }

  async exists(relPath: string): Promise<boolean> {
    return this.resolveKey(relPath) !== undefined;
  }

  async readBytes(relPath: string, signal?: TileAbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) throw new Error('Aborted');
    const key = this.resolveKey(relPath);
    if (!key) return null;
    const file = this.files.get(key)!;
    return new Uint8Array(await file.arrayBuffer());
  }

  async readTextWithEncoding(relPath: string, signal?: TileAbortSignal): Promise<DecodedText | null> {
    const bytes = await this.readBytes(relPath, signal);
    if (!bytes) return null;
    return decodeTextAuto(bytes);
  }

  async readText(relPath: string, signal?: TileAbortSignal): Promise<string | null> {
    const res = await this.readTextWithEncoding(relPath, signal);
    return res ? res.text : null;
  }

  async writeBytes(_relPath: string, _data: Uint8Array): Promise<void> {
    throw new Error('FileListTileFS is read-only.');
  }

  async writeText(_relPath: string, _text: string): Promise<void> {
    throw new Error('FileListTileFS is read-only.');
  }

  list(dirPath = ''): string[] {
    const prefix = normalizeRelPath(dirPath);
    const results: string[] = [];
    for (const k of this.files.keys()) {
      if (!prefix || k === prefix || k.startsWith(`${prefix}/`)) {
        results.push(k);
      }
    }
    return results.sort();
  }
}

/**
 * Streaming read/write TileFS backed by the Chromium File System Access API (`FileSystemDirectoryHandle`).
 */
export class DirectoryHandleTileFS implements TileFS {
  constructor(private readonly root: FsDirHandleLike) {}

  get rootName(): string {
    return this.root.name;
  }

  private async resolveDir(segments: readonly string[], create: boolean): Promise<FsDirHandleLike> {
    let curr = this.root;
    for (const seg of segments) {
      if (!seg) continue;
      curr = await curr.getDirectoryHandle(seg, { create });
    }
    return curr;
  }

  async exists(relPath: string): Promise<boolean> {
    const norm = normalizeRelPath(relPath);
    if (!norm) return true;
    const parts = norm.split('/');
    const fileName = parts.pop()!;
    try {
      const dir = await this.resolveDir(parts, false);
      await dir.getFileHandle(fileName, { create: false });
      return true;
    } catch {
      return false;
    }
  }

  async readBytes(relPath: string, signal?: TileAbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) throw new Error('Aborted');
    const norm = normalizeRelPath(relPath);
    const parts = norm.split('/');
    const fileName = parts.pop();
    if (!fileName) return null;
    try {
      const dir = await this.resolveDir(parts, false);
      const handle = await dir.getFileHandle(fileName, { create: false });
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }

  async readTextWithEncoding(relPath: string, signal?: TileAbortSignal): Promise<DecodedText | null> {
    const bytes = await this.readBytes(relPath, signal);
    if (!bytes) return null;
    return decodeTextAuto(bytes);
  }

  async readText(relPath: string, signal?: TileAbortSignal): Promise<string | null> {
    const res = await this.readTextWithEncoding(relPath, signal);
    return res ? res.text : null;
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    const norm = normalizeRelPath(relPath);
    const parts = norm.split('/');
    const fileName = parts.pop();
    if (!fileName) throw new Error(`Invalid output path: ${relPath}`);
    const dir = await this.resolveDir(parts, true);
    const handle = await dir.getFileHandle(fileName, { create: true });
    if (!handle.createWritable) {
      throw new Error('FileSystemFileHandle.createWritable is not available in this browser.');
    }
    const writable = await handle.createWritable();
    await writable.write(data);
    await writable.close();
  }

  async writeText(relPath: string, text: string): Promise<void> {
    await this.writeBytes(relPath, encodeUtf8(text));
  }

  async list(dirPath = ''): Promise<string[]> {
    const norm = normalizeRelPath(dirPath);
    const startDir = norm ? await this.resolveDir(norm.split('/'), false) : this.root;
    const out: string[] = [];
    const walk = async (dir: FsDirHandleLike, prefix: string): Promise<void> => {
      for await (const [name, entry] of dir.entries()) {
        const full = prefix ? `${prefix}/${name}` : name;
        if (entry.kind === 'directory') {
          await walk(entry, full);
        } else {
          out.push(full);
        }
      }
    };
    await walk(startDir, norm);
    return out.sort();
  }

  async findEntryScp(): Promise<string | null> {
    const all = await this.list();
    const scp = all.find((k) => /\.scp$/i.test(k));
    if (scp) return scp;
    const cfg = all.find((k) => /(^|\/)config$/i.test(k));
    return cfg ?? null;
  }
}

/**
 * In-memory TileFS that packages all written outputs into a single standard ZIP archive via `fflate`
 * for instant offline browser download without any backend.
 */
export class ZipWriteTileFS implements TileFS {
  private readonly files = new Map<string, Uint8Array>();

  async exists(relPath: string): Promise<boolean> {
    return this.files.has(normalizeRelPath(relPath));
  }

  async readBytes(relPath: string): Promise<Uint8Array | null> {
    return this.files.get(normalizeRelPath(relPath)) ?? null;
  }

  async readTextWithEncoding(relPath: string): Promise<DecodedText | null> {
    const data = await this.readBytes(relPath);
    return data ? decodeTextAuto(data) : null;
  }

  async readText(relPath: string): Promise<string | null> {
    const res = await this.readTextWithEncoding(relPath);
    return res ? res.text : null;
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    this.files.set(normalizeRelPath(relPath), new Uint8Array(data));
  }

  async writeText(relPath: string, text: string): Promise<void> {
    await this.writeBytes(relPath, encodeUtf8(text));
  }

  list(dirPath = ''): string[] {
    const prefix = normalizeRelPath(dirPath);
    const out: string[] = [];
    for (const k of this.files.keys()) {
      if (!prefix || k === prefix || k.startsWith(`${prefix}/`)) out.push(k);
    }
    return out.sort();
  }

  getAllFiles(): ReadonlyMap<string, Uint8Array> {
    return this.files;
  }

  finalize(): Uint8Array {
    const tree: Zippable = {};
    for (const [k, v] of this.files) {
      tree[k] = [v, { level: 0 }];
    }
    return zipSync(tree);
  }
}
