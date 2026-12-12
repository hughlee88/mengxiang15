/**
 * 정산 검증(QR 매장 귀속) — HANDOFF 2.3 / 4장 2번 / 4장 5번. Independent audit of W2 attribution:
 *  - 1 store → AUTO_SINGLE, ≥2 different stores → customer must choose (no default), choice ∈ candidates, inactive excluded
 *  - candidate snapshot immutable; admin override needs a reason, history append-only, frozen after confirmed contract
 *  - scan dedupe window from settings; scans linked to the customer on login, across browsers
 *  - NONE → the store party resolves to no account
 *  - store dashboard / store API never exposes shop/travel (route level, real session cookie)
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL.
 * NOT idempotent.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {}, after: (fn: () => unknown) => { void Promise.resolve().then(fn); } };
});

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
let storageDir = "";
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return /IMMUTABLE_\w+/.exec(e.message)?.[0] ?? e.constructor.name + ":" + e.message.slice(0, 200);
    throw e;
  }
}

let vseq = 0;
const vid = () => "v" + (Date.now().toString(16) + (++vseq).toString(16).padStart(6, "0")).padStart(32, "0").slice(-32);
const futureDay = (days: number) => new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const T0 = Date.now() + 3_600_000; // scans in the future so freshly written settings are in force

d("정산 검증 — QR 매장 귀속 (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, broker1: Actor;
  let scan: typeof import("@/server/tracking/scan");
  let inq: typeof import("@/server/inquiries/service");
  let stores: typeof import("@/server/stores/service");
  let settings: typeof import("@/server/settings");
  let subs: typeof import("@/server/contracts/submissions");
  const newStore = async (name: string) => (await stores.createStore(admin, { name }, "ip")).id;
  const codeOf = async (id: string) => (await db.store.findUniqueOrThrow({ where: { id } })).code;
  const rentBody = (extra: Record<string, unknown> = {}) => ({
    kind: "RENT", listingId: "seed_r1", wechatId: `wx_a${++vseq}`, moveIn: futureDay(10), stayDays: 60, people: 1, consent: true, ...extra,
  });
  const newCustomer = (tag: string) => db.user.create({ data: { role: "CUSTOMER", wechatId: `aud_${tag}_${Date.now()}_${++vseq}` } });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-qr-audit-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    scan = await import("@/server/tracking/scan");
    inq = await import("@/server/inquiries/service");
    stores = await import("@/server/stores/service");
    settings = await import("@/server/settings");
    subs = await import("@/server/contracts/submissions");
    (await import("@/server/translate/jobs")).setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  async function confirmContract(inquiryId: string) {
    const raw = await import("@/server/raw/service");
    const pdf = new TextEncoder().encode("%PDF-1.7\n" + "x".repeat(4000) + inquiryId + Date.now());
    const doc = await raw.uploadRawAsset(broker1, "seed_r1", {
      body: new ReadableStream({ start(c) { c.enqueue(pdf); c.close(); } }), name: "c.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract",
    }, "ip");
    await subs.submitContract(db, broker1, inquiryId, { dealKind: "LEASE", contractDate: "2026-12-01", deposit: 1000000, monthlyRent: 850000, leaseStart: "2027-01-10", leaseEnd: "2027-03-10", documentRawAssetId: doc.asset.id, adFeeAmount: 100_000 }, "ip");
    return subs.confirmContractSubmission(db, admin, inquiryId, {}, "ip");
  }

  it("A. 같은 매장 여러 번 스캔 = 1곳 → AUTO_SINGLE (선택 불필요)", async () => {
    await settings.setSetting(db, "scan.dedupe.minutes", 0, admin, { reason: "audit" });
    const s = await newStore("auto");
    const v = vid();
    for (let i = 0; i < 3; i++) expect((await scan.recordScan({ code: await codeOf(s), visitorId: v, now: new Date(T0 + i * 1000) })).recorded).toBe(true);
    const cfg = await inq.getStoreCandidates({ visitorId: v, userId: null });
    expect([cfg.mode, cfg.candidates.length]).toEqual(["AUTO", 1]);
    const r = await inq.submitInquiry(rentBody(), { visitorId: v, userId: null, ip: "10.0.0.1" });
    expect(r.inquiry.attribution).toEqual({ method: "AUTO_SINGLE", storeId: s });
    await settings.setSetting(db, "scan.dedupe.minutes", 30, admin, { reason: "audit" });
  });

  it("B. 2곳 이상 → 기본 선택 없음(null/''/미지정 모두 거부), 후보 밖·비활성·남의 매장 선택 거부", async () => {
    const [a, b, c, other] = [await newStore("b-A"), await newStore("b-B"), await newStore("b-C"), await newStore("b-other")];
    const v = vid();
    await scan.recordScan({ code: await codeOf(a), visitorId: v, now: new Date(T0) });
    await scan.recordScan({ code: await codeOf(b), visitorId: v, now: new Date(T0 + 1000) });
    await scan.recordScan({ code: await codeOf(c), visitorId: v, now: new Date(T0 + 2000) });
    await scan.recordScan({ code: await codeOf(other), visitorId: vid(), now: new Date(T0) }); // someone else
    const cfg = await inq.getStoreCandidates({ visitorId: v, userId: null });
    expect(cfg.mode).toBe("CHOICE");
    expect(cfg.candidates.map((x) => x.id)).toEqual([c, b, a]);
    // the form config carries no preselected store
    expect(JSON.stringify(cfg)).not.toMatch(/default|selected|preselect/i);
    expect(Object.keys(cfg.candidates[0]!).sort()).toEqual(["code", "id", "lastScannedAt", "name", "photoUrl"]);
    const ctx = { visitorId: v, userId: null, ip: "10.0.0.2" };
    expect(await code(inq.submitInquiry(rentBody(), ctx))).toBe("STORE_CHOICE_REQUIRED");
    expect(await code(inq.submitInquiry(rentBody({ chosenStoreId: null }), ctx))).toBe("STORE_CHOICE_REQUIRED");
    expect(await code(inq.submitInquiry(rentBody({ chosenStoreId: "" }), ctx))).toBe("STORE_CHOICE_REQUIRED");
    expect(await code(inq.submitInquiry(rentBody({ chosenStoreId: other }), ctx))).toBe("STORE_CHOICE_INVALID");
    expect(await code(inq.submitInquiry(rentBody({ chosenStoreId: "seed_store_3" }), ctx))).toBe("STORE_CHOICE_INVALID"); // suspended seed store
    // nothing was written for the refused submissions
    expect(await db.inquiry.count({ where: { visitorId: v } })).toBe(0);
    // a scanned store that became inactive can no longer be chosen
    await stores.updateStore(admin, b, { status: "SUSPENDED" }, "ip");
    expect(await code(inq.submitInquiry(rentBody({ chosenStoreId: b }), ctx))).toBe("STORE_CHOICE_INVALID");
    const ok = await inq.submitInquiry(rentBody({ chosenStoreId: a }), ctx);
    expect(ok.inquiry.attribution).toEqual({ method: "CUSTOMER_CHOICE", storeId: a });
    const row = await db.inquiry.findUniqueOrThrow({ where: { id: ok.inquiry.id } });
    expect(row.candidateStoreIds).toEqual([c, a]); // snapshot of ACTIVE candidates at submit time
    // the snapshot stays even when the stores change later
    await stores.updateStore(admin, c, { status: "CLOSED" }, "ip");
    expect((await db.inquiry.findUniqueOrThrow({ where: { id: row.id } })).candidateStoreIds).toEqual([c, a]);
  });

  it("C. 후보 스냅샷·귀속 증거 불변 (Prisma update / raw SQL 모두)", async () => {
    const [a, b] = [await newStore("c-A"), await newStore("c-B")];
    const v = vid();
    await scan.recordScan({ code: await codeOf(a), visitorId: v, now: new Date(T0) });
    await scan.recordScan({ code: await codeOf(b), visitorId: v, now: new Date(T0 + 1000) });
    const r = await inq.submitInquiry(rentBody({ chosenStoreId: b }), { visitorId: v, userId: null, ip: "10.0.0.3" });
    const id = r.inquiry.id;
    expect(await code(db.inquiry.update({ where: { id }, data: { candidateStoreIds: [a] } }))).toBe("IMMUTABLE_ATTRIBUTION");
    expect(await code(db.inquiry.update({ where: { id }, data: { candidateStoreIds: { push: "x" } } }))).toBe("IMMUTABLE_ATTRIBUTION");
    expect(await code(db.$executeRawUnsafe(`UPDATE inquiries SET candidate_store_ids = NULL WHERE id = '${id}'`))).not.toBeNull();
    expect(await code(db.$executeRawUnsafe(`DELETE FROM inquiries WHERE id = '${id}'`))).not.toBeNull(); // evidence FK RESTRICT
    expect(await db.inquiry.count({ where: { id } })).toBe(1);
  });

  it("D. 운영자 예외 수정: 사유 필수, 이력 append-only·감사로그, 확인된 계약 후 차단(null 포함)", async () => {
    const [a, b] = [await newStore("d-A"), await newStore("d-B")];
    const v = vid();
    await scan.recordScan({ code: await codeOf(a), visitorId: v, now: new Date(T0) });
    const r = await inq.submitInquiry(rentBody(), { visitorId: v, userId: null, ip: "10.0.0.4" });
    const id = r.inquiry.id;
    expect(await code(inq.overrideAttribution(admin, id, { storeId: b }, "ip"))).toMatch(/^ZodError/);
    expect(await code(inq.overrideAttribution(admin, id, { storeId: b, reason: "   " }, "ip"))).toMatch(/^ZodError/);
    expect(await code(inq.overrideAttribution(admin, id, { storeId: b, reason: "" }, "ip"))).toMatch(/^ZodError/);
    expect(await code(inq.overrideAttribution(broker1, id, { storeId: b, reason: "사유" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(inq.overrideAttribution(admin, id, { storeId: "nope", reason: "사유" }, "ip"))).toBe("STORE_NOT_FOUND");
    await inq.overrideAttribution(admin, id, { storeId: b, reason: "고객 정정" }, "ip");
    await inq.overrideAttribution(admin, id, { storeId: null, reason: "매장 관계 없음 확인" }, "ip");
    const hist = await db.inquiryAttributionChange.findMany({ where: { inquiryId: id }, orderBy: [{ at: "asc" }, { id: "asc" }] });
    expect(hist.map((h) => [h.fromStoreId, h.toStoreId, h.method, h.changedBy])).toEqual([
      [null, a, "AUTO_SINGLE", null], [a, b, "ADMIN_OVERRIDE", admin.id], [b, null, "ADMIN_OVERRIDE", admin.id],
    ]);
    expect(hist[2]!.reason).toBe("매장 관계 없음 확인");
    expect(await db.auditLog.count({ where: { action: "inquiry.attribution.override", targetId: id } })).toBe(2);
    // candidate snapshot unchanged by overrides
    expect((await db.inquiry.findUniqueOrThrow({ where: { id } })).candidateStoreIds).toEqual([a]);
    // append-only
    expect(await code(db.inquiryAttributionChange.update({ where: { id: hist[1]!.id }, data: { reason: "x" } }))).toBe("IMMUTABLE_HISTORY");
    expect(await code(db.inquiryAttributionChange.deleteMany({ where: { inquiryId: id } }))).toBe("IMMUTABLE_HISTORY");
    // confirmed contract → frozen (also to/from null; method too)
    await inq.overrideAttribution(admin, id, { storeId: a, reason: "원복" }, "ip");
    await confirmContract(id);
    expect(await code(inq.overrideAttribution(admin, id, { storeId: null, reason: "변경" }, "ip"))).toBe("PAYEE_FROZEN");
    expect(await code(inq.overrideAttribution(admin, id, { storeId: b, reason: "변경" }, "ip"))).toBe("PAYEE_FROZEN");
    expect(await code(db.inquiry.update({ where: { id }, data: { storeId: null } }))).toBe("IMMUTABLE_ATTRIBUTION");
    expect(await code(db.inquiry.update({ where: { id }, data: { attributionMethod: "NONE" } }))).toBe("IMMUTABLE_ATTRIBUTION");
    const c = await db.contract.findFirstOrThrow({ where: { currentForInquiryId: id } });
    expect((c.payeeSnapshot as { sources: { storeId: string | null } }).sources.storeId).toBe(a);
  });

  it("E. 스캔 중복 제외 시간 = 설정값 (5분 / 60분), 매장마다 따로", async () => {
    const [s, s2] = [await newStore("e"), await newStore("e2")];
    const [c, c2] = [await codeOf(s), await codeOf(s2)];
    const v = vid();
    const t = T0 + 10 * 60_000;
    await settings.setSetting(db, "scan.dedupe.minutes", 5, admin, { reason: "audit" });
    expect((await scan.recordScan({ code: c, visitorId: v, now: new Date(t) })).recorded).toBe(true);
    expect((await scan.recordScan({ code: c, visitorId: v, now: new Date(t + 4 * 60_000) })).recorded).toBe(false);
    expect((await scan.recordScan({ code: c2, visitorId: v, now: new Date(t + 4 * 60_000) })).recorded).toBe(true); // other store
    expect((await scan.recordScan({ code: c, visitorId: v, now: new Date(t + 6 * 60_000) })).recorded).toBe(true);
    await settings.setSetting(db, "scan.dedupe.minutes", 60, admin, { reason: "audit" });
    expect((await scan.recordScan({ code: c, visitorId: v, now: new Date(t + 40 * 60_000) })).recorded).toBe(false);
    expect((await scan.recordScan({ code: c, visitorId: v, now: new Date(t + 67 * 60_000) })).recorded).toBe(true);
    await settings.setSetting(db, "scan.dedupe.minutes", 30, admin, { reason: "audit" });
    expect(await db.scan.count({ where: { visitorId: v, storeId: s } })).toBe(3);
  });

  it("F. 로그인 시 스캔 연결 + 같은 고객의 다른 브라우저 스캔도 후보 (세션 쿠키 경로)", async () => {
    const [a, b, c] = [await newStore("f-A"), await newStore("f-B"), await newStore("f-C")];
    const cust = await newCustomer("f");
    const browserA = vid();
    const browserB = vid();
    // anonymous scan on browser A, then the customer logs in there
    await scan.recordScan({ code: await codeOf(a), visitorId: browserA, now: new Date(T0) });
    expect((await db.scan.findFirstOrThrow({ where: { visitorId: browserA } })).userId).toBeNull();
    expect(await scan.linkVisitorToUser(db, browserA, cust.id)).toBe(1);
    // browser B with a real session token (proxy path: sessionToken)
    const { createSession } = await import("@/server/auth/session");
    const { token } = await createSession(cust.id, "CUSTOMER", null, null);
    const rb = await scan.recordScan({ code: await codeOf(b), visitorId: browserB, sessionToken: token, now: new Date(T0 + 1000) });
    expect(rb.recorded).toBe(true);
    expect((await db.scan.findFirstOrThrow({ where: { visitorId: browserB } })).userId).toBe(cust.id);
    // logged-out scan on browser A still belongs to the customer (visitors.user_id)
    await scan.recordScan({ code: await codeOf(c), visitorId: browserA, now: new Date(T0 + 2000) });
    expect((await db.scan.findFirstOrThrow({ where: { visitorId: browserA, storeId: c } })).userId).toBe(cust.id);
    // submit from browser B: all three stores are candidates → choice required
    const cfg = await inq.getStoreCandidates({ visitorId: browserB, userId: cust.id });
    expect(cfg.candidates.map((x) => x.id)).toEqual([c, b, a]);
    expect(await code(inq.submitInquiry(rentBody(), { visitorId: browserB, userId: cust.id, ip: "10.0.0.6" }))).toBe("STORE_CHOICE_REQUIRED");
    const r = await inq.submitInquiry(rentBody({ chosenStoreId: a }), { visitorId: browserB, userId: cust.id, ip: "10.0.0.6" });
    expect(r.inquiry.attribution).toEqual({ method: "CUSTOMER_CHOICE", storeId: a });
    // a staff session does not link scans to the staff user
    const { token: staffTok } = await createSession(broker1.id, "BROKER", null, null);
    const bv = vid();
    await scan.recordScan({ code: await codeOf(a), visitorId: bv, sessionToken: staffTok, now: new Date(T0) });
    expect((await db.scan.findFirstOrThrow({ where: { visitorId: bv } })).userId).toBeNull();
  });

  it("G. 매장 없음(NONE) → 계약 확인 시 QR매장 몫의 지급 대상 없음", async () => {
    const r = await inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "10.0.0.7" });
    expect(r.inquiry.attribution).toEqual({ method: "NONE", storeId: null });
    const conf = await confirmContract(r.inquiry.id);
    const c = await db.contract.findFirstOrThrow({ where: { currentForInquiryId: r.inquiry.id } });
    const snap = c.payeeSnapshot as { sources: { storeId: string | null }; parties: { resolver: string; accountId: string | null }[] };
    expect(snap.sources.storeId).toBeNull();
    const storeParties = snap.parties.filter((p) => p.resolver === "ATTRIBUTED_STORE");
    expect(storeParties.length).toBeGreaterThan(0);
    expect(storeParties.every((p) => p.accountId === null)).toBe(true);
    expect(conf.warnings.some((w) => w.startsWith("PAYEE_UNRESOLVED"))).toBe(true);
    // dashboard of any store does not count it
    expect(await db.inquiry.count({ where: { id: r.inquiry.id, storeId: { not: null } } })).toBe(0);
  });

  it("H. 매장 화면 API(라우트+세션): 쇼핑·여행 수치·필드 없음, 쇼핑/여행 문의 미집계, 운영자 통계 API 차단", async () => {
    const { createSession } = await import("@/server/auth/session");
    const { COOKIES } = await import("@/server/config");
    const st = await db.user.findUniqueOrThrow({ where: { email: "store1@m15.local" } });
    const { token } = await createSession(st.id, "STORE", null, null);
    const req = (u: string) => new NextRequest(`http://localhost${u}`, { headers: { cookie: `${COOKIES.session}=${token}` } });
    const fsv = await db.productFeeSplitVersion.findFirstOrThrow({ where: { ownerType: "SHOP_ITEM", ownerId: "seed_shop_1" } });
    await db.order.create({
      data: { kind: "TRAVEL", category: "TRAVEL", itemId: "seed_shop_1", sellerType: "SELLER", storeId: "seed_store_1", unitPrice: BigInt(7_654_321), amount: BigInt(7_654_321), feeSplitVersionId: fsv.id, feeSplitSnapshot: {}, status: "PAID", paidAt: new Date(), paidAmount: BigInt(7_654_321), confirmedAt: new Date() },
    });
    const dashRoute = await import("@/app/api/store/dashboard/route");
    const before = (await (await dashRoute.GET(req("/api/store/dashboard"), { params: Promise.resolve({}) } as never)).json()).data;
    await db.inquiry.create({ data: { kind: "SHOP", wechatId: "wx_shop_aud", name: "", note: "", lang: "zh_CN", status: "NEW", storeId: "seed_store_1", attributionMethod: "AUTO_SINGLE", consentAt: new Date(), consentVersion: "v" } as never });
    const res = await dashRoute.GET(req("/api/store/dashboard"), { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(200);
    const body = (await res.json()).data;
    expect(body.storeId).toBe("seed_store_1");
    expect(typeof body.inquiries).toBe("number");
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/commerce|luxury|living|special|travel|shop|7654321|amount|sales/i);
    expect(body.inquiries).toBe(before.inquiries); // SHOP inquiry not counted
    // query params cannot unlock commerce / another store
    const res2 = await dashRoute.GET(req("/api/store/dashboard?includeCommerce=1&storeId=seed_store_2"), { params: Promise.resolve({}) } as never);
    const b2 = (await res2.json()).data;
    if (res2.status === 200) {
      expect(b2.storeId).toBe("seed_store_1");
      expect(JSON.stringify(b2)).not.toMatch(/commerce|travel/i);
    }
    const me = await (await (await import("@/app/api/store/me/route")).GET(req("/api/store/me"), { params: Promise.resolve({}) } as never)).json();
    expect(JSON.stringify(me)).not.toMatch(/commerce|travel|7654321/i);
    const adminStats = await import("@/app/api/admin/stores/[id]/stats/route");
    const r3 = await adminStats.GET(req("/api/admin/stores/seed_store_1/stats"), { params: Promise.resolve({ id: "seed_store_1" }) } as never);
    expect(r3.status).toBe(403);
    const inqRoute = await import("@/app/api/inquiries/route");
    expect((await inqRoute.GET(req("/api/inquiries"), { params: Promise.resolve({}) } as never)).status).toBe(403);
  });
  it("I. 동시성: 같은 방문자·매장 동시 스캔 5건 → 중복 제외 창 안에서 1건만 기록", async () => {
    const s = await newStore("i");
    const c = await codeOf(s);
    const v = vid();
    const t = new Date(T0 + 2 * 3_600_000);
    const rs = await Promise.all(Array.from({ length: 5 }, () => scan.recordScan({ code: c, visitorId: v, now: t }).catch((e) => ({ recorded: false, reason: String(e) }))));
    const n = await db.scan.count({ where: { visitorId: v, storeId: s } });
    expect({ rows: n, recordedFlags: rs.filter((r) => r.recorded).length }).toEqual({ rows: 1, recordedFlags: 1 });
  });

  it("J. 동시성: 귀속 변경 vs 계약 확인 경합 → 계약의 지급 대상 매장 = 문의의 최종 귀속 매장", async () => {
    const raw = await import("@/server/raw/service");
    for (let k = 0; k < 4; k++) {
      const [a, b] = [await newStore(`j-A${k}`), await newStore(`j-B${k}`)];
      const v = vid();
      await scan.recordScan({ code: await codeOf(a), visitorId: v, now: new Date(T0) });
      const r = await inq.submitInquiry(rentBody(), { visitorId: v, userId: null, ip: `10.1.0.${k}` });
      const id = r.inquiry.id;
      const pdf = new TextEncoder().encode("%PDF-1.7\n" + "y".repeat(4000) + id);
      const doc = await raw.uploadRawAsset(broker1, "seed_r1", { body: new ReadableStream({ start(c) { c.enqueue(pdf); c.close(); } }), name: "c.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip");
      await subs.submitContract(db, broker1, id, { dealKind: "LEASE", contractDate: "2026-12-01", deposit: 1000000, monthlyRent: 850000, leaseStart: "2027-01-10", leaseEnd: "2027-03-10", documentRawAssetId: doc.asset.id, adFeeAmount: 100_000 }, "ip");
      await Promise.allSettled([
        subs.confirmContractSubmission(db, admin, id, {}, "ip"),
        inq.overrideAttribution(admin, id, { storeId: b, reason: "경합" }, "ip"),
      ]);
      const i = await db.inquiry.findUniqueOrThrow({ where: { id } });
      const c = await db.contract.findFirst({ where: { currentForInquiryId: id } });
      if (c) expect((c.payeeSnapshot as { sources: { storeId: string | null } }).sources.storeId).toBe(i.storeId);
    }
  });
});
