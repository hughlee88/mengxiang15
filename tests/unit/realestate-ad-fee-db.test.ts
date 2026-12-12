/**
 * 부동산 광고료 model (owner decision 2026-12-12) — DB flow. THROWAWAY database only (`prisma migrate deploy` +
 * `prisma db seed`), skipped unless M15_TEST_DATABASE_URL is set. Run it on its own fresh DB:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_tmp_xxx npx vitest run tests/unit/realestate-ad-fee-db.test.ts
 *
 * The broker's 광고료 (부가세 별도) is split QR 매장 8% / 통역원 12% / 플랫폼 나머지 (setting realestate.adFee.splitBp,
 * frozen at confirm); the brokerage fee is stored as a reference only. Shares become payable when ADMIN records the
 * ad fee receipt; the settlement month is the receipt month. Legacy contracts keep the old split model.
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

async function code(p: Promise<unknown> | (() => Promise<unknown>)): Promise<string | null> {
  try {
    await (typeof p === "function" ? p() : p);
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return /(IMMUTABLE_\w+|PAYOUT_LOCKED|PAYOUT_MONTH_MISMATCH|REFERENCE_FEE_NOT_SPLIT)/.exec(e.message)?.[0] ?? e.constructor.name + ":" + e.message.slice(0, 400);
    throw e;
  }
}
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let done = false;
  return new ReadableStream({ pull(c) { if (done) return c.close(); c.enqueue(bytes); done = true; } });
}
let seq = 0;
const PDF = () => {
  const b = new Uint8Array(3000).fill(0x41);
  b.set([..."%PDF-1.7\n"].map((c) => c.charCodeAt(0)));
  b.set([...`%adfee-${Date.now()}-${++seq}`].map((c) => c.charCodeAt(0)), 16);
  return b;
};

type Share = { partyCode: string; amount: number; status: string; isRemainder: boolean; accountKind: string | null; accountId: string | null; note?: string | null; ratioBp: number };
type Fee = { side: string; status: string; source: string; feeAmount: number; brokerVatAmount: number | null; reference: boolean; atMaxReference: boolean; lines: string[]; splits: Share[] };
const ad = (fees: unknown) => (fees as Fee[]).find((f) => f.side === "AD_FEE")!;
/** amount per party (the remainder party's 원 끝수 is its own row; summed here) */
const byCode = (f: Fee) => f.splits.reduce<Record<string, number>>((m, s) => ({ ...m, [s.partyCode]: (m[s.partyCode] ?? 0) + s.amount }), {});
// "now" for receipts / closes: receipts dated in October / November 2026
const NOV1 = new Date("2026-11-01T12:00:00+09:00");
const DEC2 = new Date("2026-12-02T12:00:00+09:00");

d("부동산 광고료 model (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let S: typeof import("@/server/contracts/submissions");
  let raw: typeof import("@/server/raw/service");
  let C: typeof import("@/server/settlement/contracts");
  let P: typeof import("@/server/settlement/payouts");
  let R: typeof import("@/server/settlement/reports");
  let AF: typeof import("@/server/settlement/ad-fee");
  let SET: typeof import("@/server/settings");
  let admin: Actor, broker1: Actor, broker3: Actor, interp: Actor, store: Actor;
  const lease = (extra: Record<string, unknown> = {}) =>
    ({ dealKind: "LEASE", contractDate: "2026-09-20", deposit: 10_000_000, monthlyRent: 650_000, leaseStart: "2026-10-01", leaseEnd: "2027-09-30", adFeeAmount: 333_333, ...extra });

  async function newInquiry(tag: string, patch: Record<string, unknown> = {}) {
    const src = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = src as typeof src & { createdAt?: Date; updatedAt?: Date };
    void _i; void _c; void _u;
    const id = `adf_${tag}_${++seq}`;
    await db.inquiry.create({ data: { ...(rest as object), id, status: "CONTACTED", contractedAt: null, paidAt: null, deposit: null, monthlyRent: null, contractAmount: null, ...patch } as never });
    return id;
  }
  async function submitted(tag: string, body: Record<string, unknown> = lease(), opts: { listing?: string; inq?: Record<string, unknown> } = {}) {
    const listing = opts.listing ?? "seed_r1";
    const inq = await newInquiry(tag, { ...(listing !== "seed_r1" ? { targetId: listing } : {}), ...(opts.inq ?? {}) });
    const pdf = PDF();
    const doc = (await raw.uploadRawAsset(broker1, listing, { body: streamOf(pdf), name: "c.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
    await S.submitContract(db, broker1, inq, { ...body, documentRawAssetId: doc.id });
    return inq;
  }
  async function confirmed(tag: string, body?: Record<string, unknown>, opts?: { listing?: string; inq?: Record<string, unknown> }) {
    const inq = await submitted(tag, body, opts);
    const conf = await S.confirmContractSubmission(db, admin, inq, {});
    return { inq, conf, contractId: conf.contract.id, fees: conf.settlement as unknown as Fee[] };
  }
  const receipt = (on: string, amount: number, extra: Record<string, unknown> = {}) => ({ receivedOn: on, amount, method: "TRANSFER", ...extra });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-adfee-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    S = await import("@/server/contracts/submissions");
    raw = await import("@/server/raw/service");
    C = await import("@/server/settlement/contracts");
    P = await import("@/server/settlement/payouts");
    R = await import("@/server/settlement/reports");
    AF = await import("@/server/settlement/ad-fee");
    SET = await import("@/server/settings");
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

  it("migration: setting realestate.adFee.splitBp = 8% / 12% (platform = rest)", async () => {
    expect(await SET.getSetting(db, "realestate.adFee.splitBp")).toEqual({ STORE: 800, INTERPRETER: 1200 });
  });

  it("confirm: AD_FEE row split 8/12/80 with rounding to the platform; VAT on top; brokerage fee rows are reference only", async () => {
    const { fees, contractId } = await confirmed("split");
    const a = ad(fees);
    // 333,333 × 8% = 26,666.64 → 26,666; × 12% = 39,999.96 → 39,999; platform = 333,333 − 66,665 = 266,668 (incl. the 원 끝수)
    expect([a.feeAmount, a.brokerVatAmount, a.reference, a.status]).toEqual([333_333, 33_333, false, "OK"]);
    expect(byCode(a)).toEqual({ STORE: 26_666, INTERPRETER: 39_999, PLATFORM: 266_668 });
    expect(a.splits.filter((s) => s.partyCode === "PLATFORM").map((s) => [s.amount, s.isRemainder, s.status, s.accountId])).toEqual([[266_666, false, "RETAINED", null], [2, true, "RETAINED", null]]);
    expect(a.splits.find((s) => s.partyCode === "STORE")).toMatchObject({ accountKind: "STORE", accountId: "seed_store_1", status: "ESTIMATED", ratioBp: 800 });
    expect(a.splits.reduce((x, s) => x + s.amount, 0)).toBe(333_333);
    // reference rows: computed + stored, never split, no warning
    const refs = fees.filter((f) => f.side !== "AD_FEE");
    expect(refs.map((f) => [f.side, f.feeAmount, f.reference, f.splits.length])).toEqual([["TENANT", 300_000, true, 0], ["LANDLORD", 300_000, true, 0]]);
    expect(await code(db.feeSplit.create({ data: { feeId: (await db.brokerageFee.findFirstOrThrow({ where: { contractId, side: "TENANT" } })).id, partyTypeId: "pt_store", ratioBp: 1, amount: BigInt(1) } }))).toBe("REFERENCE_FEE_NOT_SPLIT");
    const c = await db.contract.findUniqueOrThrow({ where: { id: contractId } });
    expect(c.feeInputs).toMatchObject({ adFee: { amount: "333333", vatBp: 1000, vatAmount: "33333", splitBp: { STORE: 800, INTERPRETER: 1200 } } });
    const list = await R.adminSettlementContracts(db, admin, { from: "2026-09-01", to: "2026-09-30", dateField: "contract" });
    const item = list.items.find((i) => i.contractId === contractId)!;
    expect(item.warnings).toEqual([]);
    // no double count: totals.fee = reference brokerage fees only, the ad fee separately
    expect(item.totals).toMatchObject({ fee: 600_000, adFee: 333_333 });
    expect(item.adFee).toMatchObject({ amount: 333_333, vat: 33_333, total: 366_666, receipt: null });
  });

  it("missing QR store / interpreter → their share goes to the platform (UNRESOLVED_TO_PLATFORM), no hold", async () => {
    const { conf } = await confirmed("nobody", lease(), { inq: { storeId: null, attributionMethod: "NONE", interpreterId: null } });
    expect(conf.warnings).toEqual(expect.arrayContaining(["UNRESOLVED_TO_PLATFORM:AD_FEE:STORE", "UNRESOLVED_TO_PLATFORM:AD_FEE:INTERPRETER"]));
    const a = ad(conf.settlement);
    expect(a.splits.filter((s) => s.partyCode !== "PLATFORM").every((s) => s.status === "RETAINED" && s.accountId === null && s.note === "UNRESOLVED_TO_PLATFORM")).toBe(true);
    expect(byCode(a)).toEqual({ STORE: 26_666, INTERPRETER: 39_999, PLATFORM: 266_668 });
  });

  it("reference fee: negotiable bracket without agreed rate → at the max ('상한 기준 참고'); agreed rate above the max is still refused; no SALE_RULES_MISSING", async () => {
    const sale = { dealKind: "SALE", contractDate: "2026-09-20", salePrice: 1_000_000_000, adFeeAmount: 2_000_000 };
    const inqBad = await newInquiry("sbad", { kind: "ESTATE", targetId: "seed_e1" });
    expect(await code(S.submitContract(db, broker1, inqBad, { ...sale, agreedRateBp: { BUYER: 91 } }))).toBe("AGREED_RATE_EXCEEDS_MAX");
    const { conf } = await confirmed("sale", sale, { listing: "seed_e1", inq: { kind: "ESTATE" } });
    expect(conf.warnings.filter((w) => /RULES_MISSING/.test(w))).toEqual([]);
    const refs = (conf.settlement as unknown as Fee[]).filter((f) => f.side !== "AD_FEE");
    expect(refs.map((f) => [f.side, f.feeAmount, f.atMaxReference, f.status])).toEqual([["BUYER", 9_000_000, true, "OK"], ["SELLER", 9_000_000, true, "OK"]]);
    expect(byCode(ad(conf.settlement))).toEqual({ STORE: 160_000, INTERPRETER: 240_000, PLATFORM: 1_600_000 });
    // summary of 부동산 정산: reference rows never count as 'not split'
    const sum = await R.adminSettlementSummary(db, admin, { groupBy: "party", from: "2026-09-01", to: "2026-09-30" });
    expect(sum.unsplitFees.byStatus.RULES_MISSING ?? 0).toBe(0);
  });

  it("payable only after the ad fee receipt; payment date is information only; settlement month = receipt month", async () => {
    const A = await confirmed("pay");
    // payment date recorded (September) → still not payable, not closable in September
    await S.patchContractSubmission(db, admin, A.inq, { paymentCompletedAt: "2026-09-25T10:00:00+09:00", reason: "대금 집행" });
    expect((await S.getContractSubmission(db, admin, A.inq)).submission).toMatchObject({ payable: false, adFeeReceipt: null });
    const sep = await P.closeMonth(db, { month: "2026-09" }, admin, "ip", new Date("2026-10-02T00:00:00+09:00"));
    expect(await db.feeSplit.count({ where: { fee: { contractId: A.contractId }, payoutId: { not: null } } })).toBe(0);
    expect(sep.payouts.every((p) => p.total > 0)).toBe(true);
    // receipt validation
    expect(await code(AF.recordAdFeeReceipt(db, broker1, A.inq, receipt("2026-10-05", 366_666), "ip", NOV1))).toBe("FORBIDDEN");
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-05", 333_333), "ip", NOV1))).toBe("AMOUNT_MISMATCH");
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-11-02", 366_666), "ip", NOV1))).toBe("RECEIVED_DATE_IN_FUTURE");
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, { ...receipt("2026-10-05", 366_666), method: "CARD" }, "ip", NOV1))).toMatch(/^ZodError/);
    const pending = await submitted("pend");
    expect(await code(AF.recordAdFeeReceipt(db, admin, pending, receipt("2026-10-05", 366_666), "ip", NOV1))).toBe("SUBMISSION_NOT_CONFIRMED");
    expect((await AF.listAdFees(db, admin, { status: "awaiting" })).items.map((i) => i.inquiryId)).toContain(A.inq);
    const r = await AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-05", 366_666, { reference: "입금자 확인" }), "ip", NOV1);
    expect(r).toMatchObject({ receipt: { receivedOn: "2026-10-05", amount: 366_666, method: "TRANSFER", settleMonth: "2026-10" }, warnings: [] });
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-06", 366_666), "ip", NOV1))).toBe("ALREADY_RECEIVED");
    expect(await db.auditLog.count({ where: { action: "contract.adFee.received" } })).toBeGreaterThanOrEqual(1);
    const g = await S.getContractSubmission(db, admin, A.inq);
    expect(g.submission).toMatchObject({ payable: true, adFeeReceipt: { receivedOn: "2026-10-05" } });
    expect(ad(g.settlement).splits.find((s) => s.partyCode === "STORE")!.status).toBe("PAYABLE");
    const recv = await AF.listAdFees(db, admin, { status: "received", from: "2026-10-01", to: "2026-10-31" });
    expect(recv.items.find((i) => i.inquiryId === A.inq)).toMatchObject({ adFee: 333_333, vat: 33_333, total: 366_666, inPayout: false });
    // settlement month = October (receipt), not September (contract / payment)
    const list = await R.adminSettlementContracts(db, admin, { from: "2026-10-01", to: "2026-10-31" });
    expect(list.items.find((i) => i.contractId === A.contractId)).toMatchObject({ settleMonth: "2026-10" });
    // undo is allowed while no share is in a payout (reason required, audited)
    expect(await code(AF.undoAdFeeReceipt(db, admin, A.inq, {}))).toMatch(/^ZodError/);
    await AF.undoAdFeeReceipt(db, admin, A.inq, { reason: "입금일 오입력" }, "ip");
    expect((await S.getContractSubmission(db, admin, A.inq)).submission).toMatchObject({ payable: false, adFeeReceipt: null });
    await AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-06", 366_666), "ip", NOV1);
    // close October: the AD_FEE shares of A go into October payouts
    const oct = await P.closeMonth(db, { month: "2026-10" }, admin, "ip", NOV1);
    const inOct = await db.feeSplit.findMany({ where: { fee: { contractId: A.contractId }, payoutId: { not: null } }, include: { payout: true } });
    expect(inOct.map((s) => [s.partyTypeId, Number(s.amount), s.payout!.month]).sort()).toEqual([["pt_interpreter", 39_999, "2026-10"], ["pt_store", 26_666, "2026-10"]]);
    expect(oct.payouts.find((p) => p.partyCode === "STORE")!.total).toBeGreaterThanOrEqual(26_666);
    // receipt fixed once in a payout: service + DB trigger
    expect(await code(AF.undoAdFeeReceipt(db, admin, A.inq, { reason: "x" }))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET ad_fee_received_on = '2026-10-07' WHERE inquiry_id = '${A.inq}'`))).toBe("PAYOUT_LOCKED");
    // a share can only enter a payout of its receipt month
    const B = await confirmed("payB");
    await AF.recordAdFeeReceipt(db, admin, B.inq, receipt("2026-11-03", 366_666), "ip", DEC2);
    const bShare = await db.feeSplit.findFirstOrThrow({ where: { fee: { contractId: B.contractId }, partyTypeId: "pt_store" } });
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET payout_id = '${inOct[0]!.payoutId}' WHERE id = '${bShare.id}'`))).toBe("PAYOUT_MONTH_MISMATCH");
    // a late receipt dated in the closed month → warning; reopen picks it up
    const L = await confirmed("late");
    const late = await AF.recordAdFeeReceipt(db, admin, L.inq, receipt("2026-10-20", 366_666), "ip", DEC2);
    expect(late.warnings).toEqual(["MONTH_ALREADY_CLOSED:2026-10"]);
    expect((await P.listPayouts(db, { month: "2026-10" })).notInPayout.count).toBeGreaterThan(0);
  });

  it("legacy contracts are unchanged: brokerage fee split, payable by payment date, not in the ad-fee lists", async () => {
    const inq = await submitted("legacy");
    const L = await confirmLegacy(db, admin, inq);
    const fees = L.settlement as unknown as Fee[];
    expect(fees.map((f) => f.side)).toEqual(["TENANT", "LANDLORD"]);
    expect(fees.every((f) => !f.reference && f.splits.length > 0)).toBe(true);
    expect(byCode(fees[0]!)).toEqual({ BROKER: 120_000, PLATFORM: 120_000, STORE: 18_000, INTERPRETER: 42_000 });
    const paid = await S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: "2026-11-10T10:00:00+09:00", reason: "대금 집행" });
    expect(paid.payable).toBe(true);
    expect(await code(AF.recordAdFeeReceipt(db, admin, inq, receipt("2026-11-10", 1), "ip", DEC2))).toBe("NOT_AD_FEE_CONTRACT");
    expect((await AF.listAdFees(db, admin, { status: "awaiting" })).items.some((i) => i.inquiryId === inq)).toBe(false);
    const item = (await R.adminSettlementContracts(db, admin, { from: "2026-11-01", to: "2026-11-30" })).items.find((i) => i.contractId === L.contract.id)!;
    expect(item).toMatchObject({ model: "LEGACY", adFee: null, settleMonth: "2026-11" });
    const nov = await P.closeMonth(db, { month: "2026-11" }, admin, "ip", DEC2);
    const legacyIn = await db.feeSplit.findMany({ where: { fee: { contractId: L.contract.id }, payoutId: { not: null } }, include: { payout: true } });
    expect(legacyIn.length).toBe(4); // tenant: broker / store / interpreter, landlord: broker — the platform keeps its shares
    expect(legacyIn.every((s) => s.payout!.month === "2026-11")).toBe(true);
    expect(nov.closing.month).toBe("2026-11");
  });

  it("override of an ad-fee contract: only the ad fee split / amount; amount fixed after the receipt; 'apply current rules' refused", async () => {
    const X = await confirmed("ov");
    const rows = [
      { payerSide: "AD_FEE", partyTypeId: "pt_store", ratioBp: 1000, accountKind: "STORE", accountId: "seed_store_2" },
      { payerSide: "AD_FEE", partyTypeId: "pt_interpreter", ratioBp: 1200 },
      { payerSide: "AD_FEE", partyTypeId: "pt_platform", ratioBp: 7800 },
    ];
    expect(await code(C.setContractOverride(db, X.contractId, { splits: [{ payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 10000 }] }, "x", admin))).toBe("SPLIT_SIDE_INVALID");
    expect(await code(C.setContractOverride(db, X.contractId, { splits: rows, feeAmounts: { TENANT: 1 } }, "x", admin))).not.toBeNull();
    await C.setContractOverride(db, X.contractId, { splits: rows, feeAmounts: { AD_FEE: 400_000 } }, "광고료 정정", admin);
    const a = ad((await R.adminSettlementContract(db, admin, X.contractId)).fees);
    expect([a.feeAmount, a.brokerVatAmount, a.source]).toEqual([400_000, 40_000, "OVERRIDE"]);
    expect(a.splits.find((s) => s.partyCode === "STORE")).toMatchObject({ accountId: "seed_store_2", amount: 40_000 });
    expect(await code(C.applyCurrentRulesToContract(db, X.contractId, "x", admin))).toBe("AD_FEE_CONTRACT");
    expect(await code(AF.recordAdFeeReceipt(db, admin, X.inq, receipt("2026-11-05", 366_666), "ip", DEC2))).toBe("AMOUNT_MISMATCH");
    await AF.recordAdFeeReceipt(db, admin, X.inq, receipt("2026-11-05", 440_000), "ip", DEC2);
    expect(await code(C.setContractOverride(db, X.contractId, { splits: rows, feeAmounts: { AD_FEE: 500_000 } }, "다시", admin))).toBe("AD_FEE_RECEIVED");
    // a split-only change (same amount) is still possible until a payout
    await C.setContractOverride(db, X.contractId, { splits: rows, feeAmounts: { AD_FEE: 400_000 } }, "매장만 확인", admin);
  });

  it("broker 내 정산: own office only, ad fee + VAT + status, no shares of others", async () => {
    const mine = await AF.brokerAdFees(db, broker1, { from: "2026-09-01", to: "2026-12-31" }, DEC2);
    expect(mine.items.length).toBeGreaterThan(0);
    expect(new Set(mine.items.map((i) => i.status))).toEqual(new Set(["REVIEW", "AWAITING", "RECEIVED"]));
    const rec = mine.items.find((i) => i.status === "RECEIVED" && i.receivedOn === "2026-10-06")!;
    expect(rec).toMatchObject({ adFee: 333_333, vat: 33_333, total: 366_666 });
    expect(JSON.stringify(mine)).not.toMatch(/partyCode|STORE|INTERPRETER|accountId|seed_store|interp/);
    expect(mine.totals.total).toBe(mine.items.reduce((x, i) => x + i.total, 0));
    expect((await AF.brokerAdFees(db, broker3, { from: "2026-09-01", to: "2026-12-31" }, DEC2)).items).toEqual([]);
    for (const who of [admin, store, interp]) expect(await code(AF.brokerAdFees(db, who, {}, DEC2))).toBe("FORBIDDEN");
    for (const who of [broker1, store, interp]) expect(await code(AF.listAdFees(db, who, {}))).toBe("FORBIDDEN");
    // QR store / interpreter own views show their ad fee shares, never the broker's amounts
    const st = await R.ownSettlement(db, store, { from: "2026-09-01", to: "2026-12-31" });
    expect(st.items.some((i) => i.amount === 26_666 && i.payerSide === "AD_FEE")).toBe(true);
    expect(JSON.stringify(st)).not.toMatch(/feeAmount|transactionAmount|adFeeAmount/);
  });

  it("revenue: platform share of received ad fees by receipt month (VAT excluded)", async () => {
    const m = await AF.realEstateAdRevenueByMonth(db, "2026-10", "2026-10");
    const oct = m.get("2026-10")!;
    expect(oct.count).toBeGreaterThanOrEqual(2);
    expect(oct.platform % BigInt(1)).toBe(BigInt(0));
    expect(oct.gross).toBe(BigInt(333_333) * BigInt(oct.count));
    expect(oct.platform).toBe(BigInt(266_668) * BigInt(oct.count));
  });

  it("setting versioning: reason + no backdating; contracts keep the split in force at confirm (also after a rebuild)", async () => {
    const before = await confirmed("ver1");
    expect(await code(SET.setSetting(db, "realestate.adFee.splitBp", { STORE: 1000, INTERPRETER: 1000 }, admin, { effectiveFrom: new Date(Date.now() + 1000) }))).toBe("REASON_REQUIRED");
    expect(await code(SET.setSetting(db, "realestate.adFee.splitBp", { STORE: 1000, INTERPRETER: 1000 }, admin, { reason: "x", effectiveFrom: new Date(Date.now() - 86_400_000) }))).toBe("EFFECTIVE_FROM_IN_PAST");
    expect(await code(SET.setSetting(db, "realestate.adFee.splitBp", { STORE: 6000, INTERPRETER: 5000 }, admin, { reason: "x" }))).toBe("INVALID_SETTING");
    expect(await code(SET.setSetting(db, "realestate.adFee.splitBp", { STORE: 1000, INTERPRETER: 1000, BROKER: 1 }, admin, { reason: "x" }))).toBe("INVALID_SETTING");
    await SET.setSetting(db, "realestate.adFee.splitBp", { STORE: 1000, INTERPRETER: 1000 }, admin, { reason: "배분 조정", effectiveFrom: new Date(Date.now() + 1200) });
    await new Promise((r) => setTimeout(r, 1500));
    const after = await confirmed("ver2");
    expect(byCode(ad(after.fees))).toEqual({ STORE: 33_333, INTERPRETER: 33_333, PLATFORM: 266_667 });
    // the earlier contract keeps 8% / 12%, even when rebuilt
    await C.setContractOverride(db, before.contractId, null, "재계산", admin);
    expect(byCode(ad((await R.adminSettlementContract(db, admin, before.contractId)).fees))).toEqual({ STORE: 26_666, INTERPRETER: 39_999, PLATFORM: 266_668 });
    await SET.setSetting(db, "realestate.adFee.splitBp", { STORE: 800, INTERPRETER: 1200 }, admin, { reason: "원래대로" });
  });

  it("매물 공개 중단 (계약 완료): BROKER of the own office or ADMIN, after a contract submission; audited withdraw", async () => {
    const otherOffice = await db.brokerOffice.create({ data: { name: "다른 사무소", addr: "제주시", tel: "064", regNo: "adf", brokerName: "다" } });
    const ob = await db.user.create({ data: { email: `adf_other_${Date.now()}@m15.local`, role: "BROKER", officeId: otherOffice.id, name: "adf other" } });
    const otherBroker = { id: ob.id, role: "BROKER", officeId: otherOffice.id } as Actor;
    const noContract = await newInquiry("td0", { targetId: "seed_r3" });
    expect(await code(S.takeDownListingAfterContract(db, broker1, noContract))).toBe("CONTRACT_REQUIRED");
    const inq = await submitted("td", lease(), { listing: "seed_r3" });
    for (const who of [interp, store]) expect(await code(S.takeDownListingAfterContract(db, who, inq))).toBe("FORBIDDEN");
    expect(await code(S.takeDownListingAfterContract(db, otherBroker, inq))).toBe("NOT_FOUND");
    const r = await S.takeDownListingAfterContract(db, broker1, inq, "ip");
    expect(r).toMatchObject({ listingId: "seed_r3", status: "draft", alreadyDown: false });
    expect(await db.auditLog.count({ where: { targetId: "seed_r3", action: { contains: "withdraw" } } })).toBe(1);
    expect(await S.takeDownListingAfterContract(db, admin, inq, "ip")).toMatchObject({ alreadyDown: true });
  });
});
