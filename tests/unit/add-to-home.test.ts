/** 添加到桌面: browser detection, web app manifest, proxy never redirecting the manifest / icons, zh + ko strings. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { detectInstallEnv } from "@/lib/install-env";
import manifest from "@/app/manifest";
import { A2HS_KEYS } from "@/components/customer/a2hs-keys";
import zh from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, after: () => undefined };
});

const UA = {
  iosSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  ipadOS: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  iosChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1",
  wechatIOS: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49(0x18003137) NetType/WIFI Language/zh_CN",
  wechatAndroid: "Mozilla/5.0 (Linux; Android 13; V2219A Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36 XWEB/1160065 MMWEBSDK/20231202 MMWEBID/2247 MicroMessenger/8.0.47.2560(0x28002F30) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64",
  huawei: "Mozilla/5.0 (Linux; Android 12; HarmonyOS; NOH-AN00; HMSCore 6.13.0.302) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.5735.196 HuaweiBrowser/15.0.4.312 Mobile Safari/537.36",
  miui: "Mozilla/5.0 (Linux; U; Android 13; zh-cn; 2211133C Build/TKQ1.220905.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.118 Mobile Safari/537.36 XiaoMi/MiuiBrowser/18.1.30920",
  qqBrowser: "Mozilla/5.0 (Linux; U; Android 13; zh-cn; PGT-AN10 Build/HONORPGT-AN10) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.86 MQQBrowser/14.6 Mobile Safari/537.36",
  qqApp: "Mozilla/5.0 (Linux; Android 13; PGT-AN10 Build/HONORPGT-AN10; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.86 MQQBrowser/6.2 TBS/046613 Mobile Safari/537.36 V1_AND_SQ_9.0.15_5216_YYB_D QQ/9.0.15.14970 NetType/WIFI",
  androidChrome: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  desktopChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  desktopMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
};

describe("detectInstallEnv", () => {
  it.each([
    ["iOS Safari", UA.iosSafari, 5, "ios-safari"],
    ["iPadOS Safari (Mac UA + touch)", UA.ipadOS, 5, "ios-safari"],
    ["iOS Chrome (CriOS)", UA.iosChrome, 5, "ios-other"],
    ["WeChat iOS", UA.wechatIOS, 5, "wechat"],
    ["WeChat Android", UA.wechatAndroid, 5, "wechat"],
    ["Huawei browser", UA.huawei, 5, "android"],
    ["MIUI browser", UA.miui, 5, "android"],
    ["QQ浏览器", UA.qqBrowser, 5, "android"],
    ["QQ app in-app browser", UA.qqApp, 5, "inapp"],
    ["Android Chrome", UA.androidChrome, 5, "android"],
    ["desktop Chrome", UA.desktopChrome, 0, "desktop"],
    ["desktop Mac Safari (no touch)", UA.desktopMac, 0, "desktop"],
  ] as const)("%s → %s", (_name, ua, maxTouchPoints, want) => {
    expect(detectInstallEnv({ ua, maxTouchPoints })).toBe(want);
  });

  it("standalone (opened from the home screen) wins over everything", () => {
    for (const ua of Object.values(UA)) expect(detectInstallEnv({ ua, maxTouchPoints: 5, standalone: true })).toBe("standalone");
  });
});

describe("manifest.webmanifest", () => {
  const m = manifest();
  it("installable: name, standalone, start_url in scope, 192 + 512 icons (any + maskable)", () => {
    expect(m).toMatchObject({ name: "梦想15分钟", short_name: "梦想15分钟", start_url: "/", scope: "/", display: "standalone" });
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    const icons = m.icons ?? [];
    for (const size of ["192x192", "512x512"]) {
      for (const purpose of ["any", "maskable"]) expect(icons.some((i) => i.sizes === size && i.purpose === purpose)).toBe(true);
    }
  });
  it("every icon (and the apple-touch-icon) exists in public/ as a PNG of the declared size", () => {
    const files = [...(m.icons ?? []).map((i) => [i.src, i.sizes] as const), ["/icons/apple-touch-icon.png", "180x180"] as const];
    for (const [src, sizes] of files) {
      const file = path.join(process.cwd(), "public", src);
      expect(existsSync(file), src).toBe(true);
      const buf = readFileSync(file);
      expect(buf.subarray(1, 4).toString()).toBe("PNG");
      expect(`${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`).toBe(sizes);
    }
  });
});

describe("proxy and the home-screen files", () => {
  it("matcher skips the manifest and icons (never redirected to /zh-CN/...), still runs on pages", async () => {
    const { config } = await import("@/proxy");
    for (const url of ["/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-maskable-512.png", "/icons/apple-touch-icon.png", "/icons/favicon-32.png"]) {
      expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(false);
    }
    for (const url of ["/", "/zh-CN", "/ko/shop"]) expect(unstable_doesMiddlewareMatch({ config, url }), url).toBe(true);
  });

  it('"/" (start_url) → /zh-CN by default, /ko when the m15_lang cookie says ko', async () => {
    const { proxy } = await import("@/proxy");
    const go = (cookie?: string) =>
      new URL(proxy(new NextRequest("https://m.test/", { headers: cookie ? { cookie } : {} })).headers.get("location")!).pathname;
    expect(go()).toBe("/zh-CN");
    expect(go("m15_lang=zh-CN")).toBe("/zh-CN");
    expect(go("m15_lang=ko")).toBe("/ko");
    expect(go("m15_lang=en")).toBe("/zh-CN");
  });
});

describe("添加到桌面 strings", () => {
  it("every key exists, non-empty, in zh-CN and ko", () => {
    for (const k of A2HS_KEYS) {
      expect((zh as Record<string, string>)[k], k).toBeTruthy();
      expect((ko as Record<string, string>)[k], k).toBeTruthy();
    }
    expect(zh["a2hs.button"]).toBe("添加到桌面");
    expect(ko["a2hs.button"]).toBe("홈 화면에 추가");
  });
  it("WeChat help never claims WeChat itself can add to the home screen", () => {
    expect(zh["a2hs.wechat.note"]).toContain("不能直接添加");
    expect(zh["a2hs.wechat.2android"]).toContain("在浏览器打开");
  });
});
