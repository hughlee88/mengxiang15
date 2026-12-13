/**
 * W2 pure rules: attribution decision, stay / people checks, status transitions, notification templates (code ↔ docs),
 * QR PNG / PDF generation, tracking helpers, defect note language pick, store code format.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { allowedTransitions, canRecordFirstContact, checkPeople, checkStay, checkTransition, decideAttribution, maskWechat, stayDaysOf, STATUS_TRANSITIONS, STORE_CHOICE_RECENT } from "@/server/inquiries/rules";
import { fill, formatKst, render, TEMPLATE_CODES, TEMPLATES } from "@/server/notify/templates";
import { backoffMs, emailAddress, kakaoAddress } from "@/server/notify/service";
import { clampQrSize, qrCardsPdf, qrPng, storeQrTarget } from "@/server/qr/render";
import { _resetFontCache, extractTtcFace } from "@/server/qr/font";
import { isBotUserAgent, isPrefetch } from "@/server/tracking/bots";
import { cleanPath, cleanReferrer } from "@/server/tracking/pageview";
import { isVisitorId, newVisitorId } from "@/server/tracking/scan";
import { defectNoteFor } from "@/server/listings/serialize";
import { formatStoreCode, normalizeStoreCode } from "@/server/stores/code";
import { parsePeriod } from "@/server/stores/stats";
import { SETTING_KEYS, parseSettingValue } from "@/server/settings";
import { can, ROLE_PERMISSIONS, type Role } from "@/server/rbac/permissions";
import { QR_CARD_COPY } from "@/lib/qr-copy";

describe("attribution decision (HANDOFF 4장 2번)", () => {
  it("0 stores → NONE; a chosen store is rejected", () => {
    expect(decideAttribution([], null)).toEqual({ ok: true, method: "NONE", storeId: null });
    expect(decideAttribution([], "s1")).toEqual({ ok: false, code: "STORE_CHOICE_INVALID" });
  });
  it("1 store → AUTO_SINGLE (same choice ok, other choice rejected)", () => {
    expect(decideAttribution(["s1"], undefined)).toEqual({ ok: true, method: "AUTO_SINGLE", storeId: "s1" });
    expect(decideAttribution(["s1"], "s1")).toEqual({ ok: true, method: "AUTO_SINGLE", storeId: "s1" });
    expect(decideAttribution(["s1"], "s2")).toEqual({ ok: false, code: "STORE_CHOICE_INVALID" });
  });
  it("≥2 stores → the customer must choose one of them (no default)", () => {
    expect(decideAttribution(["s2", "s1"], null)).toEqual({ ok: false, code: "STORE_CHOICE_REQUIRED" });
    expect(decideAttribution(["s2", "s1"], "s3")).toEqual({ ok: false, code: "STORE_CHOICE_INVALID" });
    expect(decideAttribution(["s2", "s1"], "s1")).toEqual({ ok: true, method: "CUSTOMER_CHOICE", storeId: "s1" });
  });
  it("记不清 (RECENT) → the most recently scanned store; with 0 / 1 stores it is the same as no choice", () => {
    expect(decideAttribution(["s2", "s1"], STORE_CHOICE_RECENT)).toEqual({ ok: true, method: "CUSTOMER_UNSURE", storeId: "s2" });
    expect(decideAttribution(["s1"], STORE_CHOICE_RECENT)).toEqual({ ok: true, method: "AUTO_SINGLE", storeId: "s1" });
    expect(decideAttribution([], STORE_CHOICE_RECENT)).toEqual({ ok: true, method: "NONE", storeId: null });
  });
});

describe("stay / people (HANDOFF 3.3) — numbers come from the setting and the listing", () => {
  it("stay days from days or months × setting", () => {
    expect(stayDaysOf({ stayDays: 40 }, 28)).toBe(40);
    expect(stayDaysOf({ stayMonths: 2 }, 28)).toBe(56);
    expect(stayDaysOf({ stayMonths: 2 }, 30)).toBe(60);
    expect(stayDaysOf({}, 28)).toBeNull();
  });
  it("stay < minMonths × daysPerMonth → STAY_TOO_SHORT", () => {
    expect(checkStay(55, 2, 28)).toEqual({ ok: false, code: "STAY_TOO_SHORT", minMonths: 2, minDays: 56 });
    expect(checkStay(56, 2, 28)).toEqual({ ok: true });
    expect(checkStay(56, 2, 30)).toEqual({ ok: false, code: "STAY_TOO_SHORT", minMonths: 2, minDays: 60 });
    expect(checkStay(1, null, 28)).toEqual({ ok: true });
    expect(checkStay(null, 3, 28)).toEqual({ ok: true });
  });
  it("people over the recommended max: flagged when extra people are allowed, rejected when not", () => {
    expect(checkPeople(2, 2, false)).toEqual({ ok: true, overPeople: false });
    expect(checkPeople(3, 2, true)).toEqual({ ok: true, overPeople: true });
    expect(checkPeople(3, 2, null)).toEqual({ ok: true, overPeople: true });
    expect(checkPeople(3, 2, false)).toEqual({ ok: false, code: "PEOPLE_OVER_LIMIT", maxPeople: 2 });
    expect(checkPeople(9, null, false)).toEqual({ ok: true, overPeople: false });
  });
});

describe("status transitions (신규 → 연락 → 계약 → 종료)", () => {
  it("interpreters only mark contacted; brokers also close; CONTRACTED manually only by ADMIN", () => {
    expect(checkTransition("INTERPRETER", "NEW", "CONTACTED")).toEqual({ ok: true });
    // 2026-12-10: the platform consultant makes the first contact — brokers never mark it, nor close an untouched inquiry
    expect(checkTransition("BROKER", "NEW", "CONTACTED")).toEqual({ ok: false, code: "TRANSITION_FORBIDDEN" });
    expect(checkTransition("BROKER", "NEW", "CLOSED")).toEqual({ ok: false, code: "TRANSITION_FORBIDDEN" });
    expect(allowedTransitions("BROKER", "NEW")).toEqual([]);
    expect(allowedTransitions("BROKER", "CONTACTED")).toEqual(["CLOSED"]);
    expect(canRecordFirstContact("BROKER")).toBe(false);
    for (const r of ["ADMIN", "INTERPRETER", "AGENCY"] as const) expect(canRecordFirstContact(r)).toBe(true);
    for (const r of ["STORE", "SELLER", "ADVERTISER", "CUSTOMER"] as const) expect(canRecordFirstContact(r)).toBe(false);
    expect(checkTransition("INTERPRETER", "CONTACTED", "CLOSED")).toEqual({ ok: false, code: "TRANSITION_FORBIDDEN" });
    expect(checkTransition("BROKER", "CONTACTED", "CLOSED")).toEqual({ ok: true });
    expect(checkTransition("BROKER", "CONTACTED", "CONTRACTED")).toEqual({ ok: false, code: "TRANSITION_FORBIDDEN" });
    expect(checkTransition("ADMIN", "CONTACTED", "CONTRACTED")).toEqual({ ok: true });
    expect(checkTransition("ADMIN", "CONTACTED", "NEW")).toEqual({ ok: false, code: "INVALID_TRANSITION" });
    for (const from of ["NEW", "CONTACTED", "CONTRACTED"] as const) expect(checkTransition("ADMIN", from, "CLOSED")).toEqual({ ok: true });
    expect(allowedTransitions("INTERPRETER", "NEW")).toEqual(["CONTACTED"]);
    expect(allowedTransitions("STORE", "NEW")).toEqual([]);
    // nobody but ADMIN can set CONTRACTED by hand
    for (const [k, roles] of Object.entries(STATUS_TRANSITIONS)) if (k.endsWith(">CONTRACTED")) expect(roles).toEqual(["ADMIN"]);
  });
  it("masks WeChat IDs in lists", () => {
    expect(maskWechat("wx_abcdef12")).toBe("wx******12");
    expect(maskWechat("ab")).toBe("a**");
  });
});

describe("notification templates ↔ docs/alimtalk-templates.md", () => {
  const doc = readFileSync(path.resolve(__dirname, "../../docs/alimtalk-templates.md"), "utf8");
  it("every Kakao text appears verbatim in the doc (SENS rejects texts that differ from the approved template)", () => {
    for (const code of TEMPLATE_CODES) {
      expect(doc).toContain(`## ${code}`);
      expect(doc).toContain(TEMPLATES[code].kakao);
    }
  });
  it("2026-12-10: brokers get an informational 문의 확인 without a contact deadline; admins keep the first-contact instruction", () => {
    expect(TEMPLATES.INQ_NEW_BROKER_V1.vars).not.toContain("응답기한분");
    expect(TEMPLATES.INQ_NEW_BROKER_V1.kakao).toContain("문의 확인");
    expect(TEMPLATES.INQ_NEW_BROKER_V1.kakao).toContain("플랫폼 상담원");
    expect(TEMPLATES.INQ_NEW_BROKER_V1.kakao).not.toMatch(/분 안에/);
    expect(TEMPLATES.INQ_NEW_V1.kakao).toContain("#{응답기한분}분 안에 고객에게 위챗으로 연락해 주세요.");
    expect(TEMPLATES.TRAVEL_RESULT_NEEDED_V1.vars).not.toContain("수수료");
  });
  it("texts use exactly the declared variables; no hardcoded minutes; no customer PII variables", () => {
    for (const code of TEMPLATE_CODES) {
      const t = TEMPLATES[code];
      const used = new Set([...`${t.kakao}\n${t.emailSubject}\n${t.emailText}`.matchAll(/#\{([^}]+)\}/g)].map((m) => m[1]));
      expect([...used].sort()).toEqual([...t.vars].sort());
      expect(t.vars.join(",")).not.toMatch(/위챗|이름|연락처|전화/);
      expect(t.kakao).not.toMatch(/\d+분/);
    }
  });
  it("render fills variables (missing → '-') and cuts long values", () => {
    const r = render("CONTRACT_REJECTED_V1", { 물건번호: "R-00001", 반려사유: "x".repeat(500), 링크: "https://a/b" });
    expect(r.kakaoText).toContain("R-00001");
    expect(r.kakaoText).not.toContain("#{");
    expect(r.kakaoText).toContain("x".repeat(200) + "\n");
    expect(fill("a #{b} c", {})).toBe("a - c");
    expect(formatKst(new Date("2026-12-02T05:05:00Z"))).toBe("2026-12-02 14:05");
  });
  it("addresses: Kakao needs a Korean mobile number, email a valid address", () => {
    expect(kakaoAddress("010-1234-5678")).toBe("01012345678");
    expect(kakaoAddress("+82 10 1234 5678")).toBe("01012345678");
    expect(kakaoAddress("064-000-0000")).toBeNull();
    expect(kakaoAddress(null)).toBeNull();
    expect(emailAddress(" a@b.co ")).toBe("a@b.co");
    expect(emailAddress("nope")).toBeNull();
    expect(backoffMs(2)).toBe(2 * backoffMs(1));
  });
});

describe("QR images", () => {
  afterEach(() => {
    delete process.env.PDF_CJK_FONT_PATH;
    _resetFontCache();
  });
  it("PNG: valid signature, requested size, size clamped", async () => {
    const png = await qrPng(storeQrTarget("S0001"), 300);
    expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const dv = new DataView(png.buffer, png.byteOffset);
    expect(String.fromCharCode(...png.slice(12, 16))).toBe("IHDR");
    expect(dv.getUint32(16)).toBe(300);
    expect(dv.getUint32(20)).toBe(300);
    expect(clampQrSize("99999")).toBe(2048);
    expect(clampQrSize("12")).toBe(128);
    expect(clampQrSize("abc")).toBe(512);
    expect(storeQrTarget("S0001")).toMatch(/\/\?s=S0001$/);
  });
  it("PDF: one A6 page per store; ASCII fallback without a CJK font", async () => {
    process.env.PDF_CJK_FONT_PATH = "/nonexistent/font.ttf";
    _resetFontCache();
    const r = await qrCardsPdf([{ code: "S0001", name: "示例 便利店 Shop" }, { code: "S0002", name: "카페" }]);
    expect(r.cjkFont).toBe(false);
    expect(new TextDecoder().decode(r.bytes.slice(0, 5))).toBe("%PDF-");
    const doc = await PDFDocument.load(r.bytes);
    expect(doc.getPageCount()).toBe(2);
    const { width, height } = doc.getPage(0).getSize();
    expect([Math.round(width), Math.round(height)]).toEqual([298, 420]);
  });
  it("PDF with a system CJK font (when installed) embeds a subset only", async () => {
    _resetFontCache();
    const r = await qrCardsPdf([{ code: "S0001", name: "示例 便利店 (개발용)" }]);
    if (!r.cjkFont) return; // container without fonts-wqy-*: covered by the fallback test
    expect(r.bytes.length).toBeLessThan(200_000);
  });
  it("TTC extraction leaves a plain font untouched", () => {
    const ttf = new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(extractTtcFace(ttf)).toBe(ttf);
  });
  it("card copy has no business numbers", () => {
    const { brand, ...rest } = QR_CARD_COPY; // the brand name 梦想15分钟 contains digits
    expect(brand).toBe("梦想15分钟");
    expect(JSON.stringify(rest)).not.toMatch(/[0-9]|원|%|¥|₩/);
  });
  it("QR store label is 合作门店 — never 商家 (the customer 商家 tab = partner shops; owner decision 2026-12-10)", () => {
    expect(QR_CARD_COPY.storeLabelZh).toBe("合作门店");
    expect(JSON.stringify(QR_CARD_COPY)).not.toContain("商家");
  });
  it("store line with the new label still fits: same 4 full-width characters as before, card renders", async () => {
    expect([...QR_CARD_COPY.storeLabelZh].length).toBe([..."合作商家"].length);
    const r = await qrCardsPdf([{ code: "S0001", name: "示例便利店示例便利店 (개발용)", nameZh: "示例便利店示例便利店" }]);
    expect(r.bytes.length).toBeGreaterThan(1000);
  });
});

describe("tracking helpers", () => {
  it("visitor id format", () => {
    expect(isVisitorId(newVisitorId())).toBe(true);
    expect(isVisitorId("v123")).toBe(false);
    expect(isVisitorId("x" + "0".repeat(32))).toBe(false);
  });
  it("bots / prefetches are not counted", () => {
    expect(isBotUserAgent("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
    expect(isBotUserAgent("Mozilla/5.0 (compatible; Baiduspider/2.0)")).toBe(true);
    expect(isBotUserAgent("curl/8.0")).toBe(true);
    expect(isBotUserAgent(null)).toBe(true);
    expect(isBotUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.47")).toBe(false);
    expect(isPrefetch(new Headers({ "next-router-prefetch": "1" }))).toBe(true);
    expect(isPrefetch(new Headers({ "sec-purpose": "prefetch;prerender" }))).toBe(true);
    expect(isPrefetch(new Headers({}))).toBe(false);
  });
  it("page-view path / referrer are minimised", () => {
    expect(cleanPath("/zh-CN/listings/x?wechat=abc#top")).toBe("/zh-CN/listings/x");
    expect(cleanPath("/api/x")).toBeNull();
    expect(cleanPath("//evil.com")).toBeNull();
    expect(cleanReferrer("https://www.baidu.com/s?wd=secret", "m15.com")).toBe("www.baidu.com");
    expect(cleanReferrer("https://m15.com/zh-CN?s=1", "m15.com")).toBe("/zh-CN");
    expect(cleanReferrer("not a url", "m15.com")).toBeNull();
  });
  it("store codes", () => {
    expect(formatStoreCode(1)).toBe("S0001");
    expect(formatStoreCode(12345)).toBe("S12345");
    expect(normalizeStoreCode(" s0007 ")).toBe("S0007");
    expect(normalizeStoreCode("S1")).toBeNull();
    expect(normalizeStoreCode("S0001'--")).toBeNull();
  });
  it("store stats period (KST calendar days, default this month)", () => {
    const p = parsePeriod({}, new Date("2026-12-02T20:00:00Z")); // 12-03 05:00 KST
    expect(p.from).toBe("2026-12-01");
    expect(p.to).toBe("2026-12-03");
    expect(p.start.toISOString()).toBe("2026-11-30T15:00:00.000Z");
    expect(p.end.toISOString()).toBe("2026-12-03T15:00:00.000Z");
    expect(() => parsePeriod({ from: "2026-12-05", to: "2026-12-01" })).toThrow();
  });
});

describe("defect notes by language", () => {
  const m = { noteZh: "窗框划痕", noteKo: "창틀 긁힘", noteEn: "Scratched frame" };
  it("ko → noteKo (fallback zh), zh → noteZh; a legacy noteEn is never shown", () => {
    expect(defectNoteFor(m, "ko")).toBe("창틀 긁힘");
    expect(defectNoteFor(m, "zh-CN")).toBe("窗框划痕");
    expect(defectNoteFor({ noteZh: "x", noteKo: null }, "ko")).toBe("x");
  });
});

describe("W2 settings and permissions", () => {
  it("new settings are validated", () => {
    for (const k of ["scan.dedupe.minutes", "inquiry.stay.daysPerMonth", "notify.channels"]) expect(SETTING_KEYS).toContain(k);
    expect(parseSettingValue("inquiry.stay.daysPerMonth", 28)).toBe(28);
    expect(() => parseSettingValue("inquiry.stay.daysPerMonth", 0)).toThrow();
    expect(parseSettingValue("notify.channels", ["EMAIL"])).toEqual(["EMAIL"]);
    expect(() => parseSettingValue("notify.channels", ["SMS"])).toThrow();
  });
  it("jobs / store admin / commerce stats are ADMIN only; the store dashboard is STORE only", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      expect(can(r, "jobs:run")).toBe(r === "ADMIN");
      expect(can(r, "store:manage")).toBe(r === "ADMIN");
      expect(can(r, "stats:commerce")).toBe(r === "ADMIN");
      expect(can(r, "store:read_own")).toBe(r === "STORE");
      expect(can(r, "inquiry:assign")).toBe(r === "ADMIN");
      expect(can(r, "inquiry:attribution_override")).toBe(r === "ADMIN");
    }
  });
});
