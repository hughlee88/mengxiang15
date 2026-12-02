import { spawn } from "node:child_process";
import os from "node:os";
import { MEDIA_PROCESS } from "../config";

/** ffmpeg / ffprobe / heif-convert binary is not installed (environment problem — not counted as a failed attempt). */
export class ToolMissingError extends Error {
  constructor(readonly tool: string) {
    super(`${tool} is not installed`);
    this.name = "ToolMissingError";
  }
}

/** Processing failure with a short machine code (stored in media.flag as `failed:<CODE>` once retries run out). */
export class MediaProcessError extends Error {
  constructor(
    readonly code: "PROBE_FAILED" | "VIDEO_TOO_LONG" | "TRANSCODE_FAILED" | "TIMEOUT" | "OUTPUT_INVALID" | "SOURCE_MISSING" | "DECODE_FAILED",
    message: string,
    /** permanent errors are not retried */
    readonly permanent = false,
  ) {
    super(message);
    this.name = "MediaProcessError";
  }
}

export const ffmpegBin = () => process.env.FFMPEG_PATH ?? "ffmpeg";
export const ffprobeBin = () => process.env.FFPROBE_PATH ?? "ffprobe";

/**
 * Runs a media tool without a shell (argument array). Lowers the child's CPU priority (MEDIA_PROCESS.NICE) so a
 * transcode on the shared container does not starve the web server. Resolves with stdout; rejects with
 * ToolMissingError (ENOENT), MediaProcessError TIMEOUT, or MediaProcessError TRANSCODE_FAILED (stderr tail).
 */
export function runTool(bin: string, args: string[], opts: { timeoutMs: number; tool?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(/*turbopackIgnore: true*/ bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      if (out.length < 4 * 1024 * 1024) out += d;
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      err = (err + d).slice(-MEDIA_PROCESS.STDERR_TAIL);
    });
    if (child.pid && MEDIA_PROCESS.NICE) {
      try {
        os.setPriority(child.pid, MEDIA_PROCESS.NICE);
      } catch {
        /* not permitted on this platform — run at normal priority */
      }
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, opts.timeoutMs);
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(e.code === "ENOENT" ? new ToolMissingError(opts.tool ?? bin) : e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new MediaProcessError("TIMEOUT", `${opts.tool ?? bin} timed out after ${opts.timeoutMs} ms`));
      if (code !== 0) return reject(new MediaProcessError("TRANSCODE_FAILED", `${opts.tool ?? bin} exit ${code}: ${err.trim()}`));
      resolve(out);
    });
  });
}
