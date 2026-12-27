import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  decodeTextAuto,
  normalizeRelPath,
  type DecodedText,
  type TileAbortSignal,
  type TileFS,
} from '@s3m-transform/core';

/**
 * Native Node/Bun filesystem TileFS with atomic writes (.tmp + rename)
 * and automatic UTF-8 / GB18030 text decoding.
 */
export class NodeTileFS implements TileFS {
  readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolveSafe(relPath: string): string {
    const norm = normalizeRelPath(relPath);
    const full = path.resolve(this.rootDir, norm);
    const rel = path.relative(this.rootDir, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Path escapes TileFS root: ${relPath}`);
    }
    return full;
  }

  async readBytes(relPath: string, signal?: TileAbortSignal): Promise<Uint8Array | null> {
    if (signal?.aborted) return null;
    const full = this.resolveSafe(relPath);
    try {
      const buf = await readFile(full);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === 'ENOENT' || code === 'EISDIR') return null;
      throw err;
    }
  }

  async readTextWithEncoding(relPath: string, signal?: TileAbortSignal): Promise<DecodedText | null> {
    const bytes = await this.readBytes(relPath, signal);
    return bytes ? decodeTextAuto(bytes) : null;
  }

  async readText(relPath: string, signal?: TileAbortSignal): Promise<string | null> {
    const res = await this.readTextWithEncoding(relPath, signal);
    return res ? res.text : null;
  }

  async writeBytes(relPath: string, data: Uint8Array): Promise<void> {
    const full = this.resolveSafe(relPath);
    await mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.tmp.${process.pid}.${Date.now()}`;
    await writeFile(tmp, data);
    await rename(tmp, full);
  }

  async writeText(relPath: string, text: string): Promise<void> {
    const full = this.resolveSafe(relPath);
    await mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.tmp.${process.pid}.${Date.now()}`;
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, full);
  }

  async exists(relPath: string): Promise<boolean> {
    try {
      await access(this.resolveSafe(relPath));
      return true;
    } catch {
      return false;
    }
  }
}
