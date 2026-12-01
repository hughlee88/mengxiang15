import type { PresignedPut, StorageAdapter, StoredObject } from "./types";

/**
 * S3-compatible adapter for Naver Cloud Object Storage (endpoint https://kr.object.ncloudstorage.com,
 * region kr-standard). STUB — implemented at deploy time (W5). Keep private buckets; serve through
 * /api/media/[id] (or short-lived presigned URLs) so non-public media keep their auth checks.
 *
 * W5 plan for raw uploads (자료 올리기): implement presignPut() (SigV4 presigned PUT, Content-Type + Content-Length
 * range signed) and set supportsDirectUpload = true → POST /api/listings/:id/raw/upload-url answers mode "direct"
 * and the browser PUTs straight to the bucket; the server then verifies magic bytes with a ranged GET on
 * "complete". putStream() = multipart upload (5 MiB parts) for the proxy path.
 */
export class S3CompatibleStorage implements StorageAdapter {
  readonly driver = "s3" as const;
  readonly supportsDirectUpload = false;
  constructor(
    readonly cfg: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string },
  ) {}
  private ni(): never {
    throw new Error("S3CompatibleStorage is not implemented yet (W5: Naver Cloud Object Storage)");
  }
  async put(_key: string, _data: Uint8Array, _contentType: string): Promise<void> {
    void _key; void _data; void _contentType;
    this.ni();
  }
  async putStream(_key: string, _body: ReadableStream<Uint8Array>, _contentType: string): Promise<{ size: number }> {
    void _key; void _contentType;
    await _body.cancel().catch(() => {});
    this.ni();
  }
  async presignPut(_key: string, _opts: { contentType: string; maxBytes: number; expiresInSec: number }): Promise<PresignedPut> {
    void _key; void _opts;
    this.ni();
  }
  async get(_key: string, _range?: { start: number; end?: number }): Promise<StoredObject | null> {
    void _key; void _range;
    this.ni();
  }
  async stat(_key: string): Promise<{ size: number } | null> {
    void _key;
    this.ni();
  }
  async delete(_key: string): Promise<void> {
    void _key;
    this.ni();
  }
}
