/**
 * W4 settlement audit — DB flow (independent of the implementer's tests). THROWAWAY database only
 * (`prisma migrate deploy` + `prisma db seed`); skipped unless M15_AUDIT_DATABASE_URL is set.
 * Order matters: rule changes (derive) happen in the later tests.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";
import { SPEC_BRACKETS } from "./w4-settlement-audit-engine.test";
import { confirmLegacy } from "./legacy-confirm";

const URL = process.env.M15_AUDIT_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;
let storageDir = "";

async function code(p: Promise<unknown> | (() => Promise<unknown>)): Promise<string | null> {
  try {
    await (typeof p === "function" ? p() : p);
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return /(IMMUTABLE_\w+|PAYOUT_LOCKED)/.exec(e.message)?.[0] ?? e.constructor.name;
    throw e;
  }
}
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let done = false;
  return new ReadableStream({ pull(c) { if (done) return c.close(); c.enqueue(bytes); done = true; } });
}
let seq = 0;
const PDF = () => {
  const b = new Uint8Array(3000).fill(0x42);
  b.set([..."%PDF-1.7\n"].map((c) => c.charCodeAt(0)));
  b.set([...`%audit-${Date.now()}-${++seq}`].map((c) => c.charCodeAt(0)), 16);
  return b;
};
const PERIOD = { from: "2026-10-01", to: "2027-01-31" };
type Share = { partyCode: string; amount: number; status: string; isRemainder: boolean; accountKind: string | null; accountId: string | null; note?: string | null };
type Fee = { side: string; status: string; source: string; feeAmount: number; transactionAmount: number; splits: Share[] };
const amounts = (f: Fee) => f.splits.map((s) => `${s.partyCode}${s.isRemainder ? "+r" : ""}:${s.amount}`).sort();

d("W4 settlement audit (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let S: typeof import("@/server/contracts/submissions");
  let raw: typeof import("@/server/raw/service");
  let FR: typeof import("@/server/settlement/fee-rules");
  let C: typeof import("@/server/settlement/contracts");
  let P: typeof import("@/server/settlement/payouts");
  let R: typeof import("@/server/settlement/reports");
  let PT: typeof import("@/server/settlement/party-types");
  let INQ: typeof import("@/server/inquiries/service");
  let admin: Actor, broker1: Actor, broker3: Actor, interp1: Actor, interp2: Actor, store1: Actor, store2: Actor;
  const lease = (deposit: number, monthlyRent: number | null, extra: Record<string, unknown> = {}) =>
    ({ dealKind: "LEASE", contractDate: "2026-11-20", deposit, monthlyRent, leaseStart: "2026-12-01", leaseEnd: "2027-11-30", adFeeAmount: 300_000, ...extra });

  async function newInquiry(tag: string, patch: Record<string, unknown> = {}) {
    const src = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = src as typeof src & { createdAt?: Date; updatedAt?: Date };
    void _i; void _c; void _u;
    const id = `aud_${tag}_${++seq}`;
    await db.inquiry.create({ data: { ...(rest as object), id, status: "CONTACTED", contractedAt: null, paidAt: null, deposit: null, monthlyRent: null, contractAmount: null, ...patch } as never });
    return id;
  }
  async function doc(listingId: string) {
    const pdf = PDF();
    return (await raw.uploadRawAsset(broker1, listingId, { body: streamOf(pdf), name: "c.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
  }
  async function confirmed(tag: string, body: Record<string, unknown>, opts: { paidAt?: string; listing?: string; inq?: Record<string, unknown> } = {}) {
    const listing = opts.listing ?? "seed_r1";
    const inq = await newInquiry(tag, { ...(listing !== "seed_r1" ? { targetId: listing } : {}), ...(opts.inq ?? {}) });
    const dd = await doc(listing);
    await S.submitContract(db, broker1, inq, { adFeeAmount: 300_000, ...body, documentRawAssetId: dd.id });
    const conf = await confirmLegacy(db, admin, inq); // legacy split model (before the 광고료 model of 2026-12-12)
    if (opts.paidAt) await S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: opts.paidAt, reason: "대금 집행 확인" });
    return { inq, conf, contractId: conf.contract.id, fees: conf.settlement as unknown as Fee[] };
  }
  const side = (fees: Fee[], s: string) => fees.find((f) => f.side === s)!;

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-w4-audit-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    S = await import("@/server/contracts/submissions");
    raw = await import("@/server/raw/service");
    FR = await import("@/server/settlement/fee-rules");
    C = await import("@/server/settlement/contracts");
    P = await import("@/server/settlement/payouts");
    R = await import("@/server/settlement/reports");
    PT = await import("@/server/settlement/party-types");
    INQ = await import("@/server/inquiries/service");
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    [admin, broker1, broker3, interp1, interp2, store1, store2] = await Promise.all(
      ["admin", "broker1", "broker3", "interp1", "interp2", "store1", "store2"].map((n) => u(`${n}@m15.local`)),
    );
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("A. migrated version = owner rate sheet; splits 40/40/6/14 + 60/40; FLOOR 1원; remainder → PLATFORM; SALE empty; no QR advance/guarantee left", async () => {
    const v = (await FR.getFeeRuleVersionAt(db))!;
    // v2 = owner rate sheet; v3 = owner decision 2026-12-05 (shares without payee → remainder party), same rules otherwise
    expect(v.version).toBe(3);
    expect([v.unresolvedShareTo, v.reason]).toEqual(["REMAINDER_PARTY", "사업자 결정 2026-12-05: 받을 사람 없는 몫은 플랫폼 귀속"]);
    expect((await FR.getFeeRuleVersionByNumber(db, 2))!.unresolvedShareTo).toBe("HOLD");
    const got = v.brackets
      .map((b) => [b.propertyClass, b.dealKind, Number(b.minAmount), b.maxAmount === null ? null : Number(b.maxAmount), b.rateBp, b.capAmount === null ? null : Number(b.capAmount), b.negotiable])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    expect(got).toEqual([...SPEC_BRACKETS].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    expect([v.rentMonthlyMultiplier, v.rentFallbackMultiplier, Number(v.rentFallbackThreshold), v.annualRentDivisor]).toEqual([100, 70, 50_000_000, 12]);
    expect([v.roundingMode, v.roundingUnit]).toEqual(["FLOOR", 1]);
    const rem = await db.partyType.findUniqueOrThrow({ where: { id: v.remainderPartyTypeId } });
    expect(rem.resolver).toBe("PLATFORM");
    const codes = Object.fromEntries((await db.partyType.findMany()).map((p) => [p.id, p.code]));
    const rows = v.splitRules.map((s) => `${s.dealKind}/${s.payerSide}/${codes[s.partyTypeId]}=${s.ratioBp}`).sort();
    expect(rows).toEqual(["LEASE/LANDLORD/BROKER=6000", "LEASE/LANDLORD/PLATFORM=4000", "LEASE/TENANT/BROKER=4000", "LEASE/TENANT/INTERPRETER=1400", "LEASE/TENANT/PLATFORM=4000", "LEASE/TENANT/STORE=600"]);
    expect(FR.serializeFeeRuleVersion(v).warnings).toContain("SALE_RULES_MISSING");
    // removed QR consult advance / minimum guarantee: no column, no setting, no table
    const cols = await db.$queryRawUnsafe<{ c: string }[]>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND (column_name ILIKE '%incentive%' OR column_name ILIKE '%guarantee%' OR column_name ILIKE '%consult_amount%')`);
    expect(cols).toEqual([]);
    const settings = await db.$queryRawUnsafe<{ key: string }[]>(`SELECT key FROM settings WHERE key ILIKE '%incentive%' OR key ILIKE '%guarantee%' OR key ILIKE '%consult%'`);
    expect(settings).toEqual([]);
    const tbl = await db.$queryRawUnsafe<{ t: string }[]>(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'incentives'`);
    expect(tbl).toEqual([]);
  });

  it("B. end-to-end confirm: hand-computed fees + shares (×100, ×70, 연세, remainder → platform)", async () => {
    const a = await confirmed("b1", lease(30_000_000, 250_000));
    expect(side(a.fees, "TENANT").transactionAmount).toBe(55_000_000);
    expect(amounts(side(a.fees, "TENANT"))).toEqual(["BROKER:88000", "INTERPRETER:30800", "PLATFORM:88000", "STORE:13200"]);
    expect(amounts(side(a.fees, "LANDLORD"))).toEqual(["BROKER:132000", "PLATFORM:88000"]);
    const b = await confirmed("b2", lease(3_000_000, 400_000));
    expect([side(b.fees, "TENANT").transactionAmount, side(b.fees, "TENANT").feeAmount]).toEqual([31_000_000, 155_000]);
    expect(amounts(side(b.fees, "TENANT"))).toEqual(["BROKER:62000", "INTERPRETER:21700", "PLATFORM:62000", "STORE:9300"]);
    const c = await confirmed("b3", lease(0, null, { annualRent: 6_000_000 }));
    expect([side(c.fees, "TENANT").transactionAmount, side(c.fees, "TENANT").feeAmount]).toEqual([50_000_000, 200_000]);
    const e = await confirmed("b4", lease(0, 499_999));
    expect(side(e.fees, "TENANT").feeAmount).toBe(174_999);
    expect(amounts(side(e.fees, "TENANT"))).toEqual(["BROKER:69999", "INTERPRETER:24499", "PLATFORM+r:3", "PLATFORM:69999", "STORE:10499"]);
    expect(amounts(side(e.fees, "LANDLORD"))).toEqual(["BROKER:104999", "PLATFORM+r:1", "PLATFORM:69999"]);
    for (const f of [...a.fees, ...b.fees, ...c.fees, ...e.fees]) expect(f.splits.reduce((s, x) => s + x.amount, 0)).toBe(f.feeAmount);
    // payee = frozen inquiry facts (QR store / office / interpreter)
    const st = side(a.fees, "TENANT").splits.find((s) => s.partyCode === "STORE")!;
    expect([st.accountKind, st.accountId, st.status]).toEqual(["STORE", "seed_store_1", "ESTIMATED"]);
  });

  it("C. QR attribution: ADMIN change before confirm moves the store share (history kept); after confirm PAYEE_FROZEN; no store → kept by the platform (RETAINED, UNRESOLVED_TO_PLATFORM)", async () => {
    const inq = await newInquiry("qr");
    await INQ.overrideAttribution(admin, inq, { storeId: "seed_store_2", reason: "고객 확인 결과 매장 변경" }, "ip", db);
    const h = await db.inquiryAttributionChange.findMany({ where: { inquiryId: inq } });
    expect(h.map((x) => [x.fromStoreId, x.toStoreId, x.method, x.reason])).toEqual([["seed_store_1", "seed_store_2", "ADMIN_OVERRIDE", "고객 확인 결과 매장 변경"]]);
    const dd = await doc("seed_r1");
    await S.submitContract(db, broker1, inq, { ...lease(30_000_000, 250_000), documentRawAssetId: dd.id });
    const conf = await confirmLegacy(db, admin, inq);
    const st = side(conf.settlement as unknown as Fee[], "TENANT").splits.find((s) => s.partyCode === "STORE")!;
    expect([st.accountId, st.amount]).toEqual(["seed_store_2", 13_200]);
    expect(await code(INQ.overrideAttribution(admin, inq, { storeId: "seed_store_1", reason: "다시 변경" }, "ip", db))).toBe("PAYEE_FROZEN");
    const none = await confirmed("nostore", lease(30_000_000, 250_000), { inq: { storeId: null, attributionMethod: "NONE" } });
    expect(none.conf.warnings).toEqual(expect.arrayContaining(["PAYEE_UNRESOLVED:STORE", "UNRESOLVED_TO_PLATFORM:TENANT:STORE"]));
    // owner decision 2026-12-05 (fee rule v3): no payee → the platform keeps the share
    expect(side(none.fees, "TENANT").splits.find((s) => s.partyCode === "STORE")).toMatchObject({ amount: 13_200, status: "RETAINED", accountId: null, note: "UNRESOLVED_TO_PLATFORM" });
  });

  it("D. own views: isolation per store / interpreter / office, allow-listed fields, no commerce data", async () => {
    const s1 = await R.ownSettlement(db, store1, PERIOD);
    const s2 = await R.ownSettlement(db, store2, PERIOD);
    expect(s1.items.length).toBeGreaterThan(0);
    expect(s2.items.length).toBe(1); // only the attribution-changed contract
    const s1Ids = new Set(s1.items.map((i) => i.id));
    expect(s2.items.some((i) => s1Ids.has(i.id))).toBe(false);
    const ownRows = await db.feeSplit.findMany({ where: { id: { in: [...s1Ids] } } });
    expect(ownRows.every((r) => r.accountKind === "STORE" && r.accountId === "seed_store_1")).toBe(true);
    const keys = new Set(s1.items.flatMap((i) => Object.keys(i)));
    expect([...keys].sort()).toEqual(["adFeeReceivedOn", "amount", "contractDate", "dealKind", "id", "listingNo", "payerSide", "payout", "paymentCompletedAt", "ratioBp", "settleMonth", "status"].sort());
    expect(JSON.stringify(s1)).not.toMatch(/order|product|shop|travel|commerce|feeAmount|transactionAmount|inquiryId|contractId/i);
    const i1 = await R.ownSettlement(db, interp1, PERIOD);
    expect(i1.items.length).toBeGreaterThan(0);
    expect(i1.items.every((i) => !("feeAmount" in i) && !("transactionAmount" in i))).toBe(true);
    expect((await R.ownSettlement(db, interp2, PERIOD)).items).toEqual([]);
    expect((await R.ownSettlement(db, broker3, PERIOD)).items).toEqual([]);
    const b1 = await R.ownSettlement(db, broker1, PERIOD);
    const bRows = await db.feeSplit.findMany({ where: { id: { in: b1.items.map((i) => i.id) } } });
    expect(bRows.every((r) => r.accountKind === "OFFICE" && r.accountId === broker1.officeId)).toBe(true);
    // commerce shares (order_splits) that point at store1 never show up
    const os1 = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM order_splits WHERE account_kind = 'STORE' AND account_id = 'seed_store_1'`).catch(() => [{ n: BigInt(-1) }]);
    void os1;
    expect(s1.items.every((i) => ownRows.some((r) => r.id === i.id))).toBe(true);
    for (const who of [store1, interp1, broker1]) expect(await code(R.adminSettlementSummary(db, who, { groupBy: "party" }))).toBe("FORBIDDEN");
  });

  it("E. month boundary, idempotent close, reopen, payout locks", async () => {
    const A = await confirmed("mA", lease(30_000_000, 250_000), { paidAt: "2026-10-31T23:59:59.999+09:00" });
    const Bc = await confirmed("mB", lease(30_000_000, 250_000), { paidAt: "2026-11-01T00:00:00.000+09:00" });
    const Unpaid = await confirmed("mU", lease(30_000_000, 250_000));
    const NoInt = await confirmed("mN", lease(30_000_000, 250_000), { paidAt: "2026-10-15T12:00:00+09:00", inq: { interpreterId: null } });
    // KST boundary stored in UTC
    const subA = await db.contractSubmission.findFirstOrThrow({ where: { contractId: A.contractId } });
    expect(subA.paymentCompletedAt!.toISOString()).toBe("2026-10-31T14:59:59.999Z");
    expect(await code(P.closeMonth(db, { month: "2026-10" }, admin, "ip", new Date("2026-10-31T23:59:59.999+09:00")))).toBe("MONTH_NOT_ENDED");
    const r = await P.closeMonth(db, { month: "2026-10" }, admin, "ip", new Date("2026-11-01T00:00:00.000+09:00"));
    expect(r.dueDate).toBe("2026-11-05");
    const tot = Object.fromEntries(r.payouts.map((p) => [`${p.partyCode}:${p.accountId}`, p.total]));
    // A: broker 88,000+132,000; store 13,200; interpreter 30,800. NoInt: broker 220,000, store 13,200, interpreter kept by the platform
    expect(tot).toEqual({ [`BROKER:${broker1.officeId}`]: 440_000, "STORE:seed_store_1": 26_400, [`INTERPRETER:${interp1.id}`]: 30_800 });
    expect(r.unresolvedShares).toEqual({ count: 0, amount: 0 });
    const noIntShare = await db.feeSplit.findFirstOrThrow({ where: { fee: { contractId: NoInt.contractId }, partyTypeId: "pt_interpreter" } });
    expect([noIntShare.amount, noIntShare.accountId, noIntShare.note, noIntShare.payoutId]).toEqual([BigInt(30_800), null, "UNRESOLVED_TO_PLATFORM", null]);
    for (const p of r.payouts) {
      const s = await db.feeSplit.aggregate({ where: { payoutId: p.id }, _sum: { amount: true } });
      expect(Number(s._sum.amount)).toBe(p.total);
    }
    expect(await db.feeSplit.count({ where: { fee: { contractId: { in: [Bc.contractId, Unpaid.contractId] } }, payoutId: { not: null } } })).toBe(0);
    // idempotent
    const n = await db.payout.count();
    expect(await code(P.closeMonth(db, { month: "2026-10" }, admin, "ip", new Date("2026-11-02T00:00:00+09:00")))).toBe("MONTH_ALREADY_CLOSED");
    expect(await db.payout.count()).toBe(n);
    // reopen with no change → same totals, twice
    for (const k of [1, 2]) {
      const re = await P.closeMonth(db, { month: "2026-10", reopen: true }, admin, "ip", new Date("2026-11-02T00:00:00+09:00"));
      expect(Object.fromEntries(re.payouts.map((p) => [`${p.partyCode}:${p.accountId}`, p.total]))).toEqual(tot);
      expect(re.closing.reopenCount).toBe(k);
      expect(re.payouts.every((p) => p.seq === 1 && p.status === "PENDING")).toBe(true);
    }
    expect(await db.payout.count()).toBe(n);
    // locks while PENDING
    const inPayout = await db.feeSplit.findFirstOrThrow({ where: { fee: { contractId: A.contractId }, payoutId: { not: null } } });
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET amount = amount + 1 WHERE id = '${inPayout.id}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM fee_splits WHERE id = '${inPayout.id}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`UPDATE brokerage_fees SET fee_amount = 1 WHERE contract_id = '${A.contractId}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`UPDATE contracts SET fee_rule_snapshot = '{}'::jsonb WHERE id = '${A.contractId}'`))).toBe("IMMUTABLE_SNAPSHOT");
    expect(await code(S.patchContractSubmission(db, admin, A.inq, { paymentCompletedAt: null, reason: "취소" }))).toBe("PAYOUT_LOCKED");
    expect(await code(S.patchContractSubmission(db, admin, A.inq, { paymentCompletedAt: "2026-11-02T00:00:00+09:00", reason: "x" }))).toBe("PAYOUT_LOCKED");
    expect(await code(C.setContractOverride(db, A.contractId, null, "x", admin))).toBe("PAYOUT_LOCKED");
    expect(await code(C.applyCurrentRulesToContract(db, A.contractId, "x", admin))).toBe("PAYOUT_LOCKED");
    // a not-yet-closed contract may still move month (B: Nov → still Nov, Unpaid → paid in Nov)
    await S.patchContractSubmission(db, admin, Unpaid.inq, { paymentCompletedAt: "2026-11-30T23:59:59.999+09:00", reason: "집행" });
    // pay → final
    const sp = r.payouts.find((p) => p.partyCode === "STORE")!;
    const spNow = (await P.listPayouts(db, { month: "2026-10" })).payouts.find((p) => p.partyCode === "STORE")!;
    void sp;
    await P.payPayout(db, spNow.id, { paidAt: "2026-11-04T10:00:00+09:00", bankRef: "audit-1" }, admin);
    expect(await code(db.$executeRawUnsafe(`UPDATE payouts SET status = 'PENDING' WHERE id = '${spNow.id}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET payout_id = NULL WHERE payout_id = '${spNow.id}'`))).toBe("PAYOUT_LOCKED");
    const re3 = await P.closeMonth(db, { month: "2026-10", reopen: true }, admin, "ip", new Date("2026-11-04T11:00:00+09:00"));
    expect(re3.payouts.filter((p) => p.partyCode === "STORE").map((p) => [p.status, p.total, p.seq])).toEqual([["PAID", 26_400, 1]]);
    // November: B (00:00:00.000 KST) + Unpaid (23:59:59.999 KST) are November
    const nov = await P.closeMonth(db, { month: "2026-11" }, admin, "ip", new Date("2026-12-01T00:00:00+09:00"));
    expect(nov.dueDate).toBe("2026-12-05");
    expect(nov.payouts.find((p) => p.partyCode === "STORE")!.total).toBe(26_400);
  });

  it("F. SALE: RULES_MISSING; negotiable sale needs agreed rate (legacy split only); apply-current-rules needs a reason and rules; history kept", async () => {
    expect(await code(async () => {
      const inq = await newInquiry("s1b", { kind: "ESTATE", targetId: "seed_e1" });
      const dd = await doc("seed_e1");
      // 2026-12-12: the brokerage fee is a reference → submit is fine without an agreed rate (computed at the max);
      // a legacy split confirm still needs the agreed rate
      await S.submitContract(db, broker1, inq, { dealKind: "SALE", contractDate: "2026-11-20", salePrice: 1_000_000_000, documentRawAssetId: dd.id, adFeeAmount: 1_000_000 });
      await confirmLegacy(db, admin, inq);
    })).toBe("AGREED_RATE_REQUIRED");
    const s = await confirmed("sale", { dealKind: "SALE", contractDate: "2026-11-20", salePrice: 49_999_999, paymentCompletedAt: "2026-11-21T10:00:00+09:00" }, { listing: "seed_e1", inq: { kind: "ESTATE" } });
    expect(s.conf.warnings).toEqual(expect.arrayContaining(["SALE_RULES_MISSING", "RULES_MISSING:BUYER", "RULES_MISSING:SELLER"]));
    expect(s.fees.map((f) => [f.side, f.status, f.feeAmount, f.splits.length])).toEqual([["BUYER", "RULES_MISSING", 250_000, 0], ["SELLER", "RULES_MISSING", 250_000, 0]]);
    expect(await code(C.applyCurrentRulesToContract(db, s.contractId, "적용", admin))).toBe("RULES_MISSING_IN_CURRENT");
    await FR.deriveFeeRuleVersionFromBody(db, {
      reason: "매매 배분 규칙 입력", changes: { splitGroups: [
        { dealKind: "SALE", payerSide: "BUYER", rows: [{ partyTypeId: "pt_broker", ratioBp: 5000 }, { partyTypeId: "pt_platform", ratioBp: 5000 }] },
        { dealKind: "SALE", payerSide: "SELLER", rows: [{ partyTypeId: "pt_broker", ratioBp: 6000 }, { partyTypeId: "pt_platform", ratioBp: 3000 }, { partyTypeId: "pt_store", ratioBp: 1000 }] },
      ] },
    }, admin);
    expect((await db.brokerageFee.findMany({ where: { contractId: s.contractId } })).every((f) => f.status === "RULES_MISSING")).toBe(true);
    expect(await code(C.applyCurrentRulesToContract(db, s.contractId, "   ", admin))).toBe("OVERRIDE_REASON_REQUIRED");
    const { reasonBodySchema } = await import("@/server/settlement/schemas");
    expect(reasonBodySchema.safeParse({ reason: "  " }).success).toBe(false);
    await C.applyCurrentRulesToContract(db, s.contractId, "매매 규칙 입력 후 적용", admin);
    const det = await R.adminSettlementContract(db, admin, s.contractId);
    const fees = det.fees as unknown as Fee[];
    expect(amounts(side(fees, "BUYER"))).toEqual(["BROKER:125000", "PLATFORM:125000"]);
    expect(amounts(side(fees, "SELLER"))).toEqual(["BROKER:150000", "PLATFORM:75000", "STORE:25000"]);
    expect(det.feeRuleVersion).toBe(3);
    expect(det.overrideHistory.map((h) => h.reason)).toEqual(["매매 규칙 입력 후 적용"]);
    const snap = (await db.contract.findUniqueOrThrow({ where: { id: s.contractId } })).feeRuleSnapshot as { splits: { dealKind: string }[] };
    expect(snap.splits.some((x) => x.dealKind === "SALE")).toBe(false);
  });

  it("G. settings validation: Σ≠100% refused, overlap refused, backdating refused, empty reason refused, versions immutable", async () => {
    const tenant = (r: [string, number][]) => ({ dealKind: "LEASE", payerSide: "TENANT", rows: r.map(([partyTypeId, ratioBp]) => ({ partyTypeId, ratioBp })) });
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "x", changes: { splitGroups: [tenant([["pt_broker", 4000], ["pt_platform", 4000], ["pt_store", 600], ["pt_interpreter", 1399]])] } }, admin))).toBe("SPLIT_SUM_INVALID");
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "x", changes: { splitGroups: [tenant([["pt_broker", 4000], ["pt_platform", 4000], ["pt_store", 600], ["pt_interpreter", 1401]])] } }, admin))).toBe("SPLIT_SUM_INVALID");
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "x", changes: { bracketGroups: [{ propertyClass: "HOUSING", dealKind: "LEASE", rows: [
      { minAmount: 0, maxAmount: 60_000_000, rateBp: 50, capAmount: 200_000 }, { minAmount: 50_000_000, maxAmount: null, rateBp: 40, capAmount: null }] }] } }, admin))).toBe("BRACKET_OVERLAP");
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "x", effectiveFrom: "2026-01-01T00:00:00+09:00", changes: { note: "x" } }, admin))).toBe("EFFECTIVE_FROM_IN_PAST");
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: " ", changes: { note: "x" } }, admin))).toBe("ZodError");
    const v = (await FR.getFeeRuleVersionAt(db))!;
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_split_rules SET ratio_bp = 1 WHERE version_id = '${v.id}'`))).toMatch(/IMMUTABLE_/);
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_rule_versions SET rounding_unit = 10 WHERE id = '${v.id}'`))).toMatch(/IMMUTABLE_/);
  });

  it("H. snapshot: new party type + changed ratios/brackets apply to NEW contracts only; old contract amounts unchanged (even after rebuild)", async () => {
    const old = await confirmed("snapOld", lease(30_000_000, 250_000));
    const before = await db.feeSplit.findMany({ where: { fee: { contractId: old.contractId } }, orderBy: { id: "asc" }, select: { id: true, amount: true, partyTypeId: true } });
    const pt = await PT.createPartyType(db, { code: "AUDIT_RESERVE", nameKo: "감사용 적립", resolver: "PLATFORM", sort: 50 }, admin);
    const v = await FR.deriveFeeRuleVersionFromBody(db, {
      reason: "감사: 비율·구간 변경",
      changes: {
        splitGroups: [
          { dealKind: "LEASE", payerSide: "TENANT", rows: [{ partyTypeId: "pt_broker", ratioBp: 3000 }, { partyTypeId: "pt_platform", ratioBp: 3500 }, { partyTypeId: "pt_store", ratioBp: 1000 }, { partyTypeId: "pt_interpreter", ratioBp: 1500 }, { partyTypeId: pt.id, ratioBp: 1000 }] },
          { dealKind: "LEASE", payerSide: "LANDLORD", rows: [{ partyTypeId: "pt_broker", ratioBp: 5000 }, { partyTypeId: "pt_platform", ratioBp: 5000 }] },
        ],
        bracketGroups: [{ propertyClass: "HOUSING", dealKind: "LEASE", rows: [
          { minAmount: 0, maxAmount: 50_000_000, rateBp: 50, capAmount: 200_000 }, { minAmount: 50_000_000, maxAmount: 100_000_000, rateBp: 50, capAmount: null },
          { minAmount: 100_000_000, maxAmount: null, rateBp: 30, capAmount: null }] }],
        rentFormula: { monthlyMultiplier: 90 },
      },
    }, admin);
    expect(v.version).toBe(6); // v4 = draft (2021 national caps, migration 20261222100000), v5 = test F
    // old contract: untouched rows, and an explicit rebuild still uses its own snapshot
    await C.setContractOverride(db, old.contractId, null, "재계산 확인", admin);
    const after = await db.feeSplit.findMany({ where: { fee: { contractId: old.contractId } }, select: { amount: true, partyTypeId: true } });
    const norm = (xs: { amount: bigint; partyTypeId: string }[]) => xs.map((x) => `${x.partyTypeId}:${x.amount}`).sort();
    expect(norm(after)).toEqual(norm(before));
    expect((await db.brokerageFee.findMany({ where: { contractId: old.contractId } })).map((f) => Number(f.feeAmount))).toEqual([220_000, 220_000]);
    // new contract: 30M + 250k × 90 = 52.5M → 0.5% (no cap) = 262,500
    const nw = await confirmed("snapNew", lease(30_000_000, 250_000));
    const t = side(nw.fees, "TENANT");
    expect([t.transactionAmount, t.feeAmount]).toEqual([52_500_000, 262_500]);
    expect(amounts(t)).toEqual(["AUDIT_RESERVE:26250", "BROKER:78750", "INTERPRETER:39375", "PLATFORM:91875", "STORE:26250"]);
    expect(amounts(side(nw.fees, "LANDLORD"))).toEqual(["BROKER:131250", "PLATFORM:131250"]);
    expect(t.splits.find((s) => s.partyCode === "AUDIT_RESERVE")!.status).toBe("RETAINED");
    // deactivated party type cannot be used in new rules
    await PT.patchPartyType(db, pt.id, { active: false }, admin);
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "x", changes: { splitGroups: [{ dealKind: "LEASE", payerSide: "LANDLORD", rows: [{ partyTypeId: pt.id, ratioBp: 10000 }] }] } }, admin))).toBe("PARTY_TYPE_INACTIVE");
  });

  it("I. [FIXED] contract override must reject payee accounts that do not exist or do not match the party type", async () => {
    const x = await confirmed("ovacc", lease(30_000_000, 250_000));
    const rows = (store: Record<string, unknown>, platform: Record<string, unknown> = {}) => [
      { payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 4000 }, { payerSide: "TENANT", partyTypeId: "pt_platform", ratioBp: 4000, ...platform },
      { payerSide: "TENANT", partyTypeId: "pt_store", ratioBp: 600, ...store }, { payerSide: "TENANT", partyTypeId: "pt_interpreter", ratioBp: 1400 },
    ];
    const r1 = await code(C.setContractOverride(db, x.contractId, { splits: rows({ accountKind: "STORE", accountId: "no_such_store" }) }, "감사", admin));
    const r2 = await code(C.setContractOverride(db, x.contractId, { splits: rows({ accountKind: "USER", accountId: broker1.id }) }, "감사", admin));
    const r3 = await code(C.setContractOverride(db, x.contractId, { splits: rows({}, { accountKind: "STORE", accountId: "seed_store_2" }) }, "감사", admin));
    // null = accepted. Expected: all three refused (unknown account / STORE party paid to a USER / PLATFORM party paid to a store)
    expect({ unknownAccount: r1, kindMismatch: r2, platformWithAccount: r3 }).toEqual({ unknownAccount: "ACCOUNT_NOT_FOUND", kindMismatch: "ACCOUNT_KIND_MISMATCH", platformWithAccount: "ACCOUNT_NOT_ALLOWED" });
  });

  it("J. [FIXED] payment time change racing a month close must not leave a share in a payout of another month", async () => {
    const x = await confirmed("race", lease(30_000_000, 250_000), { paidAt: "2026-09-10T10:00:00+09:00" });
    await Promise.allSettled([
      P.closeMonth(db, { month: "2026-09" }, admin, "ip", new Date("2026-10-02T00:00:00+09:00")),
      S.patchContractSubmission(db, admin, x.inq, { paymentCompletedAt: "2026-10-01T10:00:00+09:00", reason: "race" }),
    ]);
    const sub = await db.contractSubmission.findFirstOrThrow({ where: { contractId: x.contractId } });
    const months = await db.payout.findMany({ where: { feeSplits: { some: { fee: { contractId: x.contractId } } } }, select: { month: true } });
    const { kstMonthOf } = await import("@/server/settlement/months");
    for (const m of months) expect(m.month).toBe(kstMonthOf(sub.paymentCompletedAt!));
  });
});
