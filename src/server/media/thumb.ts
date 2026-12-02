import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** technical bounds of photo thumbnails */
export const THUMB = { MAX_WIDTH: 480, TIMEOUT_MS: 20_000, JPEG_QUALITY: 5 } as const;

/**
 * Small JPEG thumbnail of a photo via ffmpeg (already required for video processing). Returns null when ffmpeg is
 * unavailable or fails — callers then serve the original.
 */
export async function makePhotoThumb(buf: Uint8Array, ext: string, maxWidth: number = THUMB.MAX_WIDTH): Promise<Uint8Array | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m15thumb-"));
  const src = path.join(dir, "in." + ext.replace(/[^a-z0-9]/gi, ""));
  const out = path.join(dir, "out.jpg");
  try {
    await writeFile(src, buf);
    const ok = await new Promise<boolean>((resolve) =>
      execFile(
        /*turbopackIgnore: true*/ process.env.FFMPEG_PATH ?? "ffmpeg",
        ["-v", "error", "-y", "-i", src, "-vf", `scale='min(${maxWidth},iw)':-2`, "-frames:v", "1", "-q:v", String(THUMB.JPEG_QUALITY), out],
        { timeout: THUMB.TIMEOUT_MS },
        (err) => resolve(!err),
      ),
    );
    if (!ok) return null;
    return new Uint8Array(await readFile(out));
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
