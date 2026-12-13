/**
 * 부동산 광고료 model (owner decision 2026-12-12) — DB flow. THROWAWAY database only (`prisma migrate deploy` +
 * `prisma db seed`), skipped unless M15_TEST_DATABASE_URL is set. Run it on its own fresh DB:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_tmp_xxx npx vitest run tests/unit/realestate-ad-fee-db.test.ts
 *
 * The broker's 광고료 (부가세 별도) is split QR 매장 8% / 통역원 12% / 플랫폼 나머지 (setting realestate.adFee.splitBp,
 * frozen at confirm); the brokerage fee is stored as a reference only. ADMIN records each (partial) payment as a receipt;
 * shares become payable once ad fee + VAT is fully paid; the settlement month is the month of the receipt that completed
 * the total. Monthly totals per office for the tax invoice. Legacy contracts keep the old split model.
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
    if (e instanceof Error) return /(IMMUTABLE_\w+|PAYOUT_LOCKED|PAYOUT_MONTH_MISMATCH|REFERENCE_FEE_NOT_SPLIT|AD_FEE_OVERPAID|AD_FEE_DERIVED|AD_FEE_NOT_RECEIVABLE)/.exec(e.message)?.[0] ?? e.constructor.name + ":" + e.message.slice(0, 400);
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
    // 기간별·업체별: the 2원 rounding row is counted with the platform share (one share), amounts unchanged
    const day = await R.adminSettlementSummary(db, admin, { groupBy: "party", from: "2026-09-20", to: "2026-09-20" });
    expect(day.rows.find((r) => r.partyTypeId === "pt_platform")).toMatchObject({ count: 1, total: 266_668 });
    expect(day.totals).toMatchObject({ count: 3, total: 333_333 });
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
    expect(item.adFee).toMatchObject({ amount: 333_333, vat: 33_333, total: 366_666, payment: { status: "AWAITING", total: 366_666, paid: 0, remaining: 366_666, paidInFullOn: null, receipts: [] } });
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

  it("partial payments: several receipts, over-payment refused, payable only when fully paid, month = completing receipt", async () => {
    const A = await confirmed("pay");
    const sub = () => S.getContractSubmission(db, admin, A.inq).then((g) => g.submission!);
    const storeShare = async () => ad((await S.getContractSubmission(db, admin, A.inq)).settlement).splits.find((s) => s.partyCode === "STORE")!.status;
    // payment date recorded (September) → still not payable, not closable in September
    await S.patchContractSubmission(db, admin, A.inq, { paymentCompletedAt: "2026-09-25T10:00:00+09:00", reason: "대금 집행" });
    expect(await sub()).toMatchObject({ payable: false, adFeePayment: { status: "AWAITING", paid: 0, remaining: 366_666 } });
    const sep = await P.closeMonth(db, { month: "2026-09" }, admin, "ip", new Date("2026-10-02T00:00:00+09:00"));
    expect(await db.feeSplit.count({ where: { fee: { contractId: A.contractId }, payoutId: { not: null } } })).toBe(0);
    expect(sep.payouts.every((p) => p.total > 0)).toBe(true);
    // validation
    expect(await code(AF.recordAdFeeReceipt(db, broker1, A.inq, receipt("2026-10-05", 1000), "ip", NOV1))).toBe("FORBIDDEN");
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-05", 0), "ip", NOV1))).toMatch(/^ZodError/);
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-05", -5), "ip", NOV1))).toMatch(/^ZodError/);
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-05", 366_667), "ip", NOV1))).toBe("AMOUNT_EXCEEDS_REMAINING");
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-11-02", 1000), "ip", NOV1))).toBe("RECEIVED_DATE_IN_FUTURE");
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, { ...receipt("2026-10-05", 1000), method: "CARD" }, "ip", NOV1))).toMatch(/^ZodError/);
    const pending = await submitted("pend");
    expect(await code(AF.recordAdFeeReceipt(db, admin, pending, receipt("2026-10-05", 1000), "ip", NOV1))).toBe("SUBMISSION_NOT_CONFIRMED");
    expect((await AF.listAdFees(db, admin, { status: "awaiting" })).items.map((i) => i.inquiryId)).toContain(A.inq);

    // 1st part (September) — 일부 입금, not payable
    const r1 = await AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-09-28", 100_000, { reference: "1차" }), "ip", NOV1);
    expect(r1).toMatchObject({ completed: false, warnings: [], payment: { status: "PARTIAL", total: 366_666, paid: 100_000, remaining: 266_666, paidInFullOn: null, settleMonth: null } });
    expect(await sub()).toMatchObject({ payable: false, adFeePayment: { status: "PARTIAL" } });
    expect(await storeShare()).toBe("ESTIMATED");
    expect((await AF.listAdFees(db, admin, { status: "awaiting" })).items.some((i) => i.inquiryId === A.inq)).toBe(false);
    expect((await AF.listAdFees(db, admin, { status: "partial" })).items.find((i) => i.inquiryId === A.inq)).toMatchObject({ paid: 100_000, remaining: 266_666, total: 366_666 });
    // default tab 미수 = 입금 대기 + 일부 입금 (partly paid fees stay visible); counts per tab
    const unpaid = await AF.listAdFees(db, admin, {});
    expect(unpaid.status).toBe("unpaid");
    expect(unpaid.items.find((i) => i.inquiryId === A.inq)).toMatchObject({ paid: 100_000, remaining: 266_666 });
    expect(unpaid.counts.unpaid).toBe(unpaid.counts.awaiting + unpaid.counts.partial);
    expect(unpaid.counts.unpaid).toBe(unpaid.items.length);
    expect(unpaid.counts.partial).toBe((await AF.listAdFees(db, admin, { status: "partial" })).items.length);
    // display: the rounding row (2원) is folded into the remainder party's row; Σ unchanged
    const shares = unpaid.items.find((i) => i.inquiryId === A.inq)!.shares;
    expect(shares.filter((x) => x.partyCode === "PLATFORM").map((x) => [x.amount, x.roundingAmount, x.isRemainder])).toEqual([[266_668, 2, true]]);
    expect(shares.reduce((a, x) => a + x.amount, 0)).toBe(333_333);
    // 계약 확인 대기: the submitted (not yet confirmed) contract is listed; ADMIN only
    const waiting = await AF.pendingContractSubmissions(db, admin);
    expect(waiting.items.find((x) => x.inquiryId === pending)).toMatchObject({ listingNo: expect.any(String), officeName: expect.any(String), adFee: expect.any(Number) });
    expect(waiting.items.some((x) => x.inquiryId === A.inq)).toBe(false);
    expect(waiting.count).toBe(waiting.items.length);
    expect(await code(AF.pendingContractSubmissions(db, broker1))).toBe("FORBIDDEN");
    // over-payment refused: service + DB trigger (a direct insert)
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-03", 266_667), "ip", NOV1))).toBe("AMOUNT_EXCEEDS_REMAINING");
    const subId = (await sub()).id;
    const rawInsert = (id: string, amount: number, on = "2026-10-03") =>
      db.$executeRawUnsafe(`INSERT INTO ad_fee_receipts (id, submission_id, received_on, amount, method, recorded_by, recorded_at) VALUES ('${id}', '${subId}', '${on}', ${amount}, 'TRANSFER', '${admin.id}', now())`);
    expect(await code(rawInsert("raw_over", 266_667))).toBe("AD_FEE_OVERPAID");
    expect(await code(db.$executeRawUnsafe(`INSERT INTO ad_fee_receipts (id, submission_id, received_on, amount, method, recorded_by, recorded_at) VALUES ('raw_pend', (SELECT id FROM contract_submissions WHERE inquiry_id = '${pending}'), '2026-10-03', 1, 'TRANSFER', 'x', now())`))).toBe("AD_FEE_NOT_RECEIVABLE");
    // derived columns are written by the triggers only
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET ad_fee_paid_amount = 366666, ad_fee_paid_in_full_on = '2026-10-01' WHERE id = '${subId}'`))).toBe("AD_FEE_DERIVED");

    // 2nd part (October) — still partial
    const r2 = await AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-03", 200_000), "ip", NOV1);
    expect(r2.payment).toMatchObject({ status: "PARTIAL", paid: 300_000, remaining: 66_666 });
    // 3rd part completes the total → payable, settlement month = October (the completing receipt), not September
    const r3 = await AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-05", 66_666), "ip", NOV1);
    expect(r3).toMatchObject({ completed: true, warnings: [], payment: { status: "PAID", paid: 366_666, remaining: 0, paidInFullOn: "2026-10-05", settleMonth: "2026-10" } });
    expect(r3.payment!.receipts.map((x) => [x.receivedOn, x.amount])).toEqual([["2026-09-28", 100_000], ["2026-10-03", 200_000], ["2026-10-05", 66_666]]);
    expect(await code(AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-06", 1), "ip", NOV1))).toBe("ALREADY_PAID_IN_FULL");
    expect(await db.auditLog.count({ where: { action: "contract.adFee.received", targetId: subId } })).toBe(3);
    expect(await sub()).toMatchObject({ payable: true, adFeePayment: { status: "PAID", paidInFullOn: "2026-10-05" } });
    expect(await storeShare()).toBe("PAYABLE");
    const recv = await AF.listAdFees(db, admin, { status: "received", from: "2026-10-01", to: "2026-10-31" });
    expect(recv.items.find((i) => i.inquiryId === A.inq)).toMatchObject({ adFee: 333_333, vat: 33_333, total: 366_666, paid: 366_666, remaining: 0, inPayout: false });
    expect((await AF.listAdFees(db, admin, { status: "received", from: "2026-09-01", to: "2026-09-30" })).items.some((i) => i.inquiryId === A.inq)).toBe(false);
    const list = await R.adminSettlementContracts(db, admin, { from: "2026-10-01", to: "2026-10-31" });
    expect(list.items.find((i) => i.contractId === A.contractId)).toMatchObject({ settleMonth: "2026-10", adFee: { payment: { status: "PAID" } } });

    // undo ONE receipt (reason required, audited) → back to 일부 입금, not payable
    const ids = r3.payment!.receipts.map((x) => x.id);
    expect(await code(AF.undoAdFeeReceipt(db, admin, A.inq, { receiptId: ids[1] }))).toMatch(/^ZodError/);
    expect(await code(AF.undoAdFeeReceipt(db, admin, A.inq, { receiptId: "nope", reason: "x" }))).toBe("RECEIPT_NOT_FOUND");
    expect(await code(AF.undoAdFeeReceipt(db, admin, pending, { receiptId: ids[1], reason: "x" }))).toBe("RECEIPT_NOT_FOUND");
    expect(await code(AF.undoAdFeeReceipt(db, broker1, A.inq, { receiptId: ids[1], reason: "x" }))).toBe("FORBIDDEN");
    const u = await AF.undoAdFeeReceipt(db, admin, A.inq, { receiptId: ids[1], reason: "다른 계약의 입금" }, "ip");
    expect(u.payment).toMatchObject({ status: "PARTIAL", paid: 166_666, remaining: 200_000, paidInFullOn: null });
    expect(await db.auditLog.count({ where: { action: "contract.adFee.receiptUndone", targetId: subId } })).toBe(1);
    expect(await sub()).toMatchObject({ payable: false });
    expect(await storeShare()).toBe("ESTIMATED");
    // receipts are never edited in place (delete + record again)
    expect(await code(db.$executeRawUnsafe(`UPDATE ad_fee_receipts SET amount = 1 WHERE id = '${ids[0]}'`))).toMatch(/IMMUTABLE_AD_FEE_RECEIPT/);
    // completing again with a receipt dated 10-06 → settlement date = 10-06 (date of the receipt that completed the total)
    expect((await AF.recordAdFeeReceipt(db, admin, A.inq, receipt("2026-10-06", 200_000), "ip", NOV1)).payment).toMatchObject({ status: "PAID", paidInFullOn: "2026-10-06" });

    // close October: the AD_FEE shares of A go into October payouts
    const oct = await P.closeMonth(db, { month: "2026-10" }, admin, "ip", NOV1);
    const inOct = await db.feeSplit.findMany({ where: { fee: { contractId: A.contractId }, payoutId: { not: null } }, include: { payout: true } });
    expect(inOct.map((s) => [s.partyTypeId, Number(s.amount), s.payout!.month]).sort()).toEqual([["pt_interpreter", 39_999, "2026-10"], ["pt_store", 26_666, "2026-10"]]);
    expect(oct.payouts.find((p) => p.partyCode === "STORE")!.total).toBeGreaterThanOrEqual(26_666);
    // where to send the money: store → bank + masked number + holder; assigned interpreter → account managed outside the app
    const octList = await P.listPayouts(db, { month: "2026-10" });
    const storePay = octList.payouts.find((p) => p.accountKind === "STORE" && p.accountId === "seed_store_1")!;
    expect(storePay.bank).toEqual({ status: "REGISTERED", bankName: expect.any(String), accountMasked: expect.stringMatching(/^\*{4}\d{4}$/), holder: expect.any(String) });
    expect(JSON.stringify(octList)).not.toContain((await db.store.findUniqueOrThrow({ where: { id: "seed_store_1" } })).bankAccount);
    expect(octList.payouts.find((p) => p.partyCode === "INTERPRETER")!.bank).toEqual({ status: "EXTERNAL" });
    // '전체 번호 보기': full number, PII-logged; interpreter: nothing read; ADMIN only
    const PB = await import("@/server/settlement/payee-bank");
    const logs = () => db.piiAccessLog.count({ where: { purpose: "settlement.payee_bank" } });
    const before = await logs();
    const full = await PB.revealPayeeBank(db, admin, { accountKind: "STORE", accountId: "seed_store_1" }, "ip");
    expect(full).toMatchObject({ registered: true, bankAccount: (await db.store.findUniqueOrThrow({ where: { id: "seed_store_1" } })).bankAccount });
    expect(await logs()).toBe(before + 1);
    const ip = octList.payouts.find((p) => p.partyCode === "INTERPRETER")!;
    expect(await PB.revealPayeeBank(db, admin, { accountKind: ip.accountKind, accountId: ip.accountId }, "ip")).toMatchObject({ registered: false, external: true });
    expect(await logs()).toBe(before + 1);
    for (const who of [broker1, store, interp]) expect(await code(PB.revealPayeeBank(db, who, { accountKind: "STORE", accountId: "seed_store_1" }))).toBe("FORBIDDEN");
    expect(await code(PB.revealPayeeBank(db, admin, { accountKind: "STORE", accountId: "nope" }))).toBe("NOT_FOUND");
    // 이체 목록 (full numbers, PII-logged per payee)
    const tl = await PB.transferList(db, admin, octList.payouts, "ip");
    expect(tl.length).toBe(octList.payouts.filter((p) => p.status === "PENDING").length);
    expect(tl.find((r) => r[8] === ip.id)?.[3]).toBe("앱 밖에서 관리");
    expect(await db.piiAccessLog.count({ where: { purpose: "settlement.transfer_list", targetId: "seed_store_1" } })).toBeGreaterThanOrEqual(1);
    expect(await code(PB.transferList(db, broker1, octList.payouts))).toBe("FORBIDDEN");
    // payout lock: no receipt can be undone any more — service + DB triggers (delete / derived state / legacy columns)
    const now3 = (await sub()).adFeePayment!.receipts.map((x) => x.id);
    for (const id of now3) expect(await code(AF.undoAdFeeReceipt(db, admin, A.inq, { receiptId: id, reason: "x" }))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM ad_fee_receipts WHERE id = '${now3[0]}'`))).toBe("PAYOUT_LOCKED");
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET ad_fee_received_on = '2026-10-07', ad_fee_received_amount = 366666, ad_fee_received_method = 'TRANSFER', ad_fee_received_by = 'x', ad_fee_received_at = now() WHERE inquiry_id = '${A.inq}'`))).toBe("PAYOUT_LOCKED");
    // a share can only enter a payout of its full-payment month
    const B = await confirmed("payB");
    await AF.recordAdFeeReceipt(db, admin, B.inq, receipt("2026-11-03", 366_666), "ip", DEC2);
    const bShare = await db.feeSplit.findFirstOrThrow({ where: { fee: { contractId: B.contractId }, partyTypeId: "pt_store" } });
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_splits SET payout_id = '${inOct[0]!.payoutId}' WHERE id = '${bShare.id}'`))).toBe("PAYOUT_MONTH_MISMATCH");
    // receipts into a closed month: a partial one → no warning (nothing becomes payable); the completing one → warning; reopen picks it up
    const L = await confirmed("late");
    expect((await AF.recordAdFeeReceipt(db, admin, L.inq, receipt("2026-10-10", 66_666), "ip", DEC2)).warnings).toEqual([]);
    const late = await AF.recordAdFeeReceipt(db, admin, L.inq, receipt("2026-10-20", 300_000), "ip", DEC2);
    expect(late).toMatchObject({ completed: true, warnings: ["MONTH_ALREADY_CLOSED:2026-10"] });
    expect((await P.listPayouts(db, { month: "2026-10" })).notInPayout.count).toBeGreaterThan(0);
  });

  it("migration: a legacy single receipt is carried into ad_fee_receipts (SQL function of the migration, idempotent)", async () => {
    const M = await confirmed("mig");
    const m = await db.contractSubmission.findUniqueOrThrow({ where: { inquiryId: M.inq } });
    // the pre-migration state: the single-receipt columns filled by the old service
    await db.$executeRawUnsafe(
      `UPDATE contract_submissions SET ad_fee_received_on = '2026-11-08', ad_fee_received_amount = 366666, ad_fee_received_method = 'CASH', ad_fee_received_ref = '이전 기록', ad_fee_received_by = '${admin.id}', ad_fee_received_at = '2026-11-08 03:00:00' WHERE id = '${m.id}'`,
    );
    const n = await db.$queryRawUnsafe<{ n: number }[]>(`SELECT "m15_ad_fee_carry_legacy_receipts"() AS n`);
    expect(Number(n[0]!.n)).toBe(1);
    const rows = await db.adFeeReceipt.findMany({ where: { submissionId: m.id } });
    expect(rows.map((r) => [r.id, r.receivedOn.toISOString().slice(0, 10), Number(r.amount), r.method, r.reference, r.recordedBy])).toEqual([[`afr_legacy_${m.id}`, "2026-11-08", 366_666, "CASH", "이전 기록", admin.id]]);
    expect((await S.getContractSubmission(db, admin, M.inq)).submission).toMatchObject({ payable: true, adFeePayment: { status: "PAID", paidInFullOn: "2026-11-08", settleMonth: "2026-11" } });
    expect(Number((await db.$queryRawUnsafe<{ n: number }[]>(`SELECT "m15_ad_fee_carry_legacy_receipts"() AS n`))[0]!.n)).toBe(0);
    // the carried receipt behaves like any other (undo while not in a payout)
    await AF.undoAdFeeReceipt(db, admin, M.inq, { receiptId: `afr_legacy_${m.id}`, reason: "이전 기록 정리" });
    expect((await S.getContractSubmission(db, admin, M.inq)).submission).toMatchObject({ payable: false, adFeePayment: { status: "AWAITING" } });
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
    expect(await code(AF.recordAdFeeReceipt(db, admin, X.inq, receipt("2026-11-05", 440_001), "ip", DEC2))).toBe("AMOUNT_EXCEEDS_REMAINING");
    // one partial receipt is enough to lock the amount
    await AF.recordAdFeeReceipt(db, admin, X.inq, receipt("2026-11-05", 40_000), "ip", DEC2);
    expect(await code(C.setContractOverride(db, X.contractId, { splits: rows, feeAmounts: { AD_FEE: 500_000 } }, "다시", admin))).toBe("AD_FEE_RECEIVED");
    await AF.recordAdFeeReceipt(db, admin, X.inq, receipt("2026-11-06", 400_000), "ip", DEC2);
    expect(await code(C.setContractOverride(db, X.contractId, { splits: rows, feeAmounts: { AD_FEE: 500_000 } }, "다시", admin))).toBe("AD_FEE_RECEIVED");
    // a split-only change (same amount) is still possible until a payout
    await C.setContractOverride(db, X.contractId, { splits: rows, feeAmounts: { AD_FEE: 400_000 } }, "매장만 확인", admin);
  });

  it("broker 내 정산: own office only, ad fee + VAT + paid / remaining + status (일부 입금), no shares of others", async () => {
    const part = await confirmed("bpart", lease({ contractDate: "2026-12-01" }));
    await AF.recordAdFeeReceipt(db, admin, part.inq, receipt("2026-12-01", 100_000), "ip", DEC2);
    const mine = await AF.brokerAdFees(db, broker1, { from: "2026-09-01", to: "2026-12-31" }, DEC2);
    expect(mine.items.length).toBeGreaterThan(0);
    expect(new Set(mine.items.map((i) => i.status))).toEqual(new Set(["REVIEW", "AWAITING", "PARTIAL", "PAID"]));
    const rec = mine.items.find((i) => i.status === "PAID" && i.paidInFullOn === "2026-10-06")!;
    expect(rec).toMatchObject({ adFee: 333_333, vat: 33_333, total: 366_666, paid: 366_666, remaining: 0 });
    expect(mine.items.find((i) => i.inquiryId === part.inq)).toMatchObject({ status: "PARTIAL", total: 366_666, paid: 100_000, remaining: 266_666, paidInFullOn: null, estimated: false });
    expect(mine.items.find((i) => i.status === "REVIEW")).toMatchObject({ paid: 0, remaining: 0, estimated: true });
    expect(JSON.stringify(mine)).not.toMatch(/partyCode|STORE|INTERPRETER|accountId|seed_store|interp|receipts|recordedBy/);
    expect(mine.totals.total).toBe(mine.items.reduce((x, i) => x + i.total, 0));
    expect(mine.totals.paid).toBe(mine.items.reduce((x, i) => x + i.paid, 0));
    expect(mine.totals.remaining).toBe(mine.items.filter((i) => i.status === "AWAITING" || i.status === "PARTIAL").reduce((x, i) => x + i.remaining, 0));
    expect(mine.totals.partialCount).toBeGreaterThanOrEqual(1);
    expect((await AF.brokerAdFees(db, broker3, { from: "2026-09-01", to: "2026-12-31" }, DEC2)).items).toEqual([]);
    for (const who of [admin, store, interp]) expect(await code(AF.brokerAdFees(db, who, {}, DEC2))).toBe("FORBIDDEN");
    for (const who of [broker1, store, interp]) expect(await code(AF.listAdFees(db, who, {}))).toBe("FORBIDDEN");
    // QR store / interpreter own views show their ad fee shares, never the broker's amounts; a partly paid ad fee stays 예상
    const st = await R.ownSettlement(db, store, { from: "2026-09-01", to: "2026-12-31" });
    expect(st.items.some((i) => i.amount === 26_666 && i.payerSide === "AD_FEE" && i.status === "PAYABLE")).toBe(true);
    expect(st.items.filter((i) => i.payerSide === "AD_FEE" && i.contractDate === "2026-12-01").every((i) => i.status === "ESTIMATED" && i.adFeeReceivedOn === null)).toBe(true);
    expect(JSON.stringify(st)).not.toMatch(/feeAmount|transactionAmount|adFeeAmount/);
  });

  it("월별 광고료 합계 (세금계산서용): per office per month by the KST month of the ADMIN confirmation; 미수금 with a partial payment", async () => {
    // the offices' contracts confirmed in "2025-03" (KST): set reviewed_at of fresh contracts (allowed on a confirmed submission)
    const setConfirmedAt = (inq: string, at: string) => db.$executeRawUnsafe(`UPDATE contract_submissions SET reviewed_at = '${at}' WHERE inquiry_id = '${inq}'`);
    const a1 = await confirmed("inv1");
    const a2 = await confirmed("inv2", lease({ adFeeAmount: 500_000 }));
    const a3 = await confirmed("inv3", lease({ adFeeAmount: 100_000 }));
    await setConfirmedAt(a1.inq, "2025-02-28 16:00:00"); // = 2025-03-01 01:00 KST → March
    await setConfirmedAt(a2.inq, "2025-03-31 14:59:59"); // = 2025-03-31 23:59:59 KST → March
    await setConfirmedAt(a3.inq, "2025-03-31 15:00:00"); // = 2025-04-01 00:00 KST → April
    await AF.recordAdFeeReceipt(db, admin, a1.inq, receipt("2026-11-10", 366_666), "ip", DEC2);
    await AF.recordAdFeeReceipt(db, admin, a2.inq, receipt("2026-11-10", 200_000), "ip", DEC2);
    // a second office (its own listing and broker)
    await db.listing.update({ where: { id: "seed_r4" }, data: { officeId: "seed_office_2" } });
    let b1: string;
    try {
      const inq = await newInquiry("inv4", { targetId: "seed_r4", officeId: "seed_office_2" });
      const pdf = PDF();
      const doc = (await raw.uploadRawAsset(broker3, "seed_r4", { body: streamOf(pdf), name: "c.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
      await S.submitContract(db, broker3, inq, { ...lease({ adFeeAmount: 200_000 }), documentRawAssetId: doc.id });
      await S.confirmContractSubmission(db, admin, inq, {});
      b1 = inq;
    } finally {
      await db.listing.update({ where: { id: "seed_r4" }, data: { officeId: "seed_office_1" } });
    }
    await setConfirmedAt(b1, "2025-03-10 03:00:00");
    await AF.recordAdFeeReceipt(db, admin, b1, receipt("2026-11-11", 50_000), "ip", DEC2);

    const mar = await AF.monthlyAdFeeSummary(db, admin, { from: "2025-03" }, DEC2);
    const pick = ({ month, officeId, officeName, contracts, adFee, vat, total, paid, unpaid }: (typeof mar.items)[number]) => ({ month, officeId, officeName, contracts, adFee, vat, total, paid, unpaid });
    expect([...mar.items].sort((x, y) => x.officeId.localeCompare(y.officeId)).map(pick)).toEqual([
      // 500,000 VAT 50,000; 333,333 VAT 33,333 → 833,333 + 83,333 = 916,666; paid 366,666 + 200,000
      { month: "2025-03", officeId: "seed_office_1", officeName: expect.any(String), contracts: 2, adFee: 833_333, vat: 83_333, total: 916_666, paid: 566_666, unpaid: 350_000 },
      { month: "2025-03", officeId: "seed_office_2", officeName: expect.any(String), contracts: 1, adFee: 200_000, vat: 20_000, total: 220_000, paid: 50_000, unpaid: 170_000 },
    ]);
    expect(mar.totals).toEqual({ contracts: 3, adFee: 1_033_333, vat: 103_333, total: 1_136_666, paid: 616_666, unpaid: 520_000 });
    const range = await AF.monthlyAdFeeSummary(db, admin, { from: "2025-03", to: "2025-04" }, DEC2);
    expect(range.items.filter((i) => i.month === "2025-04").map(pick)).toEqual([{ month: "2025-04", officeId: "seed_office_1", officeName: expect.any(String), contracts: 1, adFee: 100_000, vat: 10_000, total: 110_000, paid: 0, unpaid: 110_000 }]);
    // default = the current KST month; CSV of the same rows
    expect((await AF.monthlyAdFeeSummary(db, admin, {}, DEC2)).from).toBe("2026-12");
    const csv = AF.monthlyAdFeeCsv(mar);
    expect(csv.filename).toBe("ad-fee-monthly-2025-03.csv");
    const lines = csv.body.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('"미수금"');
    expect(lines.some((l) => l.includes('"seed_office_1"') && l.endsWith('"566666","350000"'))).toBe(true);
    // tax-invoice facts of the office + 물건 번호 per row (read from the office / contracts)
    const o1 = await db.brokerOffice.findUniqueOrThrow({ where: { id: "seed_office_1" } });
    const r1 = mar.items.find((i) => i.officeId === "seed_office_1")!;
    expect(r1).toMatchObject({ bizRegNo: o1.bizRegNo ?? "", representative: o1.brokerName, vatType: o1.vatType });
    expect(r1.listingNos).toHaveLength(2);
    expect(lines[0]).toContain('"사업자등록번호","대표자 성명","과세 유형","물건 번호"');
    expect(lines.find((l) => l.includes('"seed_office_1"'))).toContain(r1.listingNos.join(" "));
    // per-contract CSV
    const det = AF.monthlyAdFeeDetailCsv(mar);
    expect(det.filename).toBe("ad-fee-contracts-2025-03.csv");
    expect(det.body.replace(/^﻿/, "").trim().split("\r\n")).toHaveLength(1 + 3);
    expect(mar.details.map((x) => x.listingNo).sort()).toEqual([...r1.listingNos, ...mar.items.find((i) => i.officeId === "seed_office_2")!.listingNos].sort());
    // validation + ADMIN only
    expect(await code(AF.monthlyAdFeeSummary(db, admin, { from: "2025-13" }, DEC2))).toBe("BAD_MONTH");
    expect(await code(AF.monthlyAdFeeSummary(db, admin, { from: "2025-04", to: "2025-03" }, DEC2))).toBe("BAD_PERIOD");
    expect(await code(AF.monthlyAdFeeSummary(db, admin, { from: "2022-01", to: "2025-03" }, DEC2))).toBe("PERIOD_TOO_LONG");
    for (const who of [broker1, broker3, store, interp]) expect(await code(AF.monthlyAdFeeSummary(db, who, {}, DEC2))).toBe("FORBIDDEN");
  });

  it("revenue: platform share by the month the ad fee became fully paid (VAT excluded); partly paid ad fees not counted", async () => {
    const oct = (await AF.realEstateAdRevenueByMonth(db, "2026-10", "2026-10")).get("2026-10")!;
    expect(oct.count).toBeGreaterThanOrEqual(2);
    expect(oct.gross).toBe(BigInt(333_333) * BigInt(oct.count));
    expect(oct.platform).toBe(BigInt(266_668) * BigInt(oct.count));
    // a contract paid in two parts (September + November) counts in November only
    const R2 = await confirmed("rev");
    const before = (await AF.realEstateAdRevenueByMonth(db, "2026-09", "2026-11")).get("2026-11")?.count ?? 0;
    await AF.recordAdFeeReceipt(db, admin, R2.inq, receipt("2026-09-30", 66_666), "ip", DEC2);
    const mid = await AF.realEstateAdRevenueByMonth(db, "2026-09", "2026-11");
    expect([mid.get("2026-09")?.count ?? 0, mid.get("2026-11")?.count ?? 0]).toEqual([0, before]);
    await AF.recordAdFeeReceipt(db, admin, R2.inq, receipt("2026-11-20", 300_000), "ip", DEC2);
    const after = await AF.realEstateAdRevenueByMonth(db, "2026-09", "2026-11");
    expect(after.get("2026-11")!.count).toBe(before + 1);
    expect(after.get("2026-09")).toBeUndefined();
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

  it("이 매물 계약 완료로 내리기: BROKER of the own office or ADMIN, after a contract submission; audited close_contract", async () => {
    const otherOffice = await db.brokerOffice.create({ data: { name: "다른 사무소", addr: "제주시", tel: "064", regNo: "adf", brokerName: "다" } });
    const ob = await db.user.create({ data: { email: `adf_other_${Date.now()}@m15.local`, role: "BROKER", officeId: otherOffice.id, name: "adf other" } });
    const otherBroker = { id: ob.id, role: "BROKER", officeId: otherOffice.id } as Actor;
    const noContract = await newInquiry("td0", { targetId: "seed_r3" });
    expect(await code(S.takeDownListingAfterContract(db, broker1, noContract))).toBe("CONTRACT_REQUIRED");
    const inq = await submitted("td", lease(), { listing: "seed_r3" });
    for (const who of [interp, store]) expect(await code(S.takeDownListingAfterContract(db, who, inq))).toBe("FORBIDDEN");
    expect(await code(S.takeDownListingAfterContract(db, otherBroker, inq))).toBe("NOT_FOUND");
    const r = await S.takeDownListingAfterContract(db, broker1, inq, "ip");
    // 계약 완료(비공개) (2026-12-13): approval and translations kept, off customer screens
    expect(r).toMatchObject({ listingId: "seed_r3", status: "contracted", alreadyDown: false });
    expect(await db.auditLog.count({ where: { targetId: "seed_r3", action: "listing.close_contract" } })).toBe(1);
    expect(await S.takeDownListingAfterContract(db, admin, inq, "ip")).toMatchObject({ alreadyDown: true });
  });
});
