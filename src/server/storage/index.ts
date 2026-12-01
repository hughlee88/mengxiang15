import { LocalDiskStorage } from "./local";
import { S3CompatibleStorage } from "./s3";
import type { StorageAdapter } from "./types";

export type { PresignedPut, StorageAdapter, StoredObject } from "./types";
export { LocalDiskStorage } from "./local";

let instance: StorageAdapter | null = null;

export function getStorage(): StorageAdapter {
  if (instance) return instance;
  const driver = process.env.STORAGE_DRIVER ?? "local";
  if (driver === "s3") {
    instance = new S3CompatibleStorage({
      endpoint: process.env.S3_ENDPOINT ?? "",
      region: process.env.S3_REGION ?? "",
      bucket: process.env.S3_BUCKET ?? "",
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
    });
  } else {
    instance = new LocalDiskStorage(process.env.STORAGE_DIR ?? "./storage");
  }
  return instance;
}
