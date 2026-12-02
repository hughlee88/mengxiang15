import type { NextRequest } from "next/server";
import { readJson } from "../http";

/** JSON body that may be omitted (empty body / no JSON content type → {}) */
export async function optionalJson(req: NextRequest): Promise<unknown> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) return {};
  const len = req.headers.get("content-length");
  if (len === "0") return {};
  return readJson(req);
}
