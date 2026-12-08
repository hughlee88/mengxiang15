/**
 * 정산 검증(QR 매장 귀속) — no DB. proxy.ts QR scan capture + static check that attribution / scan / reminder code paths
 * take their business numbers (scan dedupe 30분, 체류 28일, 재알림 15분) from settings, not literals.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const recorded: Record<string, unknown>[] = [];
vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, after: (fn: () => unknown) => void fn() };
});
vi.mock("@/server/tracking/scan", async (orig) => {
  const m = await orig<typeof import("@/server/tracking/scan")>();
  return { ...m, recordScanSafe: async (i: Record<string, unknown>) => void recorded.push(i) };
});

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 MicroMessenger/8.0.47";
const VID = "v" + "a".repeat(32);

describe("proxy: QR 스캔 기록", () => {
  beforeEach(() => void recorded.splice(0));
  const run = async (url: string, init: { ua?: string; cookie?: string; headers?: Record<string, string>; method?: string } = {}) => {
    const { proxy } = await import("@/proxy");
    const headers: Record<string, string> = { "user-agent": init.ua ?? UA, "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200)}`, ...(init.headers ?? {}) };
    if (init.cookie) headers.cookie = init.cookie;
    return proxy(new NextRequest(url, { headers, method: init.method ?? "GET" }));
  };

  it("?s=코드 → s 없는 주소로 307, 방문자 쿠키 발급, 스캔 기록(코드·방문자·세션)", async () => {
    const res = await run("https://m.test/zh-CN/rent?s=S0001&x=1", { cookie: "m15_session=tok123" });
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/zh-CN/rent");
    expect(loc.searchParams.has("s")).toBe(false);
    expect(loc.searchParams.get("x")).toBe("1");
    const vid = res.cookies.get("m15_vid")?.value;
    expect(vid).toMatch(/^v[0-9a-f]{32}$/);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ code: "S0001", visitorId: vid, sessionToken: "tok123" });
  });

  it("기존 방문자 쿠키 유지, 루트 /?s= → /zh-CN", async () => {
    const res = await run("https://m.test/?s=S0002", { cookie: `m15_vid=${VID}` });
    expect(new URL(res.headers.get("location")!).pathname).toBe("/zh-CN");
    expect(res.cookies.get("m15_vid")).toBeUndefined();
    expect(recorded[0]).toMatchObject({ code: "S0002", visitorId: VID });
  });

  it("봇·프리페치·링크 미리보기는 기록하지 않음 (리디렉트는 함)", async () => {
    await run("https://m.test/zh-CN?s=S0001", { ua: "Mozilla/5.0 (compatible; Googlebot/2.1)" });
    await run("https://m.test/zh-CN?s=S0001", { headers: { purpose: "prefetch" } });
    await run("https://m.test/zh-CN?s=S0001", { headers: { "next-router-prefetch": "1" } });
    await run("https://m.test/zh-CN?s=S0001", { ua: "" });
    const r = await run("https://m.test/zh-CN?s=", {});
    expect(r.status).toBe(307);
    expect(recorded).toHaveLength(0);
  });
});

describe("proxy: 영어 제거 — 예전 /en 주소는 /zh-CN 으로", () => {
  beforeEach(() => void recorded.splice(0));
  const run = async (url: string, headers: Record<string, string> = {}) => {
    const { proxy } = await import("@/proxy");
    return proxy(new NextRequest(url, { headers: { "user-agent": UA, ...headers } }));
  };

  it("legacyLocalePath: only the /en segment itself", async () => {
    const { legacyLocalePath } = await import("@/proxy");
    expect(legacyLocalePath("/en")).toBe("/zh-CN");
    expect(legacyLocalePath("/en/")).toBe("/zh-CN/");
    expect(legacyLocalePath("/en/listings/abc")).toBe("/zh-CN/listings/abc");
    expect(legacyLocalePath("/EN/rent")).toBe("/zh-CN/rent");
    expect(legacyLocalePath("/zh-CN/rent")).toBeNull();
    expect(legacyLocalePath("/ko")).toBeNull();
    expect(legacyLocalePath("/entry")).toBeNull();
    expect(legacyLocalePath("/admin/en")).toBeNull();
  });

  it("/en/... → 308 to the same path under /zh-CN, query kept; /en → /zh-CN", async () => {
    const res = await run("https://m.test/en/listings/L1?x=1&y=2");
    expect(res.status).toBe(308);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/zh-CN/listings/L1");
    expect(loc.search).toBe("?x=1&y=2");
    const root = await run("https://m.test/en");
    expect(root.status).toBe(308);
    expect(new URL(root.headers.get("location")!).pathname).toBe("/zh-CN");
    expect(recorded).toHaveLength(0);
  });

  it("an English QR link (/en?s=) → one 307 hop to /zh-CN without s, scan still recorded", async () => {
    const res = await run("https://m.test/en/rent?s=S0003");
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/zh-CN/rent");
    expect(loc.searchParams.has("s")).toBe(false);
    expect(recorded[0]).toMatchObject({ code: "S0003" });
  });

  it("/zh-CN and /ko pages pass through", async () => {
    expect((await run("https://m.test/zh-CN/rent")).status).toBe(200);
    expect((await run("https://m.test/ko")).status).toBe(200);
  });
});

describe("정적 검사: 귀속·스캔·재알림 코드에 업무 숫자(30분·28일·15분) 직접 사용 금지", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const files = [
    "src/server/tracking/scan.ts", "src/server/tracking/pageview.ts", "src/server/inquiries/rules.ts", "src/server/inquiries/service.ts",
    "src/server/notify/service.ts", "src/server/stores/stats.ts", "src/proxy.ts",
  ];
  const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  for (const f of files) {
    it(f, () => {
      const src = stripComments(readFileSync(path.join(root, f), "utf8"));
      // 15 / 28 / 30 as standalone numbers (zod string-length caps like .max(30) are not business values)
      const hits = [...src.matchAll(/(?<![\w.])(15|28|30)(?![\w])/g)].map((m) => src.slice(Math.max(0, m.index! - 30), m.index! + 10).replace(/\s+/g, " "));
      const real = hits.filter((h) => !/\.max\((15|28|30)$|\.max\((15|28|30)\)/.test(h) && !/梦想15/.test(h));
      expect(real).toEqual([]);
      expect(src).not.toMatch(/30\s*\*\s*60_?000|15\s*\*\s*60_?000|28\s*\*\s*86_?400_?000/);
    });
  }
});
