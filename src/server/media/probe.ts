import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UPLOAD } from "../config";

export interface ProbeResult {
  durationSec: number | null; // float seconds as reported by ffprobe
  width: number | null;
  height: number | null;
}

/** Runs ffprobe on a file. Returns null when ffprobe is unavailable or fails. */
export function probeFile(file: string): Promise<ProbeResult | null> {
  return new Promise((resolve) => {
    execFile(
      /*turbopackIgnore: true*/ process.env.FFPROBE_PATH ?? "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { timeout: UPLOAD.FFPROBE_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          const j = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[] };
          const v = j.streams?.find((s) => s.codec_type === "video");
          const d = Number(j.format?.duration ?? v?.duration);
          resolve({ durationSec: Number.isFinite(d) ? d : null, width: v?.width ?? null, height: v?.height ?? null });
        } catch {
          resolve(null);
        }
      },
    );
  });
}

export async function probeBuffer(buf: Uint8Array, ext: string): Promise<ProbeResult | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m15probe-"));
  const f = path.join(dir, "in." + ext);
  try {
    await writeFile(f, buf);
    return await probeFile(f);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
