import { createReadStream } from "node:fs";
import { mkdir, rm, stat, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { assertSafeKey, type StorageAdapter, type StoredObject } from "./types";

/** Files under STORAGE_DIR (default ./storage, gitignored). Served only through /api/media/[id] with auth checks. */
export class LocalDiskStorage implements StorageAdapter {
  readonly driver = "local" as const;
  private root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private resolve(key: string): string {
    assertSafeKey(key);
    const p = path.resolve(this.root, key);
    if (!p.startsWith(this.root + path.sep)) throw new Error("invalid storage key");
    return p;
  }

  async put(key: string, data: Uint8Array): Promise<void> {
    const p = this.resolve(key);
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, p);
  }

  async stat(key: string) {
    try {
      const s = await stat(this.resolve(key));
      return s.isFile() ? { size: s.size } : null;
    } catch {
      return null;
    }
  }

  async get(key: string, range?: { start: number; end?: number }): Promise<StoredObject | null> {
    const s = await this.stat(key);
    if (!s) return null;
    const p = this.resolve(key);
    if (range) {
      const end = Math.min(range.end ?? s.size - 1, s.size - 1);
      const node = createReadStream(p, { start: range.start, end });
      return { stream: Readable.toWeb(node) as ReadableStream<Uint8Array>, size: s.size, range: { start: range.start, end } };
    }
    return { stream: Readable.toWeb(createReadStream(p)) as ReadableStream<Uint8Array>, size: s.size };
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolve(key), { force: true });
  }
}
