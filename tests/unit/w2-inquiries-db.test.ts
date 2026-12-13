/**
 * W2 DB integration: QR scans + attribution, inquiry submit validation, staff scoping, status transitions, reminders,
 * notification fan-out / delivery, store dashboard allow-list, store code sequence, append-only evidence.
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/w2-inquiries-db.test.ts
 * NOT idempotent: run against a freshly migrated + seeded database each time.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";
import type { Sender, Senders } from "@/server/notify/senders";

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
async function apiErr(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error("expected ApiError");
}

let vseq = 0;
const vid = () => "v" + (Date.now().toString(16) + (++vseq).toString(16).padStart(6, "0")).padStart(32, "0");
const futureDay = (days: number) => new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

class FakeSender implements Sender {
  sent: { address: string; template: string; text: string }[] = [];
  constructor(readonly name: string, readonly available = true, private fail = false) {}
  async send(m: { address: string; template: string; text: string }) {
    if (this.fail) throw new Error("provider down");
    this.sent.push({ address: m.address, template: m.template, text: m.text });
    return { messageId: `${this.name}-${this.sent.length}` };
  }
}

d("W2 QR / inquiries / notifications — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, broker1: Actor, otherBroker: Actor, interp1: Actor, interp2: Actor, store1: Actor;
  let svc: {
    scan: typeof import("@/server/tracking/scan");
    inq: typeof import("@/server/inquiries/service");
    notify: typeof import("@/server/notify/service");
    stores: typeof import("@/server/stores/service");
    stats: typeof import("@/server/stores/stats");
    settings: typeof import("@/server/settings");
    subs: typeof import("@/server/contracts/submissions");
    jobs: typeof import("@/server/translate/jobs");
  };
  /** a fresh ACTIVE store per test that needs one */
  const newStore = async (name: string) => (await svc.stores.createStore(admin, { name }, "ip")).id;
  const codeOf = async (id: string) => (await db.store.findUniqueOrThrow({ where: { id } })).code;
  const rentBody = (extra: Record<string, unknown> = {}) => ({
    kind: "RENT", listingId: "seed_r1", wechatId: `wx_t${++vseq}`, moveIn: futureDay(10), stayDays: 60, people: 1, consent: true, ...extra,
  });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-w2-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    svc = {
      scan: await import("@/server/tracking/scan"),
      inq: await import("@/server/inquiries/service"),
      notify: await import("@/server/notify/service"),
      stores: await import("@/server/stores/service"),
      stats: await import("@/server/stores/stats"),
      settings: await import("@/server/settings"),
      subs: await import("@/server/contracts/submissions"),
      jobs: await import("@/server/translate/jobs"),
    };
    svc.jobs.setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    interp1 = await u("interp1@m15.local");
    interp2 = await u("interp2@m15.local");
    store1 = await u("store1@m15.local");
    const office2 = await db.brokerOffice.create({ data: { name: "다른 사무소", addr: "제주시", tel: "064", regNo: "x", brokerName: "이" } });
    const ob = await db.user.create({ data: { email: `other_${Date.now()}@m15.local`, role: "BROKER", officeId: office2.id, name: "other" } });
    otherBroker = { id: ob.id, role: "BROKER", officeId: office2.id };
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("store codes come from the sequence, are immutable, and the code is not patchable", async () => {
    const a = await svc.stores.createStore(admin, { name: "A", bankAccount: "123-456-7890", bizRegNo: "123-45-67890" }, "ip");
    const b = await svc.stores.createStore(admin, { name: "B" }, "ip");
    expect(a.code).toMatch(/^S\d{4,}$/);
    expect(Number(b.code.slice(1))).toBe(Number(a.code.slice(1)) + 1);
    expect(await code(db.$executeRawUnsafe(`UPDATE stores SET code = 'S9998' WHERE id = '${a.id}'`))).toBe("IMMUTABLE_STORE_CODE");
    expect(await code(svc.stores.updateStore(admin, a.id, { code: "S0042" }, "ip"))).toMatch(/^ZodError[^]*unrecognized_keys/); // API: 400 VALIDATION
    expect(await code(svc.stores.createStore(broker1, { name: "x" }, "ip"))).toBe("FORBIDDEN");
    // list masks, detail logs PII access
    const list = await svc.stores.listStores(admin, { q: a.code });
    expect(list.items[0]).toMatchObject({ code: a.code, bankAccountMasked: "******7890" });
    expect(JSON.stringify(list.items[0])).not.toContain("123-456-7890");
    const before = await db.piiAccessLog.count({ where: { targetType: "store", targetId: a.id } });
    expect((await svc.stores.getStore(admin, a.id, "ip")).bankAccount).toBe("123-456-7890");
    expect(await db.piiAccessLog.count({ where: { targetType: "store", targetId: a.id } })).toBe(before + 1);
  });

  it("scans: only ACTIVE stores, deduped per visitor+store by setting, logged-in customer linked", async () => {
    const s = await newStore("scan-store");
    const c = await codeOf(s);
    const v = vid();
    expect((await svc.scan.recordScan({ code: c.toLowerCase(), visitorId: v, ip: "1.2.3.4", ua: "UA" })).recorded).toBe(true);
    expect(await svc.scan.recordScan({ code: c, visitorId: v })).toMatchObject({ recorded: false, reason: "DEDUPED" });
    // dedupe window comes from the setting: 0 → every scan is recorded
    await svc.settings.setSetting(db, "scan.dedupe.minutes", 0, admin, { reason: "test" });
    expect((await svc.scan.recordScan({ code: c, visitorId: v })).recorded).toBe(true);
    await svc.settings.setSetting(db, "scan.dedupe.minutes", 30, admin, { reason: "test" });
    expect(await svc.scan.recordScan({ code: "S0001'--", visitorId: v })).toMatchObject({ recorded: false, reason: "BAD_CODE" });
    expect(await svc.scan.recordScan({ code: c, visitorId: "nope" })).toMatchObject({ recorded: false, reason: "BAD_VISITOR" });
    await svc.stores.updateStore(admin, s, { status: "SUSPENDED" }, "ip");
    expect(await svc.scan.recordScan({ code: c, visitorId: vid() })).toMatchObject({ recorded: false, reason: "STORE_INACTIVE" });
    const rows = await db.scan.findMany({ where: { storeId: s } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.ipHash === null || /^[0-9a-f]{32}$/.test(rows[0]!.ipHash)).toBe(true);
    // login links earlier anonymous scans of the browser to the customer
    const cust = await db.user.create({ data: { role: "CUSTOMER", wechatId: `cust_${Date.now()}` } });
    expect(await svc.scan.linkVisitorToUser(db, v, cust.id)).toBe(2);
    expect(await db.scan.count({ where: { visitorId: v, userId: cust.id } })).toBe(2);
  });

  it("attribution: 0 / 1 / ≥2 stores, inactive excluded, choice must be a candidate; snapshot + evidence row", async () => {
    const v = vid();
    const ctx = { visitorId: v, userId: null, ip: "9.9.9.9" };
    // 0 → NONE
    const r0 = await svc.inq.submitInquiry(rentBody(), ctx);
    expect(r0.inquiry.attribution).toEqual({ method: "NONE", storeId: null });
    // a chosen store without candidates is rejected
    const sA = await newStore("attr-A");
    expect(await code(svc.inq.submitInquiry(rentBody({ chosenStoreId: sA }), ctx))).toBe("STORE_CHOICE_INVALID");
    // 1 → AUTO_SINGLE
    await svc.scan.recordScan({ code: await codeOf(sA), visitorId: v });
    const r1 = await svc.inq.submitInquiry(rentBody(), ctx);
    expect(r1.inquiry.attribution).toEqual({ method: "AUTO_SINGLE", storeId: sA });
    // 2 → choice required (candidates in the error, most recent first), then CUSTOMER_CHOICE
    const sB = await newStore("attr-B");
    await svc.scan.recordScan({ code: await codeOf(sB), visitorId: v, now: new Date(Date.now() + 1000) });
    const e = await apiErr(svc.inq.submitInquiry(rentBody(), ctx));
    expect(e.status).toBe(422);
    expect(e.code).toBe("STORE_CHOICE_REQUIRED");
    expect((e.details as { candidates: { id: string }[] }).candidates.map((x) => x.id)).toEqual([sB, sA]);
    const cfg = await svc.inq.getStoreCandidates({ visitorId: v, userId: null });
    expect(cfg.mode).toBe("CHOICE");
    expect(cfg.stayDaysPerMonth).toBe(28);
    expect(await code(svc.inq.submitInquiry(rentBody({ chosenStoreId: "seed_store_1" }), ctx))).toBe("STORE_CHOICE_INVALID");
    const r2 = await svc.inq.submitInquiry(rentBody({ chosenStoreId: sA }), ctx);
    expect(r2.inquiry.attribution).toEqual({ method: "CUSTOMER_CHOICE", storeId: sA });
    const row = await db.inquiry.findUniqueOrThrow({ where: { id: r2.inquiry.id } });
    expect(row.candidateStoreIds).toEqual([sB, sA]);
    expect(await db.inquiryAttributionChange.findMany({ where: { inquiryId: row.id } })).toMatchObject([{ fromStoreId: null, toStoreId: sA, method: "CUSTOMER_CHOICE" }]);
    // inactive store drops out of the candidates → back to AUTO_SINGLE
    await svc.stores.updateStore(admin, sB, { status: "CLOSED" }, "ip");
    const r3 = await svc.inq.submitInquiry(rentBody(), ctx);
    expect(r3.inquiry.attribution).toEqual({ method: "AUTO_SINGLE", storeId: sA });
    // a customer's scans on another device count too
    const cust = await db.user.create({ data: { role: "CUSTOMER", wechatId: `cust2_${Date.now()}` } });
    await svc.scan.recordScan({ code: await codeOf(sA), visitorId: vid(), userId: cust.id });
    const r4 = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: cust.id, ip: "1.1.1.1" });
    expect(r4.inquiry.attribution.storeId).toBe(sA);
    expect((await db.inquiry.findUniqueOrThrow({ where: { id: r4.inquiry.id } })).userId).toBe(cust.id);
    // evidence is append-only; the candidate snapshot cannot change
    expect(await code(db.$executeRawUnsafe(`UPDATE inquiry_attribution_changes SET reason = 'x' WHERE inquiry_id = '${row.id}'`))).toBe("IMMUTABLE_HISTORY");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM inquiry_attribution_changes WHERE inquiry_id = '${row.id}'`))).toBe("IMMUTABLE_HISTORY");
    expect(await code(db.$executeRawUnsafe(`UPDATE inquiries SET candidate_store_ids = '{}' WHERE id = '${row.id}'`))).toBe("IMMUTABLE_ATTRIBUTION");
  });

  it("stay / people / listing / consent validation", async () => {
    const ctx = () => ({ visitorId: vid(), userId: null, ip: "8.8.8.8" });
    // seed_r4: minMonths 2, maxPeople 1, extraOk false; daysPerMonth from setting
    const e = await apiErr(svc.inq.submitInquiry(rentBody({ listingId: "seed_r4", stayDays: 55 }), ctx()));
    expect([e.status, e.code, e.details]).toEqual([422, "STAY_TOO_SHORT", { minMonths: 2, minDays: 56, stayDays: 55 }]);
    expect((await svc.inq.submitInquiry(rentBody({ listingId: "seed_r4", stayDays: 56 }), ctx())).duplicate).toBe(false);
    expect((await svc.inq.submitInquiry(rentBody({ listingId: "seed_r4", stayDays: undefined, stayMonths: 2 }), ctx())).inquiry.kind).toBe("RENT");
    await svc.settings.setSetting(db, "inquiry.stay.daysPerMonth", 30, admin, { reason: "test" });
    expect(await code(svc.inq.submitInquiry(rentBody({ listingId: "seed_r4", stayDays: 56 }), ctx()))).toBe("STAY_TOO_SHORT");
    expect(await code(svc.inq.submitInquiry(rentBody({ listingId: "seed_r4", stayDays: undefined, stayMonths: 2 }), ctx()))).toBeNull();
    await svc.settings.setSetting(db, "inquiry.stay.daysPerMonth", 28, admin, { reason: "test" });
    const pe = await apiErr(svc.inq.submitInquiry(rentBody({ listingId: "seed_r4", people: 2 }), ctx()));
    expect([pe.status, pe.code]).toEqual([422, "PEOPLE_OVER_LIMIT"]);
    // seed_r1: maxPeople 2, extraOk true → accepted + flagged
    const over = await svc.inq.submitInquiry(rentBody({ people: 3 }), ctx());
    expect(over.inquiry.overPeople).toBe(true);
    // not approved / wrong section / missing fields / consent
    expect(await code(svc.inq.submitInquiry(rentBody({ listingId: "seed_r5_pending" }), ctx()))).toBe("LISTING_NOT_FOUND");
    expect(await code(svc.inq.submitInquiry(rentBody({ kind: "ESTATE" }), ctx()))).toBe("LISTING_NOT_FOUND");
    expect(await code(svc.inq.submitInquiry(rentBody({ moveIn: undefined }), ctx()))).toBe("MOVE_IN_REQUIRED");
    expect(await code(svc.inq.submitInquiry(rentBody({ moveIn: "2020-01-01" }), ctx()))).toBe("MOVE_IN_INVALID");
    expect(await code(svc.inq.submitInquiry(rentBody({ consent: false }), ctx()))).toMatch(/^ZodError/);
  });

  it("consent version / ASK / duplicate double tap", async () => {
    const c = { visitorId: vid(), userId: null, ip: "7.7.7.7" };
    expect(await code(svc.inq.submitInquiry(rentBody({ consentVersion: "old" }), c))).toBe("CONSENT_VERSION_CHANGED");
    expect(await code(svc.inq.submitInquiry({ kind: "ASK", wechatId: "wx_ask", consent: true }, c))).toBe("MESSAGE_REQUIRED");
    const ask = await svc.inq.submitInquiry({ kind: "ASK", wechatId: "wx_ask", consent: true, message: "买房流程?" }, c);
    expect(ask.inquiry.listingId).toBeNull();
    const again = await svc.inq.submitInquiry({ kind: "ASK", wechatId: "wx_ask", consent: true, message: "买房流程?" }, c);
    expect(again).toMatchObject({ duplicate: true, inquiry: { id: ask.inquiry.id } });
    const row = await db.inquiry.findUniqueOrThrow({ where: { id: ask.inquiry.id } });
    expect(row.consentVersion).toBe(await svc.settings.getSetting(db, "consent.currentVersion"));
    expect(row.consentVersion).toBe("2026-12-v3");
    // the per-kind consent text the customer agreed to is recorded (server-derived)
    expect(row.consentText).toBe("ask");
    expect(row.officeId).toBeNull();
    // a form that showed another kind's text is refused
    expect(await code(svc.inq.submitInquiry(rentBody({ consentText: "shop" }), c))).toBe("CONSENT_TEXT_CHANGED");
    expect(await code(svc.inq.submitInquiry(rentBody({ consentText: "bogus" }), c))).toMatch(/^ZodError/);
    const rent = await svc.inq.submitInquiry(rentBody({ consentText: "rent", wechatId: "wx_consent_rent" }), c);
    expect((await db.inquiry.findUniqueOrThrow({ where: { id: rent.inquiry.id } })).consentText).toBe("rent");
  });

  it("staff scoping: INTERPRETER only assigned (others 404 by id); BROKER own office; list has no PII; detail logs PII", async () => {
    const r = await svc.inq.submitInquiry(rentBody({ wechatId: "wx_scope_123" }), { visitorId: vid(), userId: null, ip: "6.6.6.6" });
    const id = r.inquiry.id;
    expect(await code(svc.inq.getInquiry(interp1, id, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.inq.getInquiry(otherBroker, id, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.inq.patchInquiry(interp1, id, { status: "CONTACTED" }, "ip"))).toBe("NOT_FOUND");
    expect((await svc.inq.listInquiries(interp1, {})).items.map((i) => i.id)).not.toContain(id);
    expect((await svc.inq.listInquiries(otherBroker, {})).items.map((i) => i.id)).not.toContain(id);
    const bl = await svc.inq.listInquiries(broker1, {});
    const item = bl.items.find((i) => i.id === id)!;
    expect(item).toBeTruthy();
    expect(JSON.stringify(item)).not.toContain("wx_scope_123");
    expect(item.store).toBeNull(); // attribution is ADMIN-only
    expect(await code(svc.inq.listInquiries(broker1, { storeId: "seed_store_1" }))).toBe("FORBIDDEN");
    expect(await code(svc.inq.listInquiries(store1, {}))).toBe("FORBIDDEN");
    // assignment (ADMIN only) opens it for the interpreter
    expect(await code(svc.inq.assignInterpreter(broker1, id, { interpreterId: interp1.id }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.inq.assignInterpreter(admin, id, { interpreterId: broker1.id }, "ip"))).toBe("NOT_INTERPRETER");
    await svc.inq.assignInterpreter(admin, id, { interpreterId: interp1.id }, "ip");
    const before = await db.piiAccessLog.count({ where: { targetType: "inquiry", targetId: id } });
    const det = await svc.inq.getInquiry(interp1, id, "ip");
    expect(det.wechatId).toBe("wx_scope_123");
    expect(det.candidateStores).toBeNull();
    expect(await db.piiAccessLog.count({ where: { targetType: "inquiry", targetId: id, actorId: interp1.id } })).toBe(1);
    expect(await db.piiAccessLog.count({ where: { targetType: "inquiry", targetId: id } })).toBe(before + 1);
    // reassign → interp1 loses access
    await svc.inq.assignInterpreter(admin, id, { interpreterId: interp2.id, note: "교대" }, "ip");
    expect(await code(svc.inq.getInquiry(interp1, id, "ip"))).toBe("NOT_FOUND");
    const adm = await svc.inq.getInquiry(admin, id, "ip");
    expect(adm.assignmentHistory!.map((a) => a.to?.id)).toEqual([interp1.id, interp2.id]);
    expect(await code(db.$executeRawUnsafe(`DELETE FROM inquiry_assignments WHERE inquiry_id = '${id}'`))).toBe("IMMUTABLE_HISTORY");
  });

  it("status transitions, 연락함, 상담 진행, memo", async () => {
    const r = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "5.5.5.5" });
    const id = r.inquiry.id;
    await svc.inq.assignInterpreter(admin, id, { interpreterId: interp1.id }, "ip");
    expect(await code(svc.inq.patchInquiry(interp1, id, { status: "CLOSED" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.inq.patchInquiry(broker1, id, { status: "CONTRACTED" }, "ip"))).toBe("FORBIDDEN");
    // 2026-12-10: only the platform side makes / records the first contact — never the broker (server-enforced)
    expect(await code(svc.inq.markContacted(broker1, id, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.inq.patchInquiry(broker1, id, { status: "CONTACTED" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.inq.patchInquiry(broker1, id, { status: "CLOSED" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.inq.patchInquiry(broker1, id, { consulted: true }, "ip"))).toBe("FIRST_CONTACT_BY_PLATFORM");
    const bv = await svc.inq.getInquiry(broker1, id, "ip");
    expect([bv.canMarkContacted, bv.allowedTransitions, bv.firstResponseAt, bv.consultedAt]).toEqual([false, [], null, null]);
    expect((await svc.inq.getInquiry(interp1, id, "ip")).canMarkContacted).toBe(true);
    const c = await svc.inq.markContacted(interp1, id, "ip");
    expect(c.status).toBe("CONTACTED");
    expect(c.firstResponseAt).not.toBeNull();
    expect(c.firstResponseBy?.id).toBe(interp1.id);
    const again = await svc.inq.markContacted(interp1, id, "ip"); // idempotent
    expect(again.firstResponseAt).toBe(c.firstResponseAt);
    expect(await code(svc.inq.patchInquiry(admin, id, { status: "NEW" }, "ip"))).toBe("INVALID_TRANSITION");
    const cons = await svc.inq.patchInquiry(broker1, id, { consulted: true, staffMemo: "12/5 방문" }, "ip");
    expect(cons.consultedAt).not.toBeNull();
    expect(cons.staffMemo).toBe("12/5 방문");
    expect((await svc.inq.patchInquiry(interp1, id, { consulted: false }, "ip")).consultedAt).toBeNull();
    expect((await svc.inq.patchInquiry(admin, id, { status: "CONTRACTED" }, "ip")).status).toBe("CONTRACTED");
    const closed = await svc.inq.patchInquiry(broker1, id, { status: "CLOSED", note: "입주 완료" }, "ip");
    expect(closed.status).toBe("CLOSED");
    expect(closed.closedAt).not.toBeNull();
    expect(closed.statusHistory.map((h) => h.to)).toEqual(["NEW", "CONTACTED", "CONTRACTED", "CLOSED"]);
    const reopened = await svc.inq.patchInquiry(admin, id, { status: "CONTACTED" }, "ip");
    expect([reopened.status, reopened.closedAt]).toEqual(["CONTACTED", null]);
  });

  it("attribution override: ADMIN only, reason required, frozen after contract confirmation (API 409 + DB trigger)", async () => {
    const sA = await newStore("ovr-A");
    const v = vid();
    await svc.scan.recordScan({ code: await codeOf(sA), visitorId: v });
    const r = await svc.inq.submitInquiry(rentBody(), { visitorId: v, userId: null, ip: "4.4.4.4" });
    const id = r.inquiry.id;
    expect(await code(svc.inq.overrideAttribution(broker1, id, { storeId: null, reason: "xx" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.inq.overrideAttribution(admin, id, { storeId: "seed_store_2" }, "ip"))).toMatch(/^ZodError/);
    expect(await code(svc.inq.overrideAttribution(admin, id, { storeId: sA, reason: "same" }, "ip"))).toBe("NO_CHANGE");
    const o = await svc.inq.overrideAttribution(admin, id, { storeId: "seed_store_2", reason: "고객 정정 요청" }, "ip");
    expect([o.store?.id, o.attributionMethod]).toEqual(["seed_store_2", "ADMIN_OVERRIDE"]);
    expect(o.attributionHistory!.map((a) => [a.from?.id ?? null, a.to?.id ?? null, a.method])).toEqual([[null, sA, "AUTO_SINGLE"], [sA, "seed_store_2", "ADMIN_OVERRIDE"]]);
    // confirmed contract → frozen
    // real flow: broker submits with a contract copy, ADMIN confirms
    const raw = await import("@/server/raw/service");
    const pdf = new TextEncoder().encode("%PDF-1.7\n" + "x".repeat(4000));
    const doc = await raw.uploadRawAsset(broker1, "seed_r1", {
      body: new ReadableStream({ start(c) { c.enqueue(pdf); c.close(); } }), name: "contract.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract",
    }, "ip");
    await svc.subs.submitContract(db, broker1, id, { dealKind: "LEASE", contractDate: "2026-12-01", deposit: 1000000, monthlyRent: 850000, leaseStart: "2027-01-10", leaseEnd: "2027-03-10", documentRawAssetId: doc.asset.id, adFeeAmount: 100_000 }, "ip");
    await svc.subs.confirmContractSubmission(db, admin, id, {}, "ip");
    expect(await code(svc.inq.overrideAttribution(admin, id, { storeId: sA, reason: "다시" }, "ip"))).toBe("PAYEE_FROZEN");
    expect(await code(db.$executeRawUnsafe(`UPDATE inquiries SET store_id = '${sA}' WHERE id = '${id}'`))).toBe("IMMUTABLE_ATTRIBUTION");
    expect((await svc.inq.getInquiry(admin, id, "ip")).attributionLocked).toBe(true);
    expect((await svc.inq.listInquiries(admin, { storeId: "seed_store_2" })).items.find((i) => i.id === id)?.contractSubmission?.status).toBe("CONFIRMED");
  });

  it("notifications: new inquiry → ADMIN (INQ_NEW_V1) + office brokers (INQ_NEW_BROKER_V1, EMAIL + KAKAO, SKIPPED without address); assignment → interpreter; delivery", async () => {
    const r = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "3.3.3.3" });
    const rows = await db.notification.findMany({ where: { relatedType: "inquiry", relatedId: r.inquiry.id, template: "INQ_NEW_V1" } });
    const admins = await db.user.findMany({ where: { role: "ADMIN", status: "ACTIVE" } });
    const brokers = await db.user.findMany({ where: { role: "BROKER", status: "ACTIVE", officeId: "seed_office_1" } });
    // 2026-12-10: the first-contact instruction (INQ_NEW_V1) goes to the platform side only
    const expected = new Set(admins.map((u) => u.id));
    expect(new Set(rows.map((x) => x.recipientUserId))).toEqual(expected);
    expect(rows).toHaveLength(expected.size * 2);
    // brokers get the informational 문의 확인 notice (no deadline, no customer data)
    const brows = await db.notification.findMany({ where: { relatedType: "inquiry", relatedId: r.inquiry.id, template: "INQ_NEW_BROKER_V1" } });
    expect(brokers.length).toBeGreaterThan(0);
    expect(new Set(brows.map((x) => x.recipientUserId))).toEqual(new Set(brokers.map((u) => u.id)));
    expect(brows).toHaveLength(brokers.length * 2);
    expect(Object.keys(brows[0]!.payload as object).sort()).toEqual(["링크", "문의종류", "물건번호", "접수시각"].sort());
    expect(JSON.stringify(brows.map((x) => x.payload))).not.toMatch(/wx_t/);
    expect(rows.filter((x) => x.recipientUserId === otherBroker.id)).toHaveLength(0);
    expect(brows.filter((x) => x.recipientUserId === otherBroker.id)).toHaveLength(0);
    const b2 = brows.filter((x) => x.recipientUserId === brokers.find((u) => !u.phone)?.id && x.channel === "KAKAO");
    expect(b2.every((x) => x.status === "SKIPPED" && x.error === "NO_MOBILE_NUMBER")).toBe(true);
    const payload = rows[0]!.payload as Record<string, unknown>;
    expect(payload.물건번호).toBe("R-00001");
    expect(payload.응답기한분).toBe(15);
    expect(JSON.stringify(rows.map((x) => x.payload))).not.toMatch(/wx_t/);
    await svc.inq.assignInterpreter(admin, r.inquiry.id, { interpreterId: interp1.id }, "ip");
    const asg = await db.notification.findMany({ where: { relatedId: r.inquiry.id, template: "INQ_ASSIGNED_V1" } });
    expect(asg.map((x) => [x.recipientUserId, x.channel, x.status]).sort()).toEqual([[interp1.id, "EMAIL", "PENDING"], [interp1.id, "KAKAO", "PENDING"]]);

    // delivery: unavailable channel waits; failures retry with backoff then FAIL
    const email = new FakeSender("fake-email");
    const senders: Senders = { EMAIL: email, KAKAO: new FakeSender("fake-kakao", false) };
    const far = new Date(Date.now() + 60_000);
    const res = await svc.notify.sendPendingNotifications({ senders, now: far, limit: 500 });
    expect(res.waiting).toEqual(["KAKAO"]);
    expect(res.sent).toBeGreaterThan(0);
    expect(email.sent.some((m) => m.text.includes("R-00001") && !m.text.includes("#{"))).toBe(true);
    // broker mail: 문의 확인, no 15-minute contact instruction
    const brokerMail = email.sent.filter((m) => m.template === "INQ_NEW_BROKER_V1");
    expect(brokerMail.length).toBeGreaterThan(0);
    expect(brokerMail.every((m) => m.text.includes("고객에게 먼저 연락하지 마시고") && !/\d+분 안에/.test(m.text))).toBe(true);
    expect(await db.notification.count({ where: { relatedId: r.inquiry.id, channel: "KAKAO", status: "PENDING" } })).toBeGreaterThan(0);
    const failing: Senders = { EMAIL: new FakeSender("down", true, true), KAKAO: new FakeSender("down-k", true, true) };
    const one = await db.notification.findFirstOrThrow({ where: { relatedId: r.inquiry.id, channel: "KAKAO", status: "PENDING" } });
    await db.notification.updateMany({ where: { status: "PENDING", id: { not: one.id } }, data: { nextAttemptAt: new Date(Date.now() + 365 * 86_400_000) } });
    let t = Date.now() + 120_000;
    for (let i = 0; i < 5; i++) {
      await svc.notify.sendPendingNotifications({ senders: failing, now: new Date(t) });
      t += 86_400_000;
      await db.notification.update({ where: { id: one.id }, data: { nextAttemptAt: new Date(t - 1000) } }).catch(() => {});
    }
    const failed = await db.notification.findUniqueOrThrow({ where: { id: one.id } });
    expect([failed.status, failed.attempts, failed.error]).toEqual(["FAILED", 5, "provider down"]);
  });

  it("notify.channels setting limits the channels", async () => {
    await svc.settings.setSetting(db, "notify.channels", ["EMAIL"], admin, { reason: "알림톡 심사 전" });
    const r = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "2.2.2.2" });
    const chans = new Set((await db.notification.findMany({ where: { relatedId: r.inquiry.id } })).map((x) => x.channel));
    expect([...chans]).toEqual(["EMAIL"]);
    await svc.settings.setSetting(db, "notify.channels", ["EMAIL", "KAKAO"], admin, { reason: "복구" });
  });

  it("15-minute reminders: overdue NEW inquiries without response, once, ADMIN only; overdue list filter", async () => {
    const old = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "1.0.0.1", now: new Date(Date.now() - 20 * 60_000) });
    const fresh = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "1.0.0.2" });
    const answered = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "1.0.0.3", now: new Date(Date.now() - 30 * 60_000) });
    await svc.inq.markContacted(admin, answered.inquiry.id, "ip");
    const overdue = (await svc.inq.listInquiries(admin, { overdue: "1", take: 200 })).items;
    expect(overdue.map((i) => i.id)).toContain(old.inquiry.id);
    expect(overdue.map((i) => i.id)).not.toContain(fresh.inquiry.id);
    expect(overdue.map((i) => i.id)).not.toContain(answered.inquiry.id);
    expect(overdue.every((i) => i.overdue)).toBe(true);
    // 자정~새벽 6시(KST)에는 재알림을 보내지 않는다 — 02:00 KST = 17:00 UTC
    const night = new Date(); night.setUTCHours(17, 0, 0, 0);
    if (night.getTime() < Date.now()) night.setUTCDate(night.getUTCDate() + 1);
    expect(await svc.notify.runInquiryReminders({ now: night })).toEqual({ due: 0, reminded: 0 });
    expect(await db.inquiry.count({ where: { reminderSentAt: { not: null } } })).toBe(0);
    const r1 = await svc.notify.runInquiryReminders({ ignoreQuietHours: true });
    expect(r1.reminded).toBeGreaterThanOrEqual(1);
    const reminded = await db.inquiry.findMany({ where: { reminderSentAt: { not: null } }, select: { id: true } });
    expect(reminded.map((x) => x.id)).toContain(old.inquiry.id);
    expect(reminded.map((x) => x.id)).not.toContain(fresh.inquiry.id);
    expect(reminded.map((x) => x.id)).not.toContain(answered.inquiry.id);
    const rows = await db.notification.findMany({ where: { relatedId: old.inquiry.id, template: "INQ_REMIND_V1" } });
    const admins = await db.user.findMany({ where: { role: "ADMIN", status: "ACTIVE" }, select: { id: true } });
    expect(new Set(rows.map((x) => x.recipientUserId))).toEqual(new Set(admins.map((a) => a.id)));
    expect((rows[0]!.payload as Record<string, number>).경과분).toBeGreaterThanOrEqual(15);
    expect((await svc.notify.runInquiryReminders({ ignoreQuietHours: true })).reminded).toBe(0); // once only
    // the reminder minutes are a setting
    await svc.settings.setSetting(db, "inquiry.reminder.minutes", 60, admin, { reason: "test" });
    expect((await svc.inq.listInquiries(admin, { overdue: "1", take: 200 })).items.map((i) => i.id)).not.toContain(old.inquiry.id);
    await svc.settings.setSetting(db, "inquiry.reminder.minutes", 15, admin, { reason: "test" });
  });

  it("contract submission → CONTRACT_SUBMITTED_V1 to ADMIN; rejection → CONTRACT_REJECTED_V1 to brokers", async () => {
    const r = await svc.inq.submitInquiry(rentBody(), { visitorId: vid(), userId: null, ip: "1.0.1.1" });
    const id = r.inquiry.id;
    const sub = await svc.subs.submitContract(db, broker1, id, { dealKind: "LEASE", contractDate: "2026-12-01", deposit: 1000000, monthlyRent: 850000, leaseStart: "2027-01-10", leaseEnd: "2027-03-10", adFeeAmount: 100_000 }, "ip");
    const s1 = await db.notification.findMany({ where: { relatedType: "contract_submission", relatedId: sub.id, template: "CONTRACT_SUBMITTED_V1" } });
    expect(s1.length).toBeGreaterThan(0);
    expect(await db.user.count({ where: { id: { in: s1.map((x) => x.recipientUserId!) }, role: { not: "ADMIN" } } })).toBe(0);
    await svc.subs.rejectContractSubmission(db, admin, id, { reason: "계약서 사본 누락" }, "ip");
    const rj = await db.notification.findMany({ where: { relatedId: sub.id, template: "CONTRACT_REJECTED_V1" } });
    expect(rj.some((x) => x.recipientUserId === broker1.id)).toBe(true);
    expect((rj[0]!.payload as Record<string, string>).반려사유).toBe("계약서 사본 누락");
    await svc.subs.patchContractSubmission(db, broker1, id, { note: "재제출" }, "ip");
    expect(await db.notification.count({ where: { relatedId: sub.id, template: "CONTRACT_SUBMITTED_V1" } })).toBe(s1.length * 2);
  });

  it("store dashboard: own store only, counts only, never commerce fields; ADMIN stats include commerce", async () => {
    const fsv = await db.productFeeSplitVersion.findFirstOrThrow({ where: { ownerType: "SHOP_ITEM", ownerId: "seed_shop_1" } });
    await db.order.create({
      data: { kind: "SHOP", category: "LUXURY", itemId: "seed_shop_1", sellerType: "SELLER", storeId: "seed_store_1", unitPrice: BigInt(1_800_000), amount: BigInt(1_800_000), feeSplitVersionId: fsv.id, feeSplitSnapshot: {}, status: "PAID", paidAt: new Date(), paidAmount: BigInt(1_800_000), confirmedAt: new Date() },
    });
    const dash = await svc.stats.storeDashboard(store1, {});
    expect(Object.keys(dash).sort()).toEqual(["consulted", "contracts", "inquiries", "period", "scans", "shares", "sharesNote", "storeCode", "storeId", "storeName", "visitors"]);
    expect(dash.storeId).toBe("seed_store_1");
    expect(JSON.stringify(dash)).not.toMatch(/commerce|luxury|travel|1800000|amount/i);
    expect(dash.shares).toEqual({ estimated: 0, confirmed: 0, paid: 0 }); // W4: own store shares (real estate only)
    expect(await code(svc.stats.storeDashboard(admin, {}))).toBe("FORBIDDEN");
    expect(await code(svc.stats.adminStoreStats(store1, "seed_store_1", {}))).toBe("FORBIDDEN");
    const full = (await svc.stats.adminStoreStats(admin, "seed_store_1", {})) as import("@/server/rbac/serializers").StoreStatsFull;
    expect(full.commerce).toMatchObject({ luxury: { count: 1, amount: 1_800_000 }, travel: { count: 0, amount: 0 } });
    expect(full.scans).toBeGreaterThanOrEqual(0);
    const own = await svc.stores.getOwnStore(store1);
    expect(own).not.toHaveProperty("bankAccount");
    expect(own).not.toHaveProperty("memo");
  });
});
