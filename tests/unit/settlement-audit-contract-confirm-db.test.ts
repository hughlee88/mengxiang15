/**
 * Settlement audit — contract submission → ADMIN confirm (2026-12-01 revision; findings on legacy contracts, DB freeze,
 * payee freeze and payout lock fixed by migration 20261201170000_contract_confirm_freeze). THROWAWAY database only
 * (`prisma migrate deploy` + `prisma db seed`), skipped unless M15_AUDIT_DATABASE_URL is set. Creates its own inquiries
 * and fee rule versions, so run it on a freshly seeded DB (not shared with settlement-audit-db / w1-broker-flow-db).
 * Since the 광고료 model (2026-12-12) confirm creates ad-fee contracts; the checks of the old brokerage-fee split and
 * payment-date payability use confirmLegacy (contracts confirmed before then):
 *   M15_AUDIT_DATABASE_URL=postgresql://…/m15_audit_xxx npx vitest run tests/unit/settlement-audit-contract-confirm-db.test.ts
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";
import { splitAmount } from "@/server/settlement/split";
import { confirmLegacy } from "./legacy-confirm";

const URL = process.env.M15_AUDIT_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;
let storageDir = "";

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return /IMMUTABLE_\w+/.exec(e.message)?.[0] ?? e.constructor.name + ":" + e.message.slice(0, 600);
    throw e;
  }
}
function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let done = false;
  return new ReadableStream({ pull(c) { if (done) return c.close(); c.enqueue(bytes); done = true; } });
}
let pdfSeq = 0;
/** unique bytes per call (uploads are de-duplicated by sha256) */
const PDF = (n: number) => {
  const b = new Uint8Array(n).fill(0x41);
  b.set([..."%PDF-1.7\n"].map((c) => c.charCodeAt(0)));
  b.set([...`%aud-${Date.now()}-${++pdfSeq}`].map((c) => c.charCodeAt(0)), 16);
  return b;
};
const B = (x: number) => BigInt(x);

type Snap = {
  version: number;
  splits: { dealKind: string; payerSide: string; partyTypeId: string; ratioBp: number }[];
  brackets: { propertyClass: string; dealKind: string; minAmount: number; maxAmount: number | null; rateBp: number; capAmount: number | null }[];
  rentFormula: { monthlyMultiplier: number; fallbackMultiplier: number; fallbackThreshold: number };
  rounding: { mode: "FLOOR" | "CEIL" | "ROUND"; unit: number };
  remainderPartyTypeId: string;
  partyTypes: Record<string, { code: string; resolver: string }>;
};

/** HANDOFF 3.6 formula over SNAPSHOT data (W4 engine does not exist yet) → per-party amounts for the tenant side */
function tenantSplitFromSnapshot(s: Snap, deposit: bigint, monthly: bigint) {
  let conv = deposit + monthly * B(s.rentFormula.monthlyMultiplier);
  if (conv < B(s.rentFormula.fallbackThreshold)) conv = deposit + monthly * B(s.rentFormula.fallbackMultiplier);
  const br = s.brackets.find((b) => b.propertyClass === "HOUSING" && b.dealKind === "LEASE" && conv >= B(b.minAmount) && (b.maxAmount === null || conv < B(b.maxAmount)));
  if (!br) return null;
  let fee = (conv * B(br.rateBp)) / B(10000);
  if (br.capAmount !== null && fee > B(br.capAmount)) fee = B(br.capAmount);
  const rows = s.splits.filter((x) => x.dealKind === "LEASE" && x.payerSide === "TENANT");
  return { conv, fee, rows: splitAmount(fee, rows, s.rounding, s.remainderPartyTypeId) };
}
/** the store's party type is found through the DATA (resolver), never by name */
const storeAmount = (s: Snap, rows: ReturnType<typeof splitAmount>) =>
  rows.filter((r) => s.partyTypes[r.partyTypeId]?.resolver === "ATTRIBUTED_STORE").reduce((a, r) => a + r.amount, B(0));

d("settlement audit — contract confirm (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let S: typeof import("@/server/contracts/submissions");
  let raw: typeof import("@/server/raw/service");
  let FR: typeof import("@/server/settlement/fee-rules");
  let C: typeof import("@/server/settlement/contracts");
  let admin: Actor, broker1: Actor, broker2: Actor, interp: Actor, store: Actor, otherBroker: Actor;
  const lease = (deposit: number, monthlyRent: number, extra: Record<string, unknown> = {}) =>
    ({ dealKind: "LEASE", contractDate: "2026-12-01", deposit, monthlyRent, leaseStart: "2026-12-05", leaseEnd: "2027-06-05", adFeeAmount: 300_000, ...extra });

  async function newInquiry(tag: string, patch: Record<string, unknown> = {}) {
    const src = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = src as typeof src & { createdAt?: Date; updatedAt?: Date };
    void _i; void _c; void _u;
    const id = `aud_${tag}_${Date.now()}`;
    await db.inquiry.create({ data: { ...(rest as object), id, status: "CONTACTED", contractedAt: null, paidAt: null, deposit: null, monthlyRent: null, contractAmount: null, ...patch } as never });
    return id;
  }
  async function contractDoc(listingId = "seed_r1") {
    const pdf = PDF(4000);
    return (await raw.uploadRawAsset(broker1, listingId, { body: streamOf(pdf), name: "계약서.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
  }
  const bump = (storeBp: number, interpBp: number, reason: string) =>
    FR.deriveFeeRuleVersion(db, (c) => ({
      ...c,
      splits: c.splits.map((s) =>
        s.dealKind === "LEASE" && s.payerSide === "TENANT"
          ? s.partyTypeId === "pt_store" ? { ...s, ratioBp: storeBp } : s.partyTypeId === "pt_interpreter" ? { ...s, ratioBp: interpBp } : s
          : s),
    }), admin, { reason });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-audit-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    S = await import("@/server/contracts/submissions");
    raw = await import("@/server/raw/service");
    FR = await import("@/server/settlement/fee-rules");
    C = await import("@/server/settlement/contracts");
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    broker2 = await u("broker2@m15.local");
    interp = await u("interp1@m15.local");
    store = await u("store1@m15.local");
    const office2 = await db.brokerOffice.create({ data: { name: "감사 다른 사무소", addr: "제주시", tel: "064", regNo: "aud", brokerName: "감" } });
    const ob = await db.user.create({ data: { email: `aud_other_${Date.now()}@m15.local`, role: "BROKER", officeId: office2.id, name: "aud other" } });
    otherBroker = { id: ob.id, role: "BROKER", officeId: office2.id } as Actor;
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("worked example via the confirmed contract snapshot: 10,000,000 + 650,000 → fee 300,000 → store 18,000; payable only when CONFIRMED + paid", async () => {
    const inq = await newInquiry("worked");
    const doc = await contractDoc();
    // broker already records payment completion, but it is NOT payable before ADMIN confirmation
    const paidAt = new Date(Date.now() - 3_600_000).toISOString();
    const s = await S.submitContract(db, broker1, inq, lease(10_000_000, 650_000, { documentRawAssetId: doc.id, paymentCompletedAt: paidAt }));
    expect(s).toMatchObject({ status: "SUBMITTED", payable: false });
    const conf = await confirmLegacy(db, admin, inq);
    expect(conf.submission).toMatchObject({ status: "CONFIRMED", payable: true });
    expect(JSON.stringify(conf)).not.toMatch(/consult|guarantee|incentive/i);
    const c = await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: inq } });
    const snap = c.feeRuleSnapshot as unknown as Snap;
    expect(JSON.stringify(snap)).not.toMatch(/consult|guarantee|incentive/i);
    const r = tenantSplitFromSnapshot(snap, c.deposit!, c.monthlyRent!)!;
    expect(r.conv).toBe(B(75_000_000));
    expect(r.fee).toBe(B(300_000));
    expect(storeAmount(snap, r.rows)).toBe(B(18_000));
    expect(r.rows.reduce((a, x) => a + x.amount, B(0))).toBe(B(300_000));
    // the inquiry carries paidAt from the submission (payment done) and its store attribution
    expect(await db.inquiry.findUniqueOrThrow({ where: { id: inq } })).toMatchObject({ storeId: "seed_store_1", status: "CONTRACTED" });
  });

  it("small share: fee 100,000 → store 6,000 paid as is (snapshot ratio, no minimum)", async () => {
    const c = await db.contract.findFirstOrThrow({ where: { inquiryId: { startsWith: "aud_worked_" } } });
    const snap = c.feeRuleSnapshot as unknown as Snap;
    const rows = splitAmount(B(100_000), snap.splits.filter((x) => x.dealKind === "LEASE" && x.payerSide === "TENANT"), snap.rounding, snap.remainderPartyTypeId);
    expect(storeAmount(snap, rows)).toBe(B(6_000));
  });

  it("snapshot is taken at CONFIRM time (not submit time) and never changes afterwards", async () => {
    const inq = await newInquiry("snap");
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, lease(10_000_000, 650_000, { documentRawAssetId: doc.id }));
    const vNew = await bump(800, 1200, "audit: store 8% after submit, before confirm");
    const conf = await S.confirmContractSubmission(db, admin, inq, {});
    expect(conf.contract.feeRuleVersion).toBe(vNew.version);
    const c = await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: inq } });
    const snap = c.feeRuleSnapshot as unknown as Snap;
    const r = tenantSplitFromSnapshot(snap, c.deposit!, c.monthlyRent!)!;
    expect(storeAmount(snap, r.rows)).toBe(B(24_000)); // 8% × 300,000 — follows the settings
    // settings change afterwards → this contract's amounts stay
    await bump(600, 1400, "audit: back to initial values");
    const c2 = await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: inq } });
    expect(c2.feeRuleVersionId).toBe(c.feeRuleVersionId);
    expect(storeAmount(c2.feeRuleSnapshot as unknown as Snap, tenantSplitFromSnapshot(c2.feeRuleSnapshot as unknown as Snap, c2.deposit!, c2.monthlyRent!)!.rows)).toBe(B(24_000));
    expect(await code(db.$executeRawUnsafe(`UPDATE contracts SET fee_rule_snapshot = '{}'::jsonb WHERE id = '${c.id}'`))).toBe("IMMUTABLE_SNAPSHOT");
  });

  /**
   * a fee share of `contractId` put into a payout (W4 linkage). Confirmed contracts already have engine-made shares
   * (W4) — one of them is attached; legacy contracts get a hand-made fee + share.
   */
  async function paidOutShare(contractId: string, tag: string) {
    const payout = await db.payout.create({ data: { partyTypeId: "pt_store", accountKind: "STORE", accountId: `seed_store_1_${tag}_${Date.now()}`, month: "2026-12", total: B(18_000), dueDate: new Date("2027-01-05") } });
    const existing = await db.feeSplit.findFirst({ where: { fee: { contractId } } });
    if (existing) {
      await db.feeSplit.update({ where: { id: existing.id }, data: { payoutId: payout.id } });
      return;
    }
    const fee = await db.brokerageFee.create({ data: { contractId, side: "TENANT", transactionAmount: B(75_000_000), feeAmount: B(300_000) } });
    const share = { feeId: fee.id, partyTypeId: "pt_store", accountKind: "STORE" as const, accountId: "seed_store_1", ratioBp: 600, amount: B(18_000), payoutId: payout.id };
    // since w4_settlement_fixes the DB refuses a share of a contract without payment time in a payout
    // (fee_splits_payout_month → PAYOUT_MONTH_MISMATCH); the fixture simulates data from before that guard
    expect(await code(db.feeSplit.create({ data: share }))).toMatch(/PAYOUT_MONTH_MISMATCH/);
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "fee_splits" DISABLE TRIGGER "fee_splits_payout_month"`);
      await tx.feeSplit.create({ data: share });
      await tx.$executeRawUnsafe(`ALTER TABLE "fee_splits" ENABLE TRIGGER "fee_splits_payout_month"`);
    });
  }

  it("legacy contract (no confirmed submission) is SUPERSEDED on confirm by a new row with the confirm-time snapshot; old row kept frozen as history", async () => {
    const inq = await newInquiry("pre");
    const vOld = await FR.getFeeRuleVersionAt(db);
    const legacy = (await db.$transaction((tx) => C.createContract(tx, { inquiryId: inq, dealKind: "LEASE", deposit: B(1), monthlyRent: B(1) }, admin))).contract;
    const vNew = await bump(700, 1300, "audit: change before confirm of a pre-existing contract");
    expect(vNew.version).toBeGreaterThan(vOld!.version);
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, lease(10_000_000, 650_000, { documentRawAssetId: doc.id }));
    const conf = await S.confirmContractSubmission(db, admin, inq, {});
    expect(conf.contract.feeRuleVersion).toBe(vNew.version); // confirm-time rules, not the legacy snapshot
    expect(conf.contract.supersedesId).toBe(legacy.id);
    expect(conf.contract.id).not.toBe(legacy.id);
    const c = await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: inq } });
    expect(c).toMatchObject({ id: conf.contract.id, deposit: B(10_000_000), monthlyRent: B(650_000), supersededAt: null });
    expect(conf.submission.contractId).toBe(c.id);
    const r = tenantSplitFromSnapshot(c.feeRuleSnapshot as unknown as Snap, c.deposit!, c.monthlyRent!)!;
    expect(storeAmount(c.feeRuleSnapshot as unknown as Snap, r.rows)).toBe(B(21_000)); // 7% × 300,000
    // history: the legacy row is untouched (amounts + snapshot), retired, and frozen
    const old = await db.contract.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(old).toMatchObject({ deposit: B(1), monthlyRent: B(1), feeRuleVersionId: legacy.feeRuleVersionId, currentForInquiryId: null });
    expect(old.supersededAt).not.toBeNull();
    expect(JSON.stringify(old.feeRuleSnapshot)).toBe(JSON.stringify(legacy.feeRuleSnapshot));
    expect(await db.contract.count({ where: { inquiryId: inq } })).toBe(2);
    expect(await code(db.$executeRawUnsafe(`UPDATE contracts SET deposit = 2 WHERE id = '${legacy.id}'`))).toBe("IMMUTABLE_SUPERSEDED");
    expect(await code(db.$executeRawUnsafe(`UPDATE contracts SET current_for_inquiry_id = inquiry_id, superseded_at = NULL WHERE id = '${legacy.id}'`))).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: "contract.supersede.fromSubmission", targetId: legacy.id } })).toBe(1);
    // already confirmed → refused
    expect(await code(S.confirmContractSubmission(db, admin, inq, {}))).toBe("CONTRACT_ALREADY_CONFIRMED");
    await bump(600, 1400, "audit: restore");
  });

  it("legacy contract with a paid-out share cannot be superseded (PAYOUT_LOCKED); nothing changes", async () => {
    const inq = await newInquiry("prepaid");
    const legacy = (await db.$transaction((tx) => C.createContract(tx, { inquiryId: inq, dealKind: "LEASE", deposit: B(1), monthlyRent: B(1) }, admin))).contract;
    await paidOutShare(legacy.id, "legacy");
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, lease(10_000_000, 650_000, { documentRawAssetId: doc.id }));
    expect(await code(S.confirmContractSubmission(db, admin, inq, {}))).toBe("PAYOUT_LOCKED");
    expect(await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: inq } })).toMatchObject({ id: legacy.id, deposit: B(1) });
    expect((await S.getContractSubmission(db, admin, inq)).submission?.status).toBe("SUBMITTED");
  });

  it("payee accounts are frozen at confirm: later re-attribution / interpreter change does not change who gets paid", async () => {
    const inq = await newInquiry("payee");
    const src = await db.inquiry.findUniqueOrThrow({ where: { id: inq } });
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, lease(10_000_000, 650_000, { documentRawAssetId: doc.id }));
    const conf = await S.confirmContractSubmission(db, admin, inq, {});
    const byResolver = (p: typeof conf.contract.payees, r: string) => p?.parties.filter((x) => x.resolver === r).map((x) => x.accountId);
    expect(byResolver(conf.contract.payees, "ATTRIBUTED_STORE")).toEqual(["seed_store_1"]);
    expect(byResolver(conf.contract.payees, "ASSIGNED_INTERPRETER")).toEqual([src.interpreterId]);
    // 광고료 model: the office pays the ad fee and has no share → no OFFICE payee
    expect(byResolver(conf.contract.payees, "OFFICE")).toEqual([]);
    expect(byResolver(conf.contract.payees, "PLATFORM")?.every((x) => x === null)).toBe(true);
    // every party type with a share of the frozen ad fee split has a payee entry — found through data, not names
    const c = await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: inq } });
    const ids = new Set((c.feeInputs as { adFee: { rows: { partyTypeId: string }[] } }).adFee.rows.map((x) => x.partyTypeId));
    expect(ids.size).toBe(3);
    for (const id of ids) expect(conf.contract.payees?.parties.some((p) => p.partyTypeId === id)).toBe(true);
    // re-attribution after confirm: since W2 the DB itself refuses it (inquiries_attribution_guard → IMMUTABLE_ATTRIBUTION);
    // an interpreter change is still possible and must not change the frozen payees either
    const { nextStoreCode } = await import("@/server/stores/code");
    const store2 = await db.store.create({ data: { name: "aud store", code: await nextStoreCode(db) } });
    expect(await code(db.inquiry.update({ where: { id: inq }, data: { storeId: store2.id } }))).toBe("IMMUTABLE_ATTRIBUTION");
    await db.inquiry.update({ where: { id: inq }, data: { interpreterId: null } });
    const c2 = await db.contract.findUniqueOrThrow({ where: { id: c.id } });
    expect(JSON.stringify(c2.payeeSnapshot)).toBe(JSON.stringify(c.payeeSnapshot));
    expect(await code(db.$executeRawUnsafe(`UPDATE contracts SET payee_snapshot = '{}'::jsonb WHERE id = '${c.id}'`))).toBe("IMMUTABLE_SNAPSHOT");
  });

  it("RBAC + scope: only ADMIN confirms / rejects; reject needs a reason; broker only for own office", async () => {
    const inq = await newInquiry("rbac");
    const doc = await contractDoc();
    const body = lease(10_000_000, 650_000, { documentRawAssetId: doc.id });
    expect(await code(S.submitContract(db, otherBroker, inq, body))).toBe("NOT_FOUND");
    expect(await code(S.submitContract(db, interp, inq, body))).toBe("FORBIDDEN");
    expect(await code(S.submitContract(db, store, inq, body))).toBe("FORBIDDEN");
    expect(await code(S.getContractSubmission(db, otherBroker, inq))).toBe("NOT_FOUND");
    await S.submitContract(db, broker2, inq, body); // same office (staff broker) is allowed
    for (const a of [broker1, broker2, interp, store, otherBroker]) expect(await code(S.confirmContractSubmission(db, a, inq, {}))).toBe("FORBIDDEN");
    for (const a of [broker1, interp, store]) expect(await code(S.rejectContractSubmission(db, a, inq, { reason: "x" }))).toBe("FORBIDDEN");
    expect(await code(S.rejectContractSubmission(db, admin, inq, {}))).toMatch(/^ZodError/);
    expect(await code(S.rejectContractSubmission(db, admin, inq, { reason: "   " }))).toMatch(/^ZodError/);
    expect(await code(S.patchContractSubmission(db, otherBroker, inq, { note: "x" }))).toBe("NOT_FOUND");
    // listing of own office but inquiry assigned to another office → hidden
    const inq2 = await newInquiry("rbac2", { officeId: otherBroker.officeId });
    expect(await code(S.submitContract(db, broker1, inq2, body))).toBe("NOT_FOUND");
    // DB CHECK: REJECTED without reason impossible
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET status='REJECTED', reviewed_by='x', reviewed_at=now(), reject_reason='' WHERE inquiry_id='${inq}'`))).toMatch(/contract_submissions_values_chk/);
  });

  it("after confirm: broker edit blocked, ADMIN may only touch paymentCompletedAt (+reason); DB-level guard?", async () => {
    const inq = await newInquiry("lock");
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, lease(10_000_000, 650_000, { documentRawAssetId: doc.id }));
    await confirmLegacy(db, admin, inq); // payment-date payability is the legacy model
    expect(await code(S.patchContractSubmission(db, broker1, inq, { deposit: 1 }))).toBe("SUBMISSION_CONFIRMED");
    expect(await code(S.patchContractSubmission(db, admin, inq, { deposit: 1, reason: "x" } as never))).toMatch(/^ZodError/);
    expect(await code(S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: new Date(Date.now() - 1000).toISOString() }))).toMatch(/^ZodError/); // reason required
    expect(await code(S.rejectContractSubmission(db, admin, inq, { reason: "late" }))).toBe("SUBMISSION_NOT_PENDING");
    // document of a confirmed contract cannot be deleted
    expect(await code(raw.deleteRawAsset(broker1, doc.id, "ip"))).toBe("RAW_IN_USE");
    const paid = await S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: new Date(Date.now() - 1000).toISOString(), reason: "입금 확인" });
    expect(paid.payable).toBe(true);
    // no share paid out yet → ADMIN may clear the payment (reason required, audited) → payable false
    expect(await code(S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: null } as never))).toMatch(/^ZodError/);
    const cleared = await S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: null, reason: "오입력" });
    expect(cleared.payable).toBe(false);
    const paid2 = await S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: new Date(Date.now() - 500).toISOString(), reason: "재확인" });
    expect(paid2.payable).toBe(true);
    // once a share of this contract is in a payout (W4) → clearing / changing is locked
    await paidOutShare(paid2.contractId!, "lock");
    expect(await code(S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: null, reason: "오입력" }))).toBe("PAYOUT_LOCKED");
    expect(await code(S.patchContractSubmission(db, admin, inq, { paymentCompletedAt: new Date(Date.now() - 100).toISOString(), reason: "시각 정정" }))).toBe("PAYOUT_LOCKED");
    expect((await S.getContractSubmission(db, admin, inq)).submission?.payable).toBe(true);
    // DB triggers: CONFIRMED submission money/date/dealKind and the linked contract amounts are frozen
    for (const set of ["deposit = 1", "monthly_rent = 1", "sale_price = 1", "contract_date = '2026-01-01'", "lease_end = '2028-01-01'", "deal_kind = 'SALE'", "status = 'SUBMITTED'", "note = 'x'"])
      expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET ${set} WHERE inquiry_id = '${inq}'`))).toBe("IMMUTABLE_CONFIRMED");
    for (const set of ["deposit = 1", "monthly_rent = 1", "contract_amount = 1", "deal_kind = 'SALE'", "current_for_inquiry_id = NULL, superseded_at = now()"])
      expect(await code(db.$executeRawUnsafe(`UPDATE contracts SET ${set} WHERE current_for_inquiry_id = '${inq}'`))).toBe("IMMUTABLE_CONFIRMED");
    // allowed at DB level: payment time + reviewer metadata
    expect(await db.$executeRawUnsafe(`UPDATE contract_submissions SET payment_completed_at = now() - interval '1 minute', reviewed_at = now() WHERE inquiry_id = '${inq}'`)).toBe(1);
    // the override (with reason) is still the way to change a confirmed contract's split
    expect(await db.$executeRawUnsafe(`UPDATE contracts SET overridden_at = NULL WHERE current_for_inquiry_id = '${inq}'`)).toBe(1);
  });

  it("contract document: private storage key, not listed with listing originals, interpreter/store/other office blocked, download PII-logged", async () => {
    const doc = await contractDoc();
    const row = await db.rawAsset.findUniqueOrThrow({ where: { id: doc.id } });
    expect(row.storageKey.startsWith("private/contracts/")).toBe(true);
    expect((await raw.listRawAssets(broker1, "seed_r1")).items.some((i) => i.id === doc.id)).toBe(false);
    expect(await code(raw.authorizeRawDownload(interp, doc.id, "ip"))).toBe("FORBIDDEN");
    expect(await code(raw.authorizeRawDownload(store, doc.id, "ip"))).toBe("FORBIDDEN");
    expect(await code(raw.authorizeRawDownload(otherBroker, doc.id, "ip"))).not.toBeNull();
    expect(await code(raw.promoteRawAsset(admin, doc.id, { category: "living" }, "ip"))).toBe("NOT_PROMOTABLE");
    const before = await db.piiAccessLog.count({ where: { targetId: doc.id } });
    await raw.authorizeRawDownload(broker1, doc.id, "ip");
    await raw.authorizeRawDownload(admin, doc.id, "ip");
    expect(await db.piiAccessLog.count({ where: { targetId: doc.id, purpose: "contract_document_download" } })).toBe(before + 2);
    expect(await db.media.count({ where: { storageKey: row.storageKey } })).toBe(0);
  });

  it("SALE confirm with empty 매매 rules → SALE_RULES_MISSING warning (contract still created, snapshot has no SALE rows)", async () => {
    const inq = await newInquiry("sale");
    const doc = await contractDoc();
    await S.submitContract(db, broker1, inq, { dealKind: "SALE", contractDate: "2026-12-01", salePrice: 300_000_000, documentRawAssetId: doc.id, adFeeAmount: 1_000_000 });
    // legacy model only: ad-fee contracts do not use the 매매 split rules, so no SALE_RULES_MISSING (see realestate-ad-fee-db)
    const conf = await confirmLegacy(db, admin, inq);
    expect(conf.warnings).toContain("SALE_RULES_MISSING");
    const snap = (await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: inq } })).feeRuleSnapshot as unknown as Snap;
    expect(snap.splits.filter((x) => x.dealKind === "SALE")).toEqual([]);
  });

  it("no consult / guarantee amounts in settings, fee rule API output or schema", async () => {
    const keys = (await db.setting.findMany({ select: { key: true } })).map((k) => k.key);
    expect(keys.filter((k) => /incentive|consult|guarantee/i.test(k))).toEqual([]);
    expect(JSON.stringify(await FR.feeRulesOverview(db))).not.toMatch(/consult|guarantee|incentive/i);
    const cols = await db.$queryRawUnsafe<{ table_name: string; column_name: string }[]>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public' AND (column_name ILIKE '%consult_amount%' OR column_name ILIKE '%guarantee%' OR column_name ILIKE 'incentive%' OR table_name='incentives')`);
    expect(cols).toEqual([]);
    const enums = await db.$queryRawUnsafe<{ typname: string }[]>(`SELECT typname FROM pg_type WHERE typname IN ('IncentiveType','IncentiveStatus')`);
    expect(enums).toEqual([]);
  });
});
