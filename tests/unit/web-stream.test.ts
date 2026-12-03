/** storage/local.ts downloads: a client abort must not crash the process ("Controller is already closed"). */
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { nodeReadableToWeb } from "@/server/storage/web-stream";

function source(chunks: number, size = 1024) {
  let i = 0;
  return new Readable({
    read() {
      if (i++ < chunks) this.push(Buffer.alloc(size, i));
      else this.push(null);
    },
  });
}

describe("nodeReadableToWeb", () => {
  it("streams every byte and closes", async () => {
    const web = nodeReadableToWeb(source(10));
    let n = 0;
    for await (const c of web as unknown as AsyncIterable<Uint8Array>) n += c.byteLength;
    expect(n).toBe(10 * 1024);
  });

  it("client abort (cancel) destroys the file stream; later data never throws", async () => {
    const node = source(10_000);
    const errors: unknown[] = [];
    const onUncaught = (e: unknown) => errors.push(e);
    process.on("uncaughtException", onUncaught);
    try {
      const web = nodeReadableToWeb(node);
      const reader = web.getReader();
      await reader.read();
      await reader.cancel("client went away");
      expect(node.destroyed).toBe(true);
      // a chunk arriving after the abort is ignored
      node.emit("data", Buffer.from("late"));
      node.emit("end");
      await new Promise((r) => setTimeout(r, 20));
      expect(errors).toEqual([]);
    } finally {
      process.off("uncaughtException", onUncaught);
    }
  });

  it("an error from the file stream errors the web stream (no unhandled error)", async () => {
    const node = new Readable({ read() {} });
    const web = nodeReadableToWeb(node);
    const reader = web.getReader();
    node.destroy(new Error("disk gone"));
    await expect(reader.read()).rejects.toThrow("disk gone");
  });
});
