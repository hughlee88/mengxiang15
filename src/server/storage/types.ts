export interface StoredObject {
  stream: ReadableStream<Uint8Array>;
  size: number;
  /** byte range actually returned (inclusive), when a range was requested */
  range?: { start: number; end: number };
}

/** Object storage abstraction. Keys are relative, '/'-separated, [A-Za-z0-9._-] segments only. */
export interface StorageAdapter {
  readonly driver: "local" | "s3";
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  get(key: string, range?: { start: number; end?: number }): Promise<StoredObject | null>;
  stat(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
}

const SEG = /^[A-Za-z0-9._-]+$/;

export function assertSafeKey(key: string): void {
  const parts = key.split("/");
  if (!key || key.length > 300 || parts.some((p) => !SEG.test(p) || p === "." || p === "..")) {
    throw new Error("invalid storage key");
  }
}
