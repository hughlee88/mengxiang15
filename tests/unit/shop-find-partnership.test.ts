/**
 * 2026-12-09 shop changes + partnership inquiries — pure rules (no DB):
 *  - 화장품·건강보조식품 (beauty): order, new-only (no cond chips, USED refused by the content service)
 *  - 내 물건 팔기 only in 생활용품; 帮我找 in 명품 / 생활용품 / 화장품·건강보조식품 (not SPECIAL OFFER)
 *  - 帮我找 validation: contact required (WeChat ID or phone), ≥ 2 item fields (photos = one), link normalization
 *  - 제휴 문의 validation: ≥ 2 of phone / WeChat ID / e-mail, formats, sectors
 *  - checks that run before any DB access in submitInquiry (contact rules)
 *  - 상담 관리 tabs: every kind in exactly one group; client and server groups agree
 */
import { describe, expect, it } from "vitest";
import {
  FIND_REQUEST_CATEGORIES, SELL_REQUEST_CATEGORIES, SHOP_CATEGORIES, SHOP_CATEGORY_KEYS, isNewOnlyCategory, noCondFilter,
} from "@/lib/content-fields";
import { FIND_MIN_FILLED, extractLink, findFilledCount, hasFindContact, isContactPhone, normalizeFindLink } from "@/lib/find-request";
import { PARTNER_SECTOR_KEYS, isContactEmail, isPartnerSector, partnershipContactCount } from "@/lib/partnership";
import { ApiError } from "@/server/errors";
import { assertCondForCat } from "@/server/content/service";
import { INQUIRY_GROUPS, INQUIRY_KINDS_ALL, submitInquiry } from "@/server/inquiries/service";
import { INQ_GROUPS, INQ_KIND_KO } from "@/components/admin/labels";
import { isTemplateCode, TEMPLATE_CODES, TEMPLATES } from "@/server/notify/templates";
import zh from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";

const codeOf = (f: () => unknown) => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof ApiError ? e.code : String(e);
  }
};

describe("shop categories", () => {
  it("order is luxury, living, beauty, special; beauty labels", () => {
    expect(SHOP_CATEGORY_KEYS).toEqual(["luxury", "living", "beauty", "special"]);
    expect(SHOP_CATEGORIES.beauty).toEqual({ ko: "화장품·건강보조식품", zh: "护肤品·保健品" });
    expect(zh["shop.cat.beauty"]).toBe("护肤品·保健品");
    expect(ko["shop.cat.beauty"]).toBe("화장품·건강보조식품");
    expect(zh["shop.note.beauty"]).toMatch(/全新|正品/);
  });
  it("beauty is new-only: no cond filter chips; the content service refuses USED", () => {
    expect(isNewOnlyCategory("beauty")).toBe(true);
    expect(isNewOnlyCategory("living")).toBe(false);
    expect(noCondFilter("beauty")).toBe(true);
    expect(noCondFilter("special")).toBe(true);
    expect(noCondFilter("luxury")).toBe(false);
    expect(codeOf(() => assertCondForCat("SHOP_ITEM", "beauty", "USED"))).toBe("USED_NOT_ALLOWED");
    expect(codeOf(() => assertCondForCat("SHOP_ITEM", "beauty", "NEW"))).toBeNull();
    expect(codeOf(() => assertCondForCat("SHOP_ITEM", "living", "USED"))).toBeNull();
  });
  it("sell only in living; find in luxury / living / beauty, never special", () => {
    expect([...SELL_REQUEST_CATEGORIES]).toEqual(["living"]);
    expect([...FIND_REQUEST_CATEGORIES]).toEqual(["luxury", "living", "beauty"]);
  });
});

describe("帮我找 rules", () => {
  it("contact: WeChat ID or phone", () => {
    expect(hasFindContact("", "")).toBe(false);
    expect(hasFindContact("  ", null)).toBe(false);
    expect(hasFindContact("wx_abc", null)).toBe(true);
    expect(hasFindContact(null, "010-1234-5678")).toBe(true);
    expect(isContactPhone("+86 138 0000 0000")).toBe(true);
    expect(isContactPhone("010-1234-5678")).toBe(true);
    expect(isContactPhone("12345")).toBe(false);
    expect(isContactPhone("abc123456")).toBe(false);
  });
  it("≥ 2 item fields, photos count as one, empty strings do not count", () => {
    expect(FIND_MIN_FILLED).toBe(2);
    expect(findFilledCount({}, 0)).toBe(0);
    expect(findFilledCount({ brand: "雪花秀", title: "  " }, 0)).toBe(1);
    expect(findFilledCount({ brand: "雪花秀" }, 2)).toBe(2);
    expect(findFilledCount({ qty: 1, maxPrice: 50000 }, 0)).toBe(2);
    expect(findFilledCount({ pickup: "nonsense", notes: "x" }, 0)).toBe(1);
    expect(findFilledCount({ brand: "a", title: "b", qty: 1, code: "c", maxPrice: 1, neededBy: "d", pickup: "meet", link: "https://x.co", notes: "e" }, 1)).toBe(10);
  });
  it("link: http(s) only; a pasted share text keeps only its address", () => {
    expect(normalizeFindLink("")).toEqual({ ok: true, value: null });
    expect(normalizeFindLink("javascript:alert(1)")).toEqual({ ok: false });
    expect(normalizeFindLink("HTTPS://Example.COM/p?id=1")).toEqual({ ok: true, value: "https://example.com/p?id=1" });
    expect(extractLink("【淘宝】好物推荐 https://m.tb.cn/h.abc?tk=1 复制打开")).toBe("https://m.tb.cn/h.abc?tk=1");
    expect(normalizeFindLink("看这个 https://item.example.cn/123，谢谢")).toEqual({ ok: true, value: "https://item.example.cn/123" });
  });
});

describe("제휴 문의 rules", () => {
  it("sectors (8, ko + zh labels in the dictionaries)", () => {
    expect(PARTNER_SECTOR_KEYS).toEqual(["real_estate", "goods", "travel_agency", "lodging", "food", "beauty", "living_service", "other"]);
    for (const k of PARTNER_SECTOR_KEYS) {
      expect((zh as Record<string, string>)[`partner.sector.${k}`]).toBeTruthy();
      expect((ko as Record<string, string>)[`partner.sector.${k}`]).toBeTruthy();
    }
    expect(isPartnerSector("food")).toBe(true);
    expect(isPartnerSector("")).toBe(false);
    expect(isPartnerSector("toString")).toBe(false);
  });
  it("contacts: count of phone / WeChat / e-mail; e-mail format", () => {
    expect(partnershipContactCount({ phone: "010-1234-5678" })).toBe(1);
    expect(partnershipContactCount({ phone: "010-1234-5678", wechatId: " ", email: "a@b.co" })).toBe(2);
    expect(partnershipContactCount({ phone: "1", wechatId: "w", email: "e" })).toBe(3);
    expect(isContactEmail("name@example.com")).toBe(true);
    expect(isContactEmail("name@example")).toBe(false);
    expect(isContactEmail("na me@example.com")).toBe(false);
    expect(isContactEmail("a@@b.com")).toBe(false);
  });
});

describe("submitInquiry — contact checks before any DB access", () => {
  // these codes are thrown before the first query, so a throwing db stub proves the order
  const noDb = new Proxy({}, { get: () => { throw new Error("DB_TOUCHED"); } }) as never;
  const ctx = { visitorId: null, userId: null, ip: null };
  const sub = (body: Record<string, unknown>) => submitInquiry({ consent: true, ...body }, ctx, noDb).then(() => null, (e) => (e instanceof ApiError ? e.code : String(e)));
  it("FIND_REQUEST needs WeChat ID or phone; phone format; other kinds still need WeChat", async () => {
    expect(await sub({ kind: "FIND_REQUEST", find: { cat: "beauty", brand: "a", title: "b" } })).toBe("CONTACT_REQUIRED");
    expect(await sub({ kind: "FIND_REQUEST", phone: "123", find: { cat: "beauty", brand: "a", title: "b" } })).toBe("PHONE_FORMAT");
    expect(await sub({ kind: "FIND_REQUEST", wechatId: "x y", find: { cat: "beauty", brand: "a", title: "b" } })).toBe("WECHAT_ID_FORMAT");
    expect(await sub({ kind: "ASK", phone: "010-1234-5678", message: "hi" })).toBe("WECHAT_REQUIRED");
  });
  it("PARTNERSHIP needs two contacts with valid formats; e-mail only for PARTNERSHIP", async () => {
    expect(await sub({ kind: "PARTNERSHIP", phone: "010-1234-5678", partnership: { sector: "food" }, message: "合作" })).toBe("CONTACTS_TOO_FEW");
    expect(await sub({ kind: "PARTNERSHIP", phone: "010-1234-5678", email: "bad", partnership: { sector: "food" }, message: "合作" })).toBe("EMAIL_FORMAT");
    expect(await sub({ kind: "PARTNERSHIP", phone: "12", email: "a@b.co", partnership: { sector: "food" }, message: "合作" })).toBe("PHONE_FORMAT");
    expect(await sub({ kind: "ASK", wechatId: "wx_abc", email: "a@b.co", message: "hi" })).toBe("EMAIL_NOT_ALLOWED");
  });
});

describe("상담 관리 tabs + labels", () => {
  it("every kind is in exactly one server group; FIND / SELL / SHOP are 상품 구입 문의; PARTNERSHIP is 기타", () => {
    const all = [...INQUIRY_GROUPS.estate, ...INQUIRY_GROUPS.shop, ...INQUIRY_GROUPS.other];
    expect([...all].sort()).toEqual([...INQUIRY_KINDS_ALL].sort());
    expect(new Set(all).size).toBe(all.length);
    expect([...INQUIRY_GROUPS.estate]).toEqual(["RENT", "ESTATE", "LAND_REPORT"]);
    expect([...INQUIRY_GROUPS.shop]).toEqual(["SHOP", "FIND_REQUEST", "SELL_REQUEST"]);
    expect(INQUIRY_GROUPS.other).toContain("PARTNERSHIP");
  });
  it("client tabs match the server groups (kinds shown in the select)", () => {
    expect(INQ_GROUPS.map((g) => g.label)).toEqual(["전체", "부동산", "상품 구입 문의", "기타 문의"]);
    for (const g of INQ_GROUPS.filter((x) => x.key)) for (const k of g.kinds) expect(INQUIRY_GROUPS[g.key as "estate"]).toContain(k);
    expect(INQ_KIND_KO.FIND_REQUEST).toBe("구해 주세요");
    expect(INQ_KIND_KO.PARTNERSHIP).toBe("제휴 문의");
  });
  it("notification templates carry no contact values and no customer-typed text (2026-12-10)", () => {
    // 구해 주세요: only that one request arrived (time, deadline, link) — no brand / product name / qty / price / contact kinds
    expect([...TEMPLATES.FIND_REQUEST_V2.vars].sort()).toEqual(["링크", "응답기한분", "접수시각"].sort());
    expect(TEMPLATES.FIND_REQUEST_V2.kakao).toContain("1건");
    expect((TEMPLATE_CODES as readonly string[]).includes("FIND_REQUEST_V1")).toBe(false);
    expect(isTemplateCode("FIND_REQUEST_V1")).toBe(false); // queued old rows fail instead of sending customer text
    // 제휴 문의: only the chosen sector, which contact kinds were left, the photo count — nothing typed
    expect([...TEMPLATES.PARTNERSHIP_V1.vars].sort()).toEqual(["링크", "부문", "사진", "연락수단", "응답기한분", "접수시각"].sort());
    for (const v of ["업체명", "브랜드", "상품명", "문의내용", "메모"]) {
      expect(TEMPLATES.PARTNERSHIP_V1.vars).not.toContain(v);
      expect(TEMPLATES.FIND_REQUEST_V2.vars).not.toContain(v);
    }
  });
});
