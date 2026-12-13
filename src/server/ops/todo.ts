/**
 * 오늘 할 일 (ADMIN home panel + menu badges) — counts only, no customer data. Every number reuses the rule of the
 * screen it links to, so the badge and the screen agree:
 *  - approvals: the approval queue (content/service.ts approvalQueue): pending content of every type + pending listings
 *    + published/hidden listings whose imported data must be reviewed again.
 *  - inquiriesOverdue: first contact overdue (notify/service.ts overdueWhere, setting inquiry.reminder.minutes).
 *  - contractsToConfirm: broker contract submissions still SUBMITTED (operator confirm / reject).
 *  - adFeeUnpaid: confirmed live ad-fee contracts not fully paid (settlement/ad-fee.ts listAdFees awaiting + partial),
 *    remaining = ad fee + VAT − paid (serializeAdFeePayment).
 *  - travelCommission: final bookings whose commission is not fully paid (미납 + 일부 입금, travel/bookings.ts
 *    commissionFilters unpaid / overdue, same as the travel-bookings tabs); unpaidAmount = Σ (commission − paid so far).
 *  - payouts: PENDING payouts of real-estate closings (/admin/settlement); PENDING commerce payouts (seller statements and
 *    other payees) + CONFIRMED 상품 공급자 statements (/admin/commerce).
 *  - partnerChanges: PENDING 거래처 변경 요청 (partner-changes.ts; queue /admin/partner-changes).
 *  - flags.stats: the 통계 feature flag (the menu hides 통계 while it is off).
 */
import { moneyToApi } from "@/lib/money";
import { forbidden } from "../errors";
import { getDb, type Db } from "../db";
import { CONTENT_TYPES } from "@/lib/content-fields";
import { delegate } from "../content/repo";
import { isFeatureEnabled } from "../flags";
import { overdueWhere, reminderCutoff } from "../notify/service";
import type { Actor } from "../rbac/ownership";
import { adFeePaymentInclude, serializeAdFeePayment } from "../settlement/ad-fee";
import { commissionFilters } from "../travel/bookings";
import { kstYmd } from "../travel/policy";

export interface OpsTodo {
  approvals: number;
  inquiriesOverdue: number;
  /** minutes after which an unanswered inquiry counts as overdue */
  reminderMinutes: number;
  contractsToConfirm: number;
  adFeeUnpaid: { count: number; remaining: number };
  travelCommission: { unpaid: number; overdue: number; unpaidAmount: number };
  payouts: { estate: { count: number; amount: number }; commerce: { count: number; amount: number } };
  /** PENDING 거래처 변경 요청 (always set by opsTodo; optional for older callers / fixtures) */
  partnerChanges?: number;
  flags: { stats: boolean };
}

const ZERO = BigInt(0);

/** GET /api/admin/todo — ADMIN only. */
export async function opsTodo(actor: Actor, db: Db = getDb(), now = new Date()): Promise<OpsTodo> {
  if (actor.role !== "ADMIN") throw forbidden();
  const { minutes, cutoff } = await reminderCutoff(db, now);
  const travelTabs = commissionFilters(kstYmd(now));
  const [contentPending, listingPending, overdue, submitted, adFeeRows, travelUnpaid, travelOverdue, estatePay, commercePay, supplierSt, stats, partnerChanges] = await Promise.all([
    Promise.all(CONTENT_TYPES.map((t) => delegate(db, t).count({ where: { status: "pending" } }))),
    db.listing.count({ where: { OR: [{ status: "pending" }, { importReview: "REQUIRED", status: { in: ["approved", "hidden"] } }] } }),
    db.inquiry.count({ where: overdueWhere(cutoff) }),
    db.contractSubmission.count({ where: { status: "SUBMITTED" } }),
    // same set as the 광고료 screen's "입금 대기" + "일부 입금" tabs (confirmed, live ad-fee contract, not fully paid)
    db.contractSubmission.findMany({
      where: { status: "CONFIRMED", adFeeAmount: { not: null }, contract: { is: { currentForInquiryId: { not: null } } }, adFeePaidInFullOn: null },
      select: { status: true, adFeeAmount: true, adFeePaidAmount: true, adFeePaidInFullOn: true, contract: adFeePaymentInclude.contract },
    }),
    db.travelBooking.aggregate({ where: travelTabs.unpaid, _count: { _all: true }, _sum: { commissionDue: true, commissionPaidTotal: true } }),
    db.travelBooking.count({ where: travelTabs.overdue }),
    db.payout.aggregate({ where: { status: "PENDING", closingId: { not: null } }, _count: { _all: true }, _sum: { total: true } }),
    db.payout.aggregate({ where: { status: "PENDING", commerceClosingId: { not: null } }, _count: { _all: true }, _sum: { total: true } }),
    db.shopSupplierStatement.aggregate({ where: { status: "CONFIRMED" }, _count: { _all: true }, _sum: { payableAmount: true } }),
    isFeatureEnabled(db, "stats"),
    db.partnerChangeRequest.count({ where: { status: "PENDING" } }),
  ]);
  const unpaidAd = adFeeRows.map(serializeAdFeePayment).filter((p) => p !== null && p.remaining > 0);
  return {
    approvals: contentPending.reduce((a, n) => a + n, 0) + listingPending,
    inquiriesOverdue: overdue,
    reminderMinutes: minutes,
    contractsToConfirm: submitted,
    adFeeUnpaid: { count: unpaidAd.length, remaining: unpaidAd.reduce((a, p) => a + p!.remaining, 0) },
    travelCommission: { unpaid: travelUnpaid._count._all, overdue: travelOverdue, unpaidAmount: moneyToApi((travelUnpaid._sum.commissionDue ?? ZERO) - (travelUnpaid._sum.commissionPaidTotal ?? ZERO)) },
    payouts: {
      estate: { count: estatePay._count._all, amount: moneyToApi(estatePay._sum.total ?? ZERO) },
      commerce: {
        count: commercePay._count._all + supplierSt._count._all,
        amount: moneyToApi((commercePay._sum.total ?? ZERO) + (supplierSt._sum.payableAmount ?? ZERO)),
      },
    },
    partnerChanges,
    flags: { stats: stats },
  };
}
