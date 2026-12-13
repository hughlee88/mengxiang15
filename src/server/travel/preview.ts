/**
 * 예약 확정 form: live preview of the platform commission before saving (POST /api/travel-bookings/preview).
 * Same rule and data as createBooking — the product's current fee split (freezeCommerceSnapshot: rates, VAT setting,
 * rounding) and computeBookingCommission — but nothing is written. AGENCY: own agency's travel inquiries only (404
 * otherwise). Only the lines the agency owes are returned (no payee accounts, no zero-amount rows).
 */
import { z } from "zod";
import { moneyFromApi, moneyToApi } from "@/lib/money";
import { ApiError, forbidden, notFound } from "../errors";
import type { Db, Prisma } from "../db";
import { can } from "../rbac/permissions";
import { inquiryScope, type Actor } from "../rbac/ownership";
import { freezeCommerceSnapshot } from "../commerce/orders";
import { AccountKind } from "../db/generated/enums";
import { bookingQty, computeBookingCommission } from "./policy";

const ZERO = BigInt(0);

export const previewSchema = z
  .object({
    inquiryId: z.string().min(1).max(40),
    people: z.number().int().min(1).max(500),
    amount: z.union([z.number(), z.string()]).transform((v, ctx) => {
      try {
        const b = moneyFromApi(v);
        if (b === null || b < ZERO) throw new Error("bad");
        return b;
      } catch {
        ctx.addIssue({ code: "custom", message: "금액은 0 이상의 원 단위 정수입니다." });
        return z.NEVER;
      }
    }),
  })
  .strict();

export async function previewBookingCommission(db: Db, actor: Actor, body: unknown, now = new Date()) {
  if (!can(actor.role, "travel_booking:record")) throw forbidden();
  const b = previewSchema.parse(body);
  const inq = await db.inquiry.findFirst({
    where: { AND: [{ id: b.inquiryId }, (actor.role === "ADMIN" ? {} : inquiryScope(actor)) as Prisma.InquiryWhereInput] },
    select: { kind: true, targetType: true, targetId: true, agencyId: true, storeId: true, interpreterId: true },
  });
  if (!inq) throw notFound("문의를 찾을 수 없습니다.");
  if (inq.kind !== "TOUR" || inq.targetType !== "travel_product" || !inq.targetId || !inq.agencyId)
    throw new ApiError(409, "NOT_AGENCY_TRAVEL_INQUIRY", "여행사가 직접 응대하는 여행 상품 문의에만 예약 실적을 입력합니다.");
  const product = await db.travelProduct.findUnique({ where: { id: inq.targetId }, select: { id: true, unit: true } });
  if (!product) throw new ApiError(404, "ITEM_NOT_FOUND", "여행 상품을 찾을 수 없습니다.");
  const { snap } = await freezeCommerceSnapshot(
    db, "TRAVEL_PRODUCT", product.id, { storeId: inq.storeId, interpreterId: inq.interpreterId, supplier: { accountKind: AccountKind.AGENCY, accountId: inq.agencyId } }, now,
  );
  // 예약 확정: the commission of a completed trip (the forfeit rule applies only after a cancellation / no-show)
  const c = computeBookingCommission(snap, "CONFIRMED", b.amount, bookingQty(product.unit, b.people), 0, inq.agencyId);
  const owed = c.lines.filter((l) => !l.agency && (l.amount > ZERO || l.vatAmount > ZERO));
  return {
    amount: moneyToApi(b.amount),
    lines: owed.map((l) => ({ partyName: l.partyName, mode: l.mode, valueBp: l.valueBp, amount: moneyToApi(l.amount), vatAmount: moneyToApi(l.vatAmount) })),
    commission: moneyToApi(owed.reduce((a, l) => a + l.amount, ZERO)),
    vat: moneyToApi(owed.reduce((a, l) => a + l.vatAmount, ZERO)),
    /** what the agency pays the platform (commission + VAT) */
    due: moneyToApi(c.due),
    agencyNet: moneyToApi(c.agencyNet),
  };
}
