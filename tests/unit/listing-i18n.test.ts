import { beforeEach, describe, expect, it, vi } from "vitest";
import { hasHangul, localizeValue, missingOfficeTranslations, textSourceSnapshot, snapshotsDiffer, translatableFields, cleanFields } from "@/lib/translatable";
import { i18nPutSchema } from "@/server/listings/validate";

// ── in-memory fake of the Prisma client used by the listing service ──
const state: { listing: Record<string, unknown> | null; upserts: unknown[]; staleCalls: unknown[]; flag: { enabled: boolean } | null; jobs: { targetType: string; targetId: string; lang: string }[] } = {
  listing: null, upserts: [], staleCalls: [], flag: null, jobs: [],
};
const tx = {
  listingI18n: {
    upsert: vi.fn(async (a: { create: unknown }) => (state.upserts.push(a), a.create)),
    updateMany: vi.fn(async (a: unknown) => (state.staleCalls.push(a), { count: 1 })),
  },
  listing: { update: vi.fn(async (a: { data: Record<string, unknown> }) => ({ ...state.listing, ...a.data })) },
  auditLog: { create: vi.fn(async () => ({})) },
  piiAccessLog: { create: vi.fn(async () => ({})) },
  featureFlag: { findUnique: vi.fn(async () => state.flag) },
  translationJob: {
    findFirst: vi.fn(async () => null),
    create: vi.fn(async (a: { data: { targetType: string; targetId: string; lang: string } }) => (state.jobs.push(a.data), a.data)),
  },
};
const fakeDb = {
  listing: { findUnique: vi.fn(async () => state.listing) },
  $transaction: vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
};
vi.mock("@/server/db", async (orig) => ({ ...(await orig<object>()), getDb: () => fakeDb }));

const { pickPublicText, toPublicListing, toPublicListingCard, translationMissingFor, toStaffListing, toStaffListingRow } = await import("@/server/listings/serialize");
const { putListingI18n, updateListing } = await import("@/server/listings/service");
const { setTranslationScheduler } = await import("@/server/translate/jobs");
const scheduled: unknown[] = [];
setTranslationScheduler((task) => void scheduled.push(task));

const now = new Date("2026-11-28T00:00:00Z");
type Row = { lang: "ko" | "zh_CN" | "en"; title: string; desc?: string; tags?: string[]; reviewStatus: "draft" | "reviewed" | "published"; fields?: Record<string, string>; sourceChangedAt?: Date | null };

function i18nRow(r: Row) {
  return {
    id: `i_${r.lang}`, listingId: "L1", lang: r.lang, title: r.title, desc: r.desc ?? "", tags: r.tags ?? [], fields: r.fields ?? {},
    source: r.lang === "ko" ? "original" : "human", reviewStatus: r.reviewStatus, reviewedBy: null, reviewedAt: r.reviewStatus === "draft" ? null : now,
    sourceChangedAt: r.sourceChangedAt ?? null, updatedBy: null, createdAt: now, updatedAt: now,
  };
}

const OFFICE_RAW = { name: "드림 공인중개사사무소", addr: "제주시 노형동 1", brokerName: "김예시" };
const OFFICE_ZH = { name: "梦想公认中介事务所", addr: "济州市 老衡洞 1", brokerName: "金例示" };

function listing(opts: { i18n: Row[]; officeZh?: "published" | "draft" | null; legal?: Record<string, unknown>; status?: string } ) {
  return {
    id: "L1", sec: "rent", ptype: null, area: "nohyeong", officeId: "o1", status: opts.status ?? "approved",
    addr: "제주시 노형동 (예시)", areaM2: null, objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1_000_000), rent: BigInt(850_000), sale: null,
    mgmtFee: BigInt(70_000), mgmtItems: "수도, 인터넷", floorsTotal: 8, floor: "6층", approvalDate: now, direction: "S", rooms: 1, baths: 1,
    moveIn: "즉시 입주", parking: "1", minMonths: 1, maxPeople: 2, extraOk: true, extraFee: null, penalty: null, est: null,
    createdBy: "b", updatedBy: null, submittedAt: null, approvedBy: null, approvedAt: now, rejectReason: null, hiddenAt: null, createdAt: now, updatedAt: now,
    ...(opts.legal ?? {}),
    office: {
      id: "o1", ...OFFICE_RAW, tel: "064-000-0000", regNo: "50110-2026-00000", active: true, createdAt: now, updatedAt: now,
      i18n: opts.officeZh
        ? [{ id: "oi", officeId: "o1", lang: "zh_CN", ...OFFICE_ZH, source: "human", reviewStatus: opts.officeZh, reviewedBy: null, reviewedAt: now, sourceChangedAt: null, updatedBy: null, createdAt: now, updatedAt: now }]
        : [],
    },
    i18n: opts.i18n.map(i18nRow),
    media: [],
  } as never;
}

const ZH_FIELDS = { addr: "济州市 老衡洞（示例）", mgmtItems: "水费、网络", floor: "6楼", moveIn: "随时" };
const interp = { id: "i", role: "INTERPRETER" as const };
const broker = { id: "b", role: "BROKER" as const, officeId: "o1" };

function err(p: Promise<unknown>) {
  return p.then(
    () => {
      throw new Error("expected rejection");
    },
    (e) => e as { status: number; code: string; details: { missing: { key: string }[] } },
  );
}

beforeEach(() => {
  state.upserts = [];
  state.staleCalls = [];
  state.flag = null;
  state.jobs = [];
  scheduled.length = 0;
  vi.clearAllMocks();
});

describe("F1 public text fallback", () => {
  const ko = { lang: "ko" as const, title: "노형동 원룸", reviewStatus: "draft" as const };
  const zh = { lang: "zh_CN" as const, title: "老衡洞 单间", reviewStatus: "published" as const };

  it("ko uses the broker's original even though it is draft (no review needed)", () => {
    expect(pickPublicText([ko, zh].map(i18nRow), "ko")?.lang).toBe("ko");
    expect(pickPublicText([ko, zh].map(i18nRow), "ko")?.title).toBe("노형동 원룸");
  });
  it("ko with an empty title falls back to published zh-CN", () => {
    expect(pickPublicText([{ ...ko, title: "  " }, zh].map(i18nRow), "ko")?.lang).toBe("zh-CN");
  });
  it("zh-CN requires published and never falls back to Korean", () => {
    const zhDraft = { ...zh, reviewStatus: "reviewed" as const };
    expect(pickPublicText([ko, zhDraft].map(i18nRow), "zh-CN")).toBeNull();
  });
  it("legacy en rows (English was removed) are never used, even when published", () => {
    const enPub = { lang: "en" as const, title: "Room", reviewStatus: "published" as const };
    expect(pickPublicText([ko, zh, enPub].map(i18nRow), "zh-CN")?.lang).toBe("zh-CN");
    expect(pickPublicText([ko, { ...zh, reviewStatus: "draft" as const }, enPub].map(i18nRow), "zh-CN")).toBeNull();
    expect(pickPublicText([{ ...ko, title: "" }, zh, enPub].map(i18nRow), "ko")?.lang).toBe("zh-CN");
  });
});

describe("F2 free-text localisation", () => {
  it("ko shows raw Korean values and office, no originals", () => {
    const p = toPublicListing(listing({ i18n: [{ lang: "ko", title: "원룸", reviewStatus: "draft" }] }), "ko")!;
    expect(p.legal.addr).toBe("제주시 노형동 (예시)");
    expect(p.office.name).toBe(OFFICE_RAW.name);
    expect(p.originals).toEqual({});
    expect(p.untranslated).toEqual([]);
  });

  it("zh-CN uses published field translations + office translation, originals for addr/office", () => {
    const p = toPublicListing(listing({ i18n: [{ lang: "zh_CN", title: "单间", reviewStatus: "published", fields: ZH_FIELDS }], officeZh: "published" }), "zh-CN")!;
    expect(p.legal).toMatchObject({ addr: ZH_FIELDS.addr, mgmtItems: ZH_FIELDS.mgmtItems, floor: "6楼", moveIn: "随时", parking: "1" });
    expect(p.office).toMatchObject({ ...OFFICE_ZH, tel: "064-000-0000" });
    expect(p.originals).toEqual({ "legal.addr": "제주시 노형동 (예시)", "office.name": OFFICE_RAW.name, "office.addr": OFFICE_RAW.addr, "office.brokerName": OFFICE_RAW.brokerName });
    expect(p.untranslated).toEqual([]);
  });

  it("zh-CN never returns untranslated Korean outside `originals`", () => {
    const p = toPublicListing(listing({ i18n: [{ lang: "zh_CN", title: "单间", reviewStatus: "published", fields: { addr: "济州" } }], officeZh: "draft" }), "zh-CN")!;
    expect(p.legal.mgmtItems).toBeNull();
    expect(p.legal.moveIn).toBeNull();
    expect(p.office.name).toBeNull(); // office translation not published
    expect(p.untranslated.sort()).toEqual(["legal.floor", "legal.mgmtItems", "legal.moveIn", "office.addr", "office.brokerName", "office.name"].sort());
    // addressKo: the Korean 소재지 on purpose (复制韩文地址 / Naver·Kakao search, owner decision 2026-12-12) = originals["legal.addr"]
    const { originals, addressKo, ...rest } = p;
    expect(Object.keys(originals).sort()).toEqual(["legal.addr", "office.addr", "office.brokerName", "office.name"]);
    expect(addressKo).toBe(originals["legal.addr"]);
    expect(hasHangul(JSON.stringify(rest))).toBe(false);
  });

  it("published listing text but NO office translation row (e.g. imported from another office): office values null, Korean only in originals", () => {
    for (const lang of ["zh-CN"] as const) {
      const l = listing({ i18n: [{ lang: "zh_CN", title: "单间", reviewStatus: "published", fields: ZH_FIELDS }], officeZh: null });
      const p = toPublicListing(l, lang)!;
      expect(p.office).toMatchObject({ name: null, addr: null, brokerName: null });
      expect(p.untranslated.sort()).toEqual(["office.addr", "office.brokerName", "office.name"]);
      const { originals, addressKo, ...rest } = p; // addressKo: Korean 소재지 on purpose (copy button / Korean map search)
      expect(addressKo).toBe(originals["legal.addr"] ?? null);
      expect(hasHangul(JSON.stringify(rest))).toBe(false);
      expect(originals["office.name"]).toBe(OFFICE_RAW.name);
      const card = toPublicListingCard(l, lang)!;
      expect(card.officeName).toBeNull();
      expect(card.officeNameOriginal).toBe(OFFICE_RAW.name);
      expect(hasHangul(JSON.stringify({ ...card, officeNameOriginal: null }))).toBe(false);
    }
  });

  it("a published legacy en row is ignored: zh-CN text and fields are served", () => {
    const p = toPublicListing(listing({ i18n: [{ lang: "en", title: "Room", reviewStatus: "published", fields: { mgmtItems: "Water" } }, { lang: "zh_CN", title: "单间", reviewStatus: "published", fields: ZH_FIELDS }], officeZh: "published" }), "zh-CN")!;
    expect(p.text.lang).toBe("zh-CN");
    expect(p.text.title).toBe("单间");
    expect(p.legal.mgmtItems).toBe(ZH_FIELDS.mgmtItems);
  });

  it("translatableFields / localizeValue / cleanFields", () => {
    const t = translatableFields({ sec: "rent", legal: { addr: "제주시", mgmtItems: "", floor: "6층", parking: "1" } });
    expect(t.map((f) => [f.key, f.needsTranslation])).toEqual([["addr", true], ["floor", true], ["parking", false]]);
    const est = translatableFields({ sec: "estate", ptype: "land", legal: { floor: "6층" }, est: { lot: "123-4번지", km: 3 } });
    expect(est.map((f) => f.key)).toEqual(["est.lot"]); // ★ floor skipped for land, km is numeric
    expect(localizeValue("B1", null, false)).toEqual({ value: "B1", missing: false });
    expect(localizeValue("수도", null, false)).toEqual({ value: null, missing: true });
    expect(localizeValue("수도", "水费", true)).toEqual({ value: "수도", missing: false });
    expect(cleanFields({ addr: " x ", bogus: "y", floor: "" })).toEqual({ addr: "x" });
    expect(missingOfficeTranslations(OFFICE_RAW, { ...OFFICE_ZH, brokerName: "" }).map((m) => m.key)).toEqual(["office.brokerName"]);
  });

  it("i18n PUT schema rejects unknown field keys", () => {
    expect(i18nPutSchema.safeParse({ title: "a", fields: { addr: "x", "est.lot": "y" } }).success).toBe(true);
    expect(i18nPutSchema.safeParse({ title: "a", fields: { deposit: "1" } }).success).toBe(false);
  });
});

describe("TRANSLATION_INCOMPLETE publish guard", () => {
  it("staff view lists what blocks publishing", () => {
    const s = toStaffListing(listing({ i18n: [{ lang: "zh_CN", title: "单间", reviewStatus: "draft", fields: { addr: "济州" } }] }), "INTERPRETER");
    expect(s.translationMissing["zh-CN"].map((m) => m.key)).toEqual(["mgmtItems", "floor", "moveIn", "office.name", "office.addr", "office.brokerName"]);
    expect(s.translatableFields.find((f) => f.key === "parking")?.needsTranslation).toBe(false);
    expect(s.officeI18n).toEqual({ "zh-CN": null });
    expect(Object.keys(s.translationMissing)).toEqual(["zh-CN"]);
  });

  it("rejects publishing zh-CN while a free-text value or the office lacks a translation", async () => {
    state.listing = listing({ i18n: [], officeZh: null });
    const e = await err(putListingI18n(interp, "L1", "zh-CN", { title: "单间", fields: ZH_FIELDS, reviewStatus: "published" }, "ip"));
    expect(e.status).toBe(422);
    expect(e.code).toBe("TRANSLATION_INCOMPLETE");
    expect(e.details.missing.map((m) => m.key)).toEqual(["office.name", "office.addr", "office.brokerName"]);

    state.listing = listing({ i18n: [], officeZh: "published" });
    const e2 = await err(putListingI18n(interp, "L1", "zh-CN", { title: "单间", fields: { addr: "济州" }, reviewStatus: "published" }, "ip"));
    expect(e2.details.missing.map((m) => m.key)).toEqual(["mgmtItems", "floor", "moveIn"]);
    expect(state.upserts).toHaveLength(0);
  });

  it("publishes when complete; saving as draft is always allowed", async () => {
    state.listing = listing({ i18n: [], officeZh: "published" });
    await putListingI18n(interp, "L1", "zh-CN", { title: "单间", fields: ZH_FIELDS, reviewStatus: "published" }, "ip");
    expect(state.upserts).toHaveLength(1);
    state.listing = listing({ i18n: [], officeZh: null });
    await putListingI18n(interp, "L1", "zh-CN", { title: "单间", reviewStatus: "draft" }, "ip");
    expect(state.upserts).toHaveLength(2);
  });

  it("ko rows do not take fields", async () => {
    state.listing = listing({ i18n: [] });
    const e = await err(putListingI18n(broker, "L1", "ko", { title: "원룸", fields: { addr: "x" } }, "ip"));
    expect(e.code).toBe("FIELDS_NOT_ALLOWED");
  });
});

describe("F4 stale translations", () => {
  const pub = (extra: Partial<Row> = {}): Row => ({ lang: "zh_CN", title: "单间", reviewStatus: "published", fields: ZH_FIELDS, ...extra });

  it("ko text change marks reviewed/published translations stale (not unpublished)", async () => {
    state.listing = listing({ i18n: [{ lang: "ko", title: "원룸", reviewStatus: "draft" }, pub()], officeZh: "published" });
    await putListingI18n(broker, "L1", "ko", { title: "원룸 (수정)" }, "ip");
    expect(state.staleCalls).toHaveLength(1);
    expect(state.staleCalls[0]).toMatchObject({ where: { listingId: "L1", lang: { not: "ko" }, reviewStatus: { in: ["reviewed", "published"] } } });
    expect((state.staleCalls[0] as { data: Record<string, unknown> }).data.sourceChangedAt).toBeInstanceOf(Date);
    expect((state.staleCalls[0] as { data: Record<string, unknown> }).data).not.toHaveProperty("reviewStatus");
  });

  it("unchanged ko save does not mark stale", async () => {
    state.listing = listing({ i18n: [{ lang: "ko", title: "원룸", reviewStatus: "draft" }, pub()] });
    await putListingI18n(broker, "L1", "ko", { title: "원룸" }, "ip");
    expect(state.staleCalls).toHaveLength(0);
  });

  it("free-text legal change marks stale; numeric change does not", async () => {
    state.listing = listing({ i18n: [pub()] });
    await updateListing(broker, "L1", { legal: { mgmtItems: "수도, 전기" } }, "ip");
    expect(state.staleCalls).toHaveLength(1);
    await updateListing(broker, "L1", { legal: { rooms: 2 } }, "ip");
    expect(state.staleCalls).toHaveLength(1);
  });

  it("translator re-save clears the flag; staff view + list row expose it", async () => {
    const l = listing({ i18n: [pub({ sourceChangedAt: now })], officeZh: "published" });
    expect(toStaffListing(l, "ADMIN").i18n["zh-CN"]?.stale).toBe(true);
    expect(toStaffListingRow(l).zhStale).toBe(true);
    state.listing = l;
    await putListingI18n(interp, "L1", "zh-CN", { title: "单间", fields: ZH_FIELDS, reviewStatus: "published" }, "ip");
    expect((state.upserts[0] as { update: Record<string, unknown> }).update.sourceChangedAt).toBeNull();
  });

  it("staff view hides legacy en rows", () => {
    const s = toStaffListing(listing({ i18n: [{ lang: "en", title: "Room", reviewStatus: "published" }, { lang: "zh_CN", title: "单间", reviewStatus: "draft" }] }), "INTERPRETER");
    expect(Object.keys(s.i18n)).toEqual(["zh-CN"]);
  });

  it("autoTranslate on: Korean source change enqueues a zh-CN machine draft only (no en) after the response; off: nothing", async () => {
    state.listing = listing({ i18n: [{ lang: "ko", title: "원룸", reviewStatus: "draft" }, pub()] });
    await putListingI18n(broker, "L1", "ko", { title: "원룸 (수정)" }, "ip");
    expect(state.jobs).toEqual([]);
    expect(scheduled).toHaveLength(0);
    state.flag = { enabled: true };
    await putListingI18n(broker, "L1", "ko", { title: "원룸 (수정)" }, "ip");
    expect(state.jobs).toEqual([{ targetType: "listing", targetId: "L1", lang: "zh_CN" }]);
    expect(scheduled).toHaveLength(1);
    // free-text legal change enqueues too; numeric change does not
    state.jobs = [];
    await updateListing(broker, "L1", { legal: { rooms: 3 } }, "ip");
    expect(state.jobs).toEqual([]);
    await updateListing(broker, "L1", { legal: { parking: "2대" } }, "ip");
    expect(state.jobs).toEqual([{ targetType: "listing", targetId: "L1", lang: "zh_CN" }]);
  });

  it("translator save clears a machine suggestion", async () => {
    state.listing = listing({ i18n: [pub()], officeZh: "published" });
    await putListingI18n(interp, "L1", "zh-CN", { title: "单间", fields: ZH_FIELDS, reviewStatus: "published" }, "ip");
    expect((state.upserts[0] as { update: Record<string, unknown> }).update).toHaveProperty("machineSuggestion");
  });

  it("snapshot helpers", () => {
    const a = textSourceSnapshot({ sec: "estate", ptype: "apt", legal: { addr: "제주", rooms: 1 } as never, est: { nearby: "3억", km: 2 } });
    expect(a).toEqual({ addr: "제주", "est.nearby": "3억" });
    expect(snapshotsDiffer(a, { ...a })).toBe(false);
    expect(snapshotsDiffer(a, { ...a, addr: "제주시" })).toBe(true);
  });

  it("translationMissingFor ignores ko", () => {
    expect(translationMissingFor(listing({ i18n: [] }), "ko", {})).toEqual([]);
  });
});
