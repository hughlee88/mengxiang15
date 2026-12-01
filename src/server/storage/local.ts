import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { assertSafeKey, type StorageAdapter, type StoredObject } from "./types";

/** Files under STORAGE_DIR (default ./storage, gitignored). Served only through /api/media/[id] with auth checks. */
export class LocalDiskStorage implements StorageAdapter {
  readonly driver = "local" as const;
  readonly supportsDirectUpload = false;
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

  async putStream(key: string, body: ReadableStream<Uint8Array>, _contentType: string): Promise<{ size: number }> {
    void _contentType;
    const p = this.resolve(key);
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await pipeline(Readable.fromWeb(body as unknown as NodeWebReadableStream<Uint8Array>), createWriteStream(tmp, { flags: "wx" }));
      await rename(tmp, p);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    return { size: (await stat(p)).size };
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
