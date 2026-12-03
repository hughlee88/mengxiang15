import type { Readable } from "node:stream";

/**
 * Node Readable → web ReadableStream for HTTP responses (media / raw file downloads, video Range requests).
 *
 * Replaces stream.Readable.toWeb, whose adapter keeps pushing chunks after the response consumer went away: when a
 * client aborts (video seek, closed tab), the next enqueue throws "Invalid state: Controller is already closed" from
 * an event listener → uncaughtException. Here every controller call is guarded, back-pressure pauses the file
 * stream, and cancel() (client abort) destroys the file stream so the descriptor is released at once.
 */
export function nodeReadableToWeb(node: Readable, highWaterMarkChunks = 4): ReadableStream<Uint8Array> {
  let done = false;
  const finish = () => {
    done = true;
    node.removeAllListeners("data");
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        node.on("data", (chunk: Buffer | string) => {
          if (done) return;
          const bytes = typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          try {
            controller.enqueue(bytes);
          } catch {
            // consumer is gone (controller closed / errored) → stop reading
            finish();
            node.destroy();
            return;
          }
          if ((controller.desiredSize ?? 0) <= 0) node.pause();
        });
        node.once("end", () => {
          if (done) return;
          finish();
          try {
            controller.close();
          } catch {
            // already closed by a cancel
          }
        });
        node.on("error", (err) => {
          if (done) return;
          finish();
          try {
            controller.error(err);
          } catch {
            // already closed
          }
        });
      },
      pull() {
        if (!done && node.isPaused()) node.resume();
      },
      cancel() {
        finish();
        node.destroy();
      },
    },
    { highWaterMark: highWaterMarkChunks },
  );
}
