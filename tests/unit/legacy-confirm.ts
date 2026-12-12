/**
 * Test helper: confirms a SUBMITTED contract the way it was done BEFORE the 광고료 model (owner decision 2026-12-12) —
 * no ad fee, brokerage fees split by the fee rule snapshot, payable after the 대금 집행 완료일. Production can no longer
 * create such contracts (confirm needs an ad fee), but the ones confirmed earlier stay and must keep working; the legacy
 * suites use this to build them. Mirrors confirmContractSubmission (no supersede, no audit / notifications).
 */
import type { Db } from "@/server/db";
import type { Actor } from "@/server/rbac/ownership";

export async function confirmLegacy(db: Db, actor: Actor, inquiryId: string) {
  const CS = await import("@/server/settlement/contract-settlement");
  const C = await import("@/server/settlement/contracts");
  const S = await import("@/server/contracts/submissions");
  const inq = await db.inquiry.findUniqueOrThrow({ where: { id: inquiryId } });
  const listing = await db.listing.findUniqueOrThrow({ where: { id: inq.targetId! } });
  const sub0 = await db.contractSubmission.findUniqueOrThrow({ where: { inquiryId } });
  if (sub0.status !== "SUBMITTED") throw new Error(`confirmLegacy: submission is ${sub0.status}`);
  const now = new Date();
  const out = await db.$transaction(async (tx) => {
    // a legacy submission has no ad fee
    const sub = await tx.contractSubmission.update({ where: { id: sub0.id }, data: { adFeeAmount: null } });
    const feeInputs = await CS.buildFeeInputs(
      tx,
      { dealKind: sub.dealKind, officetelQualified: sub.officetelQualified, agreedRateBp: CS.agreedRatesOf(sub.agreedRateBp), feeCollectedFrom: sub.feeCollectedFrom, brokerVatIncluded: sub.brokerVatIncluded },
      listing,
      now,
    );
    const r = await C.createContract(tx, { inquiryId, dealKind: sub.dealKind, contractAmount: sub.salePrice, deposit: sub.deposit, monthlyRent: sub.monthlyRent, annualRent: sub.annualRent, feeInputs, at: now }, actor);
    const warnings = [...r.warnings, ...(await CS.persistContractSettlement(tx, r.contract.id, actor)).warnings];
    await tx.contractSubmission.update({ where: { id: sub.id }, data: { status: "CONFIRMED", reviewedBy: actor.id, reviewedAt: now, rejectReason: null, contractId: r.contract.id } });
    await tx.inquiry.update({
      where: { id: inquiryId },
      data: { contractedAt: sub.contractDate, paidAt: sub.paymentCompletedAt, deposit: sub.deposit, monthlyRent: sub.monthlyRent, contractAmount: sub.salePrice, officeId: listing.officeId, status: "CONTRACTED" },
    });
    return { contractId: r.contract.id, warnings };
  });
  const c = await db.contract.findUniqueOrThrow({ where: { id: out.contractId }, include: { feeRuleVersion: { select: { version: true } } } });
  const sub = await db.contractSubmission.findUniqueOrThrow({ where: { inquiryId }, include: S.submissionInclude });
  return {
    submission: S.serializeSubmission(sub),
    contract: { id: c.id, feeRuleVersion: c.feeRuleVersion.version },
    settlement: await CS.contractSettlement(db, c.id, sub),
    warnings: out.warnings,
  };
}
