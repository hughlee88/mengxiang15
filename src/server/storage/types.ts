export interface StoredObject {
  stream: ReadableStream<Uint8Array>;
  size: number;
  /** byte range actually returned (inclusive), when a range was requested */
  range?: { start: number; end: number };
}

/**
 * Presigned direct-upload target (browser → object storage, bypassing the app server). Used by
 * POST /api/listings/:id/raw/upload-url in "direct" mode once the S3-compatible adapter (NCP Object Storage) is live.
 */
export interface PresignedPut {
  url: string;
  method: "PUT";
  /** headers the browser must send unchanged (signed) */
  headers: Record<string, string>;
  expiresAt: string;
}

/** Object storage abstraction. Keys are relative, '/'-separated, [A-Za-z0-9._-] segments only. */
export interface StorageAdapter {
  readonly driver: "local" | "s3";
  /** true when presignPut() is implemented (browser uploads straight to the bucket) */
  readonly supportsDirectUpload: boolean;
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  /**
   * Streams `body` to `key` without buffering it in memory. The object only becomes visible when the stream
   * completed successfully (temp file + rename / multipart complete); on error nothing is left behind and the
   * stream's error is rethrown. Returns the stored size.
   */
  putStream(key: string, body: ReadableStream<Uint8Array>, contentType: string): Promise<{ size: number }>;
  get(key: string, range?: { start: number; end?: number }): Promise<StoredObject | null>;
  stat(key: string): Promise<{ size: number } | null>;
  delete(key: string): Promise<void>;
  /** presigned PUT for direct browser upload (only when supportsDirectUpload) */
  presignPut?(key: string, opts: { contentType: string; maxBytes: number; expiresInSec: number }): Promise<PresignedPut>;
}

const SEG = /^[A-Za-z0-9._-]+$/;

export function assertSafeKey(key: string): void {
  const parts = key.split("/");
  if (!key || key.length > 300 || parts.some((p) => !SEG.test(p) || p === "." || p === "..")) {
    throw new Error("invalid storage key");
  }
}
