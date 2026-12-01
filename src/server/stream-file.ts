import type { NextRequest } from "next/server";
import { notFound } from "./errors";
import { getStorage } from "./storage";

/** Streams a stored object with HTTP Range support (206 / 416). */
export async function streamStoredObject(req: NextRequest, key: string, headersInit: Record<string, string>): Promise<Response> {
  const storage = getStorage();
  const st = await storage.stat(key);
  if (!st) throw notFound();
  const headers = new Headers({ "accept-ranges": "bytes", "x-content-type-options": "nosniff", ...headersInit });
  const range = req.headers.get("range");
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start: number, end: number;
    if (m[1]) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    } else {
      start = Math.max(st.size - Number(m[2]), 0);
      end = st.size - 1;
    }
    if (start >= st.size || start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${st.size}` } });
    const obj = await storage.get(key, { start, end });
    if (!obj) throw notFound();
    headers.set("content-range", `bytes ${start}-${end}/${st.size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(obj.stream, { status: 206, headers });
  }
  const obj = await storage.get(key);
  if (!obj) throw notFound();
  headers.set("content-length", String(obj.size));
  return new Response(obj.stream, { status: 200, headers });
}
