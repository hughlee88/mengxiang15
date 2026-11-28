import type { StorageAdapter, StoredObject } from "./types";

/**
 * S3-compatible adapter for Naver Cloud Object Storage (endpoint https://kr.object.ncloudstorage.com,
 * region kr-standard). STUB — implemented at deploy time (W5). Keep private buckets; serve through
 * /api/media/[id] (or short-lived presigned URLs) so non-public media keep their auth checks.
 */
export class S3CompatibleStorage implements StorageAdapter {
  readonly driver = "s3" as const;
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
