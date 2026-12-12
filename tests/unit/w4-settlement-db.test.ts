/**
 * W4 settlement engine — DB flow. LEGACY model: contracts confirmed before the 광고료 model (owner decision 2026-12-12)
 * keep their brokerage-fee split; they are built here with confirmLegacy (the ad-fee model: realestate-ad-fee-db). THROWAWAY database only (`prisma migrate deploy` + `prisma db seed`), skipped unless
 * M15_TEST_DATABASE_URL is set. Creates its own inquiries / fee rule versions / payouts — run it on a fresh DB:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_tmp_xxx npx vitest run tests/unit/w4-settlement-db.test.ts
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";
import { confirmLegacy } from "./legacy-confirm";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;
let storageDir = "";

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return /(IMMUTABLE_\w+|PAYOUT_LOCKED)/.exec(e.message)?.[0] ?? e.constructor.name + ":" + e.message.slice(0, 400);
    throw e;
  }
}
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let done = false;
  return new ReadableStream({ pull(c) { if (done) return c.close(); c.enqueue(bytes); done = true; } });
}
let pdfSeq = 0;
const PDF = (n: number) => {
  const b = new Uint8Array(n).fill(0x41);
  b.set([..."%PDF-1.7\n"].map((c) => c.charCodeAt(0)));
  b.set([...`%w4-${Date.now()}-${++pdfSeq}`].map((c) => c.charCodeAt(0)), 16);
  return b;
};
const PERIOD = { from: "2026-11-01", to: "2027-01-31" };

type Fee = { side: string; status: string; source: string; feeAmount: number; brokerVatAmount: number | null; transactionAmount: number; basis: Record<string, unknown> | null; lines: string[]; splits: { partyCode: string; amount: number; status: string; isRemainder: boolean; accountKind: string | null; accountId: string | null; note?: string | null }[] };
const byCode = (f: Fee) => Object.fromEntries(f.splits.filter((s) => !s.isRemainder).map((s) => [s.partyCode, s.amount]));

d("W4 settlement engine (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let S: typeof import("@/server/contracts/submissions");
  let raw: typeof import("@/server/raw/service");
  let FR: typeof import("@/server/settlement/fee-rules");
  let C: typeof import("@/server/settlement/contracts");
  let P: typeof import("@/server/settlement/payouts");
  let R: typeof import("@/server/settlement/reports");
  let admin: Actor, broker1: Actor, broker3: Actor, interp: Actor, store: Actor;
  const lease = (deposit: number, monthlyRent: number | null, extra: Record<string, unknown> = {}) =>
    ({ dealKind: "LEASE", contractDate: "2026-12-01", deposit, monthlyRent, leaseStart: "2026-12-05", leaseEnd: "2027-06-05", adFeeAmount: 300_000, ...extra });

  async function newInquiry(tag: string, patch: Record<string, unknown> = {}) {
    const src = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = src as typeof src & { createdAt?: Date; updatedAt?: Date };
    void _i; void _c; void _u;
    const id = `w4_${tag}_${Date.now()}_${++pdfSeq}`;
    await db.inquiry.create({ data: { ...(rest as object), id, status: "CONTACTED", contractedAt: null, paidAt: null, deposit: null, monthlyRent: null, contractAmount: null, ...patch } as never });
    return id;
  }
  async function contractDoc(listingId = "seed_r1") {
    const pdf = PDF(4000);
    return (await raw.uploadRawAsset(broker1, listingId, { body: streamOf(pdf), name: "계약서.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
  }
  /** submit + confirm a lease on seed_r1; optional payment time (ADMIN records it after confirm) */
  async function confirmedLease(tag: string, body: Record<string, unknown>, paidAt?: string) {
    const inq = await newInquiry(tag);
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, { ...body, documentRawAssetId: doc.id });
    const conf = await confirmLegacy(db, admin, inq);
    if (paidAt) await S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: paidAt, reason: "대금 집행 확인" });
    return { inq, conf, contractId: conf.contract.id };
  }

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-w4-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    S = await import("@/server/contracts/submissions");
    raw = await import("@/server/raw/service");
    FR = await import("@/server/settlement/fee-rules");
    C = await import("@/server/settlement/contracts");
    P = await import("@/server/settlement/payouts");
    R = await import("@/server/settlement/reports");
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    broker3 = await u("broker3@m15.local");
    interp = await u("interp1@m15.local");
    store = await u("store1@m15.local");
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("migration: owner rate sheet is the version in force (v1 kept as history), divisor 12, note kept", async () => {
    const v = (await FR.getFeeRuleVersionAt(db))!;
    expect(v.version).toBeGreaterThanOrEqual(2);
    expect(v.note).toContain("제주특별자치도 조례 원문 대조 필요");
    expect([v.annualRentDivisor, v.officetelMaxAreaM2, v.rentMonthlyMultiplier, v.rentFallbackMultiplier, Number(v.rentFallbackThreshold)]).toEqual([12, 85, 100, 70, 50_000_000]);
    expect(v.brackets).toHaveLength(14);
    expect(v.brackets.filter((b) => b.negotiable).map((b) => `${b.propertyClass}/${b.dealKind}/${b.rateBp}`).sort()).toEqual(["HOUSING/LEASE/80", "HOUSING/SALE/90", "OTHER/LEASE/90", "OTHER/SALE/90"]);
    const hl = v.brackets.filter((b) => b.propertyClass === "HOUSING" && b.dealKind === "LEASE").map((b) => [Number(b.minAmount), b.maxAmount === null ? null : Number(b.maxAmount), b.rateBp, b.capAmount === null ? null : Number(b.capAmount)]);
    expect(hl).toEqual([[0, 50_000_000, 50, 200_000], [50_000_000, 100_000_000, 40, 300_000], [100_000_000, 300_000_000, 30, null], [300_000_000, 600_000_000, 40, null], [600_000_000, null, 80, null]]);
    expect(v.splitRules.filter((s) => s.dealKind === "SALE")).toEqual([]);
    expect(v.splitRules.filter((s) => s.dealKind === "LEASE")).toHaveLength(6);
    const v1 = await FR.getFeeRuleVersionByNumber(db, 1);
    expect(v1?.brackets.length).toBe(1);
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_brackets SET negotiable = false WHERE version_id = '${v.id}'`))).toBe("IMMUTABLE_VERSION");
  });

  it("worked example: confirm persists fees + shares (120,000/120,000/18,000/42,000; landlord 180,000/120,000), ESTIMATED until paid", async () => {
    const { conf, inq } = await confirmedLease("we", lease(10_000_000, 650_000));
    const fees = conf.settlement as unknown as Fee[];
    const t = fees.find((f) => f.side === "TENANT")!;
    const l = fees.find((f) => f.side === "LANDLORD")!;
    expect([t.transactionAmount, t.feeAmount, t.status, t.source]).toEqual([75_000_000, 300_000, "OK", "RULES"]);
    expect(byCode(t)).toEqual({ BROKER: 120_000, PLATFORM: 120_000, STORE: 18_000, INTERPRETER: 42_000 });
    expect(byCode(l)).toEqual({ BROKER: 180_000, PLATFORM: 120_000 });
    expect(t.splits.find((s) => s.partyCode === "STORE")).toMatchObject({ accountKind: "STORE", accountId: "seed_store_1", status: "ESTIMATED" });
    expect(t.splits.find((s) => s.partyCode === "PLATFORM")!.status).toBe("RETAINED");
    expect(t.lines.join("\n")).toContain("한도액 300,000원");
    // confirmed contract carries frozen fee inputs; DB refuses changes
    const c = await db.contract.findUniqueOrThrow({ where: { id: conf.contract.id } });
    expect(c.feeInputs).toMatchObject({ propertyClass: "HOUSING", paySides: ["TENANT", "LANDLORD"], brokerVatBp: null });
    expect(await code(db.$executeRawUnsafe(`UPDATE contracts SET fee_inputs = '{}'::jsonb WHERE id = '${c.id}'`))).toBe("IMMUTABLE_SNAPSHOT");
    // GET: broker sees fees + only the office's shares
    const g = await S.getContractSubmission(db, broker1, inq);
    const gt = (g.settlement as unknown as Fee[]).find((f) => f.side === "TENANT")!;
    expect(gt.feeAmount).toBe(300_000);
    expect(gt.splits.map((s) => s.partyCode)).toEqual(["BROKER"]);
    expect(g.feePreview).toBeNull();
  });

  it("own views: store / interpreter / broker see only their own shares; other office sees nothing; no commerce fields", async () => {
    const st = await R.ownSettlement(db, store, PERIOD);
    expect(st.accountKind).toBe("STORE");
    expect(st.items.length).toBeGreaterThan(0);
    expect(st.items.every((i) => i.amount === 18_000 && i.status === "ESTIMATED")).toBe(true);
    expect(JSON.stringify(st)).not.toMatch(/feeAmount|transactionAmount|commerce|luxury|travel|shop/i);
    const it1 = await R.ownSettlement(db, interp, PERIOD);
    expect(it1.items.every((i) => i.amount === 42_000)).toBe(true);
    const b1 = await R.ownSettlement(db, broker1, PERIOD);
    expect(b1.items.some((i) => i.amount === 180_000)).toBe(true);
    expect(b1.items[0]).toHaveProperty("feeAmount");
    expect((await R.ownSettlement(db, broker3, PERIOD)).items).toEqual([]);
    expect(await code(R.ownSettlement(db, admin, PERIOD))).toBe("FORBIDDEN");
    expect(await code(R.adminSettlementSummary(db, store, { groupBy: "party" }))).toBe("FORBIDDEN");
  });

  it("preview / submit validation: agreed rate (negotiable), officetel qualification, paying sides, 연세", async () => {
    // officetel listing (seed_r2: 20㎡)
    await db.listing.update({ where: { id: "seed_r2" }, data: { objType: "OFFICETEL" } });
    const inq = await newInquiry("ot", { targetId: "seed_r2" });
    const doc = await contractDoc("seed_r2");
    const base = { ...lease(10_000_000, 650_000), documentRawAssetId: doc.id };
    expect(await code(S.submitContract(db, broker1, inq, base))).toBe("OFFICETEL_QUALIFICATION_REQUIRED");
    // unqualified officetel → OTHER (0.9% 이내 협의). The brokerage fee is a reference now: no agreed rate → computed at the max
    const atMax = await S.previewContractFee(db, broker1, inq, { ...base, officetelQualified: false });
    expect(atMax.sides.map((s) => [s.side, s.feeAmount, s.atMaxReference])).toEqual([["TENANT", 675_000, true], ["LANDLORD", 675_000, true]]);
    expect(await code(S.submitContract(db, broker1, inq, { ...base, officetelQualified: false, agreedRateBp: { TENANT: 91, LANDLORD: 90 } }))).toBe("AGREED_RATE_EXCEEDS_MAX");
    expect(await code(S.submitContract(db, broker1, inq, { ...base, officetelQualified: false, feeCollectedFrom: "TENANT", agreedRateBp: { LANDLORD: 50 } }))).toBe("AGREED_RATE_SIDE_INVALID");
    expect(await code(S.submitContract(db, broker1, inq, { ...base, feeCollectedFrom: "BUYER", officetelQualified: true }))).toBe("FEE_COLLECTED_FROM_INVALID");
    const pv = await S.previewContractFee(db, broker1, inq, { ...base, officetelQualified: false, agreedRateBp: { TENANT: 90, LANDLORD: 50 } });
    expect(pv.propertyClass).toBe("OTHER");
    expect(pv.sides.map((s) => [s.side, s.feeAmount, s.negotiable])).toEqual([["TENANT", 675_000, true], ["LANDLORD", 375_000, true]]);
    expect(pv.sides[0]!.shares).toBeNull(); // reference fee: never split
    expect(pv.adFee).toMatchObject({ amount: 300_000, vatAmount: 30_000, total: 330_000, shares: null }); // broker: no share detail
    await S.submitContract(db, broker1, inq, { ...base, officetelQualified: false, agreedRateBp: { TENANT: 90, LANDLORD: 50 } });
    const g = await S.getContractSubmission(db, admin, inq);
    expect(g.officetel).toMatchObject({ suggested: true, maxAreaM2: 85 });
    expect((g.feePreview as unknown as { adFee: { shares: unknown[] } }).adFee.shares.length).toBe(3); // ADMIN preview: ad fee split
    // broker confirms the residential requirements → OFFICETEL 0.4% (agreed rate above 0.4% now refused)
    expect(await code(S.patchContractSubmission(db, broker1, inq, { officetelQualified: true }))).toBe("AGREED_RATE_EXCEEDS_MAX");
    await S.patchContractSubmission(db, broker1, inq, { officetelQualified: true, agreedRateBp: null });
    const conf = await confirmLegacy(db, admin, inq);
    const fees = conf.settlement as unknown as Fee[];
    expect(fees.map((f) => [f.side, f.feeAmount])).toEqual([["TENANT", 300_000], ["LANDLORD", 300_000]]);
    expect((await db.brokerageFee.findFirstOrThrow({ where: { contractId: conf.contract.id } })).propertyClass).toBe("OFFICETEL");
    await db.listing.update({ where: { id: "seed_r2" }, data: { objType: "MULTI_HOUSEHOLD" } });
  });

  it("연세 + tenant-only fee + broker VAT: VAT shown, not split", async () => {
    expect(await code(S.submitContract(db, broker1, await newInquiry("both"), { ...lease(10_000_000, 650_000), annualRent: 7_800_000 }))).toBe("RENT_BOTH_GIVEN");
    const { conf } = await confirmedLease("yr", { ...lease(10_000_000, null), annualRent: 7_800_000, feeCollectedFrom: "TENANT", brokerVatIncluded: true });
    const fees = conf.settlement as unknown as Fee[];
    expect(fees).toHaveLength(1);
    const t = fees[0]!;
    expect([t.side, t.transactionAmount, t.feeAmount, t.brokerVatAmount]).toEqual(["TENANT", 75_000_000, 300_000, 30_000]);
    expect(t.basis).toMatchObject({ annualRent: 7_800_000, annualRentDivisor: 12, monthlyRent: 650_000 });
    expect(t.splits.reduce((a, s) => a + s.amount, 0)).toBe(300_000);
    expect(t.lines[0]).toBe("연세 7,800,000원 ÷ 12 = 월세 650,000원 (원 미만 절사)");
    expect(conf.submission).toMatchObject({ annualRent: 7_800_000, monthlyRent: null, feeCollectedFrom: "TENANT", brokerVatIncluded: true });
  });

  it("monthly closing: KST month boundary, idempotent close, payouts per party+account, due date, pay → locked, reopen", async () => {
    const A = await confirmedLease("A", lease(10_000_000, 650_000), "2026-11-30T23:59:59.999+09:00");
    const Bc = await confirmedLease("B", lease(10_000_000, 650_000), "2026-12-01T00:00:00.000+09:00");
    const after = new Date("2026-12-02T10:00:00+09:00");
    expect(await code(P.closeMonth(db, { month: "2026-12" }, admin, "ip", new Date("2026-12-31T23:59:59.999+09:00")))).toBe("MONTH_NOT_ENDED");
    expect(await code(P.closeMonth(db, { month: "2026-13" }, admin, "ip", after))).toBe("BAD_MONTH");
    const r = await P.closeMonth(db, { month: "2026-11" }, admin, "ip", after);
    expect(r.dueDate).toBe("2026-12-05");
    expect(r.dueDateWeekend).toBe(true);
    const totals = Object.fromEntries(r.payouts.map((p) => [p.partyCode, p.total]));
    expect(totals).toEqual({ BROKER: 300_000, STORE: 18_000, INTERPRETER: 42_000 }); // only A (B is December); platform keeps its share
    expect(r.payouts.every((p) => p.status === "PENDING" && p.seq === 1 && p.dueDate === "2026-12-05")).toBe(true);
    const aSplits = await db.feeSplit.findMany({ where: { fee: { contractId: A.contractId } } });
    expect(aSplits.filter((s) => s.accountId).every((s) => s.payoutId)).toBe(true);
    expect(await db.feeSplit.count({ where: { fee: { contractId: Bc.contractId }, payoutId: { not: null } } })).toBe(0);
    // idempotent: closing again is refused and creates nothing
    const n = await db.payout.count();
    expect(await code(P.closeMonth(db, { month: "2026-11" }, admin, "ip", after))).toBe("MONTH_ALREADY_CLOSED");
    expect(await db.payout.count()).toBe(n);
    const dec = await P.listPayouts(db, { month: "2026-12" });
    expect(dec.closing).toBeNull();
    expect(dec.notInPayout.amount).toBeGreaterThanOrEqual(360_000);
    // payment time of a contract in a payout can no longer change
    expect(await code(S.patchContractSubmission(db, admin, A.inq, { paymentCompletedAt: "2026-11-29T10:00:00+09:00", reason: "x" }))).toBe("PAYOUT_LOCKED");
    expect(await code(C.setContractOverride(db, A.contractId, { splits: [{ payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 10000 }] }, "test", admin))).toBe("PAYOUT_LOCKED");
    // pay the store payout → final
    const sp = r.payouts.find((p) => p.partyCode === "STORE")!;
    expect(await code(P.payPayout(db, sp.id, { paidAt: "2099-01-01T00:00:00+09:00", bankRef: "x" }, admin))).toBe("PAID_AT_IN_FUTURE");
    const paid = await P.payPayout(db, sp.id, { paidAt: "2026-12-02T09:00:00+09:00", bankRef: "농협 123", memo: "11월분" }, admin);
    expect(paid).toMatchObject({ status: "PAID", bankRef: "농협 123", total: 18_000 });
    expect(await code(P.payPayout(db, sp.id, { paidAt: "2026-12-02T09:00:00+09:00", bankRef: "again" }, admin))).toBe("PAYOUT_ALREADY_PAID");
    expect(await code(db.$executeRawUnsafe(`UPDATE payouts SET total = 1 WHERE id = '${sp.id}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM payouts WHERE id = '${sp.id}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET amount = 1 WHERE payout_id = '${sp.id}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET payout_id = NULL WHERE payout_id = '${sp.id}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM brokerage_fees WHERE contract_id = '${A.contractId}'`))).toBe("PAYOUT_LOCKED");
    const st = await R.ownSettlement(db, store, PERIOD);
    expect(st.items.filter((i) => i.status === "PAID").map((i) => i.amount)).toEqual([18_000]);
    expect(st.items.find((i) => i.status === "PAID")!.payout).toMatchObject({ month: "2026-11", status: "PAID" });
    // late payment into the closed month → reopen: PENDING payouts rebuilt, PAID kept, store gets seq 2
    const Cc = await confirmedLease("C", lease(10_000_000, 650_000), "2026-11-20T10:00:00+09:00");
    const nov = await P.listPayouts(db, { month: "2026-11" });
    expect(nov.notInPayout.count).toBeGreaterThan(0);
    const re = await P.closeMonth(db, { month: "2026-11", reopen: true }, admin, "ip", after);
    expect(re.removedPendingPayouts).toBe(2);
    const t2 = re.payouts.map((p) => [p.partyCode, p.seq, p.total, p.status]).sort();
    expect(t2).toEqual([["BROKER", 1, 600_000, "PENDING"], ["INTERPRETER", 1, 84_000, "PENDING"], ["STORE", 1, 18_000, "PAID"], ["STORE", 2, 18_000, "PENDING"]].sort());
    expect(re.closing.reopenCount).toBe(1);
    expect(await db.feeSplit.count({ where: { fee: { contractId: Cc.contractId }, accountId: { not: null }, payoutId: null } })).toBe(0);
    // audit trail
    expect(await db.auditLog.count({ where: { action: { in: ["settlement.month.close", "settlement.month.reopen", "payout.pay"] } } })).toBeGreaterThanOrEqual(3);
  });

  it("unresolved payee (no interpreter at confirm) is kept by the platform (owner decision 2026-12-05); ADMIN override assigns it (reason kept)", async () => {
    const inq = await newInquiry("noint", { interpreterId: null });
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, { ...lease(10_000_000, 650_000), documentRawAssetId: doc.id });
    const conf = await confirmLegacy(db, admin, inq);
    expect(conf.warnings).toEqual(expect.arrayContaining(["PAYEE_UNRESOLVED:INTERPRETER", "UNRESOLVED_TO_PLATFORM:TENANT:INTERPRETER"]));
    const t = (conf.settlement as unknown as Fee[]).find((f) => f.side === "TENANT")!;
    expect(t.splits.find((s) => s.partyCode === "INTERPRETER")).toMatchObject({ status: "RETAINED", accountId: null, note: "UNRESOLVED_TO_PLATFORM", amount: 42_000 });
    expect(t.lines.some((l) => l.includes("플랫폼 귀속"))).toBe(true);
    const tenantRows = [
      { payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 4000 }, { payerSide: "TENANT", partyTypeId: "pt_platform", ratioBp: 4000 },
      { payerSide: "TENANT", partyTypeId: "pt_store", ratioBp: 600 }, { payerSide: "TENANT", partyTypeId: "pt_interpreter", ratioBp: 1400, accountKind: "USER", accountId: interp.id },
    ];
    expect(await code(C.setContractOverride(db, conf.contract.id, { splits: tenantRows }, "  ", admin))).toBe("OVERRIDE_REASON_REQUIRED");
    const r = await C.setContractOverride(db, conf.contract.id, { splits: tenantRows }, "통역원 사후 배정", admin);
    expect(r.warnings).toEqual([]);
    const detail = await R.adminSettlementContract(db, admin, conf.contract.id);
    const dt = (detail.fees as unknown as Fee[]).find((f) => f.side === "TENANT")!;
    expect(dt.source).toBe("OVERRIDE");
    expect(dt.splits.find((s) => s.partyCode === "INTERPRETER")).toMatchObject({ accountId: interp.id, amount: 42_000, status: "ESTIMATED", note: null });
    // landlord side untouched by the TENANT-only override
    expect(byCode((detail.fees as unknown as Fee[]).find((f) => f.side === "LANDLORD")!)).toEqual({ BROKER: 180_000, PLATFORM: 120_000 });
    expect(detail.overrideHistory).toHaveLength(1);
    expect(detail.feeRuleVersion).toBe(conf.contract.feeRuleVersion);
  });

  it("reports: per contract (office / store filter) and summary by party / account / month", async () => {
    const list = await R.adminSettlementContracts(db, admin, { ...PERIOD, officeId: broker1.officeId! });
    expect(list.items.length).toBeGreaterThanOrEqual(5);
    expect(list.items.every((i) => i.officeId === broker1.officeId && i.listingNo)).toBe(true);
    expect((await R.adminSettlementContracts(db, admin, { ...PERIOD, officeId: broker3.officeId! })).items).toEqual([]);
    expect((await R.adminSettlementContracts(db, admin, { ...PERIOD, storeId: "seed_store_1" })).items.length).toBe(list.items.length);
    const paidOnly = await R.adminSettlementContracts(db, admin, { from: "2026-11-01", to: "2026-11-30", dateField: "payment" });
    expect(paidOnly.items.map((i) => i.settleMonth)).toEqual(paidOnly.items.map(() => "2026-11"));
    const party = await R.adminSettlementSummary(db, admin, { groupBy: "party", ...PERIOD });
    const storeRow = party.rows.find((x) => x.partyTypeId === "pt_store")!;
    expect(storeRow.PAID).toBe(18_000);
    expect(storeRow.total).toBe(storeRow.ESTIMATED + storeRow.PAYABLE + storeRow.IN_PAYOUT + storeRow.PAID + storeRow.RETAINED + storeRow.UNRESOLVED);
    const platform = party.rows.find((x) => x.partyTypeId === "pt_platform")!;
    expect(platform.RETAINED).toBe(platform.total);
    const acc = await R.adminSettlementSummary(db, admin, { groupBy: "account", ...PERIOD });
    expect(acc.rows.some((x) => x.accountKind === "STORE" && x.label.includes("S0"))).toBe(true);
    const month = await R.adminSettlementSummary(db, admin, { groupBy: "month", ...PERIOD });
    expect(month.rows.map((x) => x.key)).toEqual(expect.arrayContaining(["2026-11", "2026-12"]));
    expect(month.totals.total).toBe(party.totals.total);
  });

  it("SALE: no rules → fees RULES_MISSING (not payable); derive adds SALE groups; 'apply current rules' records an override", async () => {
    const inq = await newInquiry("sale", { kind: "ESTATE", targetId: "seed_e1" });
    const doc = await contractDoc("seed_e1");
    await S.submitContract(db, broker1, inq, { dealKind: "SALE", contractDate: "2026-12-01", salePrice: 550_000_000, documentRawAssetId: doc.id, paymentCompletedAt: "2026-12-01T12:00:00+09:00", adFeeAmount: 1_000_000 });
    const conf = await confirmLegacy(db, admin, inq);
    expect(conf.warnings).toEqual(expect.arrayContaining(["SALE_RULES_MISSING", "RULES_MISSING:BUYER", "RULES_MISSING:SELLER"]));
    const fees = conf.settlement as unknown as Fee[];
    expect(fees.map((f) => [f.side, f.status, f.feeAmount, f.splits.length])).toEqual([["BUYER", "RULES_MISSING", 2_200_000, 0], ["SELLER", "RULES_MISSING", 2_200_000, 0]]);
    expect(conf.submission.payable).toBe(true); // confirm allowed, but nothing to pay without rules
    const sum = await R.adminSettlementSummary(db, admin, { groupBy: "party", ...PERIOD });
    expect(sum.unsplitFees.byStatus.RULES_MISSING).toBeGreaterThanOrEqual(2);
    expect(await code(C.applyCurrentRulesToContract(db, conf.contract.id, "매매 규칙 적용", admin))).toBe("RULES_MISSING_IN_CURRENT");
    // settings screen: derive = current + SALE groups only
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "매매 규칙", changes: { splitGroups: [{ dealKind: "SALE", payerSide: "BUYER", rows: [{ partyTypeId: "pt_broker", ratioBp: 5000 }, { partyTypeId: "pt_platform", ratioBp: 4000 }] }] } }, admin))).toBe("SPLIT_SUM_INVALID");
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "x", changes: {} }, admin))).toMatch(/^ZodError/);
    const before = (await FR.getFeeRuleVersionAt(db))!;
    const maxBefore = (await db.feeRuleVersion.aggregate({ _max: { version: true } }))._max.version!; // drafts take numbers too
    const v = await FR.deriveFeeRuleVersionFromBody(db, {
      reason: "매매 배분 규칙 입력 (운영자)",
      changes: {
        splitGroups: [
          { dealKind: "SALE", payerSide: "BUYER", rows: [{ partyTypeId: "pt_broker", ratioBp: 5000 }, { partyTypeId: "pt_platform", ratioBp: 5000 }] },
          { dealKind: "SALE", payerSide: "SELLER", rows: [{ partyTypeId: "pt_broker", ratioBp: 6000 }, { partyTypeId: "pt_platform", ratioBp: 3000 }, { partyTypeId: "pt_store", ratioBp: 1000 }] },
        ],
      },
    }, admin);
    expect(v.version).toBe(maxBefore + 1);
    expect(v.status).toBe("ACTIVE");
    expect(v.saleRules.configured).toBe(true);
    expect(v.brackets).toHaveLength(14); // copied
    expect(v.splits.filter((s) => s.dealKind === "LEASE")).toEqual(before.splitRules.filter((s) => s.dealKind === "LEASE").map((s) => ({ dealKind: s.dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId, ratioBp: s.ratioBp })));
    expect(v.note).toBe(before.note);
    // the contract keeps its snapshot (still RULES_MISSING) until ADMIN applies the current rules with a reason
    expect((await db.brokerageFee.findMany({ where: { contractId: conf.contract.id } })).every((f) => f.status === "RULES_MISSING")).toBe(true);
    const ap = await C.applyCurrentRulesToContract(db, conf.contract.id, "매매 규칙 입력 후 적용", admin);
    expect(ap.warnings).toEqual([]);
    const detail = await R.adminSettlementContract(db, admin, conf.contract.id);
    const df = detail.fees as unknown as Fee[];
    expect(df.map((f) => [f.side, f.status, f.source])).toEqual([["BUYER", "OK", "OVERRIDE"], ["SELLER", "OK", "OVERRIDE"]]);
    expect(byCode(df.find((f) => f.side === "SELLER")!)).toEqual({ BROKER: 1_320_000, PLATFORM: 660_000, STORE: 220_000 });
    expect(detail.feeRuleVersion).toBe(conf.contract.feeRuleVersion); // snapshot unchanged
    expect((detail.override!.value as { appliedFeeRuleVersion: number }).appliedFeeRuleVersion).toBe(v.version);
    expect(detail.override!.reason).toBe("매매 규칙 입력 후 적용");
    expect(df[0]!.splits.every((s) => s.status === "PAYABLE" || s.status === "RETAINED")).toBe(true);
  });
  it("override payee accounts: resolver rules (ACCOUNT_NOT_ALLOWED / KIND_MISMATCH / REQUIRED), existence (ACCOUNT_NOT_FOUND), bare id normalized; fee above statutory max warns", async () => {
    const PT = await import("@/server/settlement/party-types");
    const { contractId } = await confirmedLease("ovacc", lease(10_000_000, 650_000));
    const manual = await PT.createPartyType(db, { code: "W4_MANUAL_PAYEE", nameKo: "수동 지정 수령인", resolver: "MANUAL", sort: 60 }, admin);
    const rows = (over: Record<string, Record<string, unknown>> = {}, extra: Record<string, unknown>[] = []) => [
      { payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 4000, ...over.broker }, { payerSide: "TENANT", partyTypeId: "pt_platform", ratioBp: extra.length ? 3000 : 4000, ...over.platform },
      { payerSide: "TENANT", partyTypeId: "pt_store", ratioBp: 600, ...over.store }, { payerSide: "TENANT", partyTypeId: "pt_interpreter", ratioBp: 1400, ...over.interp }, ...extra,
    ];
    const set = (splits: unknown[], feeAmounts?: Record<string, number>) => C.setContractOverride(db, contractId, { splits, ...(feeAmounts ? { feeAmounts } : {}) }, "검증", admin);
    expect(await code(set(rows({ platform: { accountKind: "STORE", accountId: "seed_store_1" } })))).toBe("ACCOUNT_NOT_ALLOWED");
    expect(await code(set(rows({ platform: { accountKind: "USER" } })))).toBe("ACCOUNT_NOT_ALLOWED");
    expect(await code(set(rows({ store: { accountKind: "USER", accountId: interp.id } })))).toBe("ACCOUNT_KIND_MISMATCH");
    expect(await code(set(rows({ broker: { accountKind: "STORE", accountId: "seed_store_1" } })))).toBe("ACCOUNT_KIND_MISMATCH");
    expect(await code(set(rows({ store: { accountKind: "STORE", accountId: "no_such_store" } })))).toBe("ACCOUNT_NOT_FOUND");
    expect(await code(set(rows({ interp: { accountId: "no_such_user" } })))).toBe("ACCOUNT_NOT_FOUND");
    expect(await code(set(rows({}, [{ payerSide: "TENANT", partyTypeId: manual.id, ratioBp: 1000 }])))).toBe("ACCOUNT_REQUIRED");
    expect(await code(set(rows({}, [{ payerSide: "TENANT", partyTypeId: manual.id, ratioBp: 1000, accountKind: "AGENCY", accountId: "no_such_agency" }])))).toBe("ACCOUNT_NOT_FOUND");
    // nothing was stored by the refused calls
    expect((await db.contract.findUniqueOrThrow({ where: { id: contractId } })).override).toBeNull();
    // bare id on a fixed-table resolver gets the resolver's kind; MANUAL with an existing account is accepted
    const ok = await set(rows({ store: { accountId: "seed_store_2" } }, [{ payerSide: "TENANT", partyTypeId: manual.id, ratioBp: 1000, accountKind: "STORE", accountId: "seed_store_1" }]));
    expect(ok.warnings).toEqual([]);
    const stored = (await db.contract.findUniqueOrThrow({ where: { id: contractId } })).override as { splits: { partyTypeId: string; accountKind: string | null; accountId: string | null }[] };
    expect(stored.splits.find((x) => x.partyTypeId === "pt_store")).toMatchObject({ accountKind: "STORE", accountId: "seed_store_2" });
    const det = await R.adminSettlementContract(db, admin, contractId);
    const tf = (det.fees as unknown as Fee[]).find((f) => f.side === "TENANT")!;
    expect(tf.splits.find((x) => x.partyCode === "W4_MANUAL_PAYEE")).toMatchObject({ accountKind: "STORE", accountId: "seed_store_1", amount: 30_000 });
    // 10M + 650k × 100 = 75M → 0.4%, cap 300,000 → statutory max 300,000 per side: warn above it, never block
    expect((await set(rows(), { TENANT: 300_000 })).warnings).toEqual([]);
    const above = await set(rows(), { TENANT: 300_001, LANDLORD: 500_000 });
    expect(above.warnings).toEqual(expect.arrayContaining(["OVERRIDE_FEE_ABOVE_MAX:TENANT", "OVERRIDE_FEE_ABOVE_MAX:LANDLORD"]));
    expect(Object.fromEntries((await db.brokerageFee.findMany({ where: { contractId } })).map((f) => [f.side, Number(f.feeAmount)]))).toEqual({ TENANT: 300_001, LANDLORD: 500_000 });
    await PT.patchPartyType(db, manual.id, { active: false }, admin);
  });

  it("DB guard: a share only enters a payout of its contract's KST payment month; payment time cannot leave the payout month (PAYOUT_MONTH_MISMATCH)", async () => {
    const a = await confirmedLease("gdA", lease(10_000_000, 650_000), "2026-03-31T23:59:59.999+09:00");
    const b = await confirmedLease("gdB", lease(10_000_000, 650_000), "2026-04-01T00:00:00.000+09:00");
    const mar = await P.closeMonth(db, { month: "2026-03" }, admin, "ip", new Date("2026-04-01T00:00:00+09:00"));
    const marPayout = mar.payouts.find((p) => p.partyCode === "BROKER")!;
    const bShare = await db.feeSplit.findFirstOrThrow({ where: { fee: { contractId: b.contractId }, partyTypeId: "pt_broker" } });
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET payout_id = '${marPayout.id}' WHERE id = '${bShare.id}'`))).toMatch(/PAYOUT_MONTH_MISMATCH/);
    const unpaid = await confirmedLease("gdU", lease(10_000_000, 650_000));
    const uShare = await db.feeSplit.findFirstOrThrow({ where: { fee: { contractId: unpaid.contractId }, partyTypeId: "pt_broker" } });
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET payout_id = '${marPayout.id}' WHERE id = '${uShare.id}'`))).toMatch(/PAYOUT_MONTH_MISMATCH/);
    // bypassing the service: moving A's payment time out of March is refused by the DB; inside March it is allowed
    const subA = await db.contractSubmission.findFirstOrThrow({ where: { contractId: a.contractId } });
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET payment_completed_at = '2026-03-31T15:00:00.000' WHERE id = '${subA.id}'`))).toMatch(/PAYOUT_MONTH_MISMATCH/);
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET payment_completed_at = NULL WHERE id = '${subA.id}'`))).toMatch(/PAYOUT_MONTH_MISMATCH/);
    expect(await db.$executeRawUnsafe(`UPDATE contract_submissions SET payment_completed_at = '2026-03-31T14:00:00.000' WHERE id = '${subA.id}'`)).toBe(1);
    expect(await db.feeSplit.count({ where: { fee: { contractId: a.contractId }, payoutId: { not: null } } })).toBeGreaterThan(0);
  });

  it("race: payment time change vs month close (repeated) never leaves a share in another month's payout", async () => {
    const { kstMonthOf } = await import("@/server/settlement/months");
    const months = ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09"];
    for (const [i, m] of months.entries()) {
      const x = await confirmedLease(`race${i}`, lease(10_000_000, 650_000), `${m}-10T10:00:00+09:00`);
      const next = months[i + 1] ?? "2026-10";
      const [closeR, patchR] = await Promise.allSettled([
        P.closeMonth(db, { month: m }, admin, "ip", new Date(`${next}-02T00:00:00+09:00`)),
        S.patchContractSubmission(db, admin, x.inq, { paymentCompletedAt: `${next}-01T10:00:00+09:00`, reason: "race" }),
      ]);
      // either side may lose, but only with a clean business error (or a retried-out conflict)
      for (const r of [closeR, patchR]) if (r.status === "rejected") expect(await code(Promise.reject(r.reason))).toMatch(/^(PAYOUT_LOCKED|RETRY)$/);
      const sub = await db.contractSubmission.findFirstOrThrow({ where: { contractId: x.contractId } });
      const inPayouts = await db.feeSplit.findMany({ where: { fee: { contractId: x.contractId }, payoutId: { not: null } }, select: { payout: { select: { month: true } } } });
      for (const s of inPayouts) expect(s.payout!.month).toBe(kstMonthOf(sub.paymentCompletedAt!));
      // close won → shares are in month m and the payment time stayed; patch won → nothing of this contract in a payout
      if (patchR.status === "fulfilled") expect(inPayouts).toEqual([]);
      else expect(kstMonthOf(sub.paymentCompletedAt!)).toBe(m);
    }
  });

  it("unresolvedShareTo is a versioned snapshot rule: HOLD version → UNRESOLVED (kept after a rebuild); REMAINDER_PARTY again for new contracts", async () => {
    const hold = await FR.deriveFeeRuleVersionFromBody(db, { reason: "검증: 보류", changes: { unresolvedShareTo: "HOLD" } }, admin);
    expect(hold.unresolvedShareTo).toBe("HOLD");
    const inq = await newInquiry("hold", { interpreterId: null });
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, { ...lease(10_000_000, 650_000), documentRawAssetId: doc.id });
    const conf = await confirmLegacy(db, admin, inq);
    expect(conf.warnings).toContain("PAYEE_UNRESOLVED:INTERPRETER");
    expect(conf.warnings.some((w) => w.startsWith("UNRESOLVED_TO_PLATFORM"))).toBe(false);
    const share = () => db.feeSplit.findFirstOrThrow({ where: { fee: { contractId: conf.contract.id, side: "TENANT" }, partyTypeId: "pt_interpreter" } });
    expect((await share()).note).toBeNull();
    expect((conf.settlement as unknown as Fee[]).find((f) => f.side === "TENANT")!.splits.find((s) => s.partyCode === "INTERPRETER")!.status).toBe("UNRESOLVED");
    const back = await FR.deriveFeeRuleVersionFromBody(db, { reason: "검증: 플랫폼 귀속 복귀", changes: { unresolvedShareTo: "REMAINDER_PARTY" } }, admin);
    expect(back.unresolvedShareTo).toBe("REMAINDER_PARTY");
    // the contract keeps its snapshot rule even when rebuilt after the current rule changed
    await C.setContractOverride(db, conf.contract.id, null, "재계산", admin);
    expect((await share()).note).toBeNull();
    const inq2 = await newInquiry("rp", { interpreterId: null });
    const doc2 = await contractDoc();
    await S.submitContract(db, broker1, inq2, { ...lease(10_000_000, 650_000), documentRawAssetId: doc2.id });
    const conf2 = await confirmLegacy(db, admin, inq2);
    expect(conf2.warnings).toContain("UNRESOLVED_TO_PLATFORM:TENANT:INTERPRETER");
  });
});
