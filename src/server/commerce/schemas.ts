import { z } from "zod";
import { moneyFromApi } from "@/lib/money";

const zId = z.string().trim().min(1).max(40);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const iso = z.iso.datetime({ offset: true });
/** integer won (number or digit string) → bigint */
const won = z.union([z.number(), z.string()]).transform((v, ctx) => {
  try {
    const b = moneyFromApi(v);
    if (b === null) throw new Error("empty");
    return b;
  } catch {
    ctx.addIssue({ code: "custom", message: "금액은 원 단위 정수입니다." });
    return z.NEVER;
  }
});
export const paymentMethod = z.enum(["CASH", "TRANSFER", "WECHAT", "ALIPAY", "OTHER"]);

export const orderCreateSchema = z
  .object({
    inquiryId: zId.optional(),
    /** required without inquiryId */
    kind: z.enum(["SHOP", "TRAVEL"]).optional(),
    /** shop item id / travel product id; default: the inquiry's target */
    itemId: zId.optional(),
    qty: z.number().int().min(1).max(1000).default(1),
    /** default: the product's current price; a different price needs priceNote */
    unitPrice: won.optional(),
    priceNote: z.string().trim().min(1).max(300).optional(),
    /** travel: service date (KST calendar date); default from the inquiry (details.date / checkIn) */
    serviceDate: ymd.optional(),
    /** direct orders only: customer account (CUSTOMER users.id) and attributed QR store */
    userId: zId.optional(),
    storeId: zId.optional(),
    memo: z.string().trim().max(1000).optional(),
  })
  .strict();

export const confirmPaymentSchema = z
  .object({ method: paymentMethod, amount: won, paidAt: iso, reference: z.string().trim().max(200).optional() })
  .strict();

export const fulfilSchema = z.object({ fulfilledAt: iso.optional() }).strict();

export const noShowSchema = z.object({ note: z.string().trim().max(500).optional() }).strict();

export const refundQuoteSchema = z.object({ requestedAt: iso.optional(), unopened: z.boolean().optional() }).strict();

export const cancelSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    requestedAt: iso.optional(),
    unopened: z.boolean().optional(),
    /** how / when the refund was paid back (required when the refund amount > 0) */
    refund: z.object({ method: paymentMethod, refundedAt: iso.optional(), reference: z.string().trim().max(200).optional() }).strict().optional(),
    /** ADMIN exception: refund this amount instead of the rule result (reason required) */
    override: z.object({ refundAmount: won, reason: z.string().trim().min(1).max(500) }).strict().optional(),
    /** shop: put the quantity back into stock (default: yes before receipt or for a same-day unopened return) */
    restock: z.boolean().optional(),
    /**
     * shop, after receipt: did the item come back to the platform? Drives the reversal of a 플랫폼 매입 상품's purchase
     * cost (supplier payable). Default: yes for a same-day unopened return or when the quantity is restocked.
     */
    itemReturned: z.boolean().optional(),
  })
  .strict();

export const orderListQuery = z
  .object({
    status: z.enum(["PENDING_PAYMENT", "PAID", "FULFILLED", "CLOSED", "CANCELLED", "REFUNDED", "PARTIALLY_REFUNDED"]).optional(),
    kind: z.enum(["SHOP", "TRAVEL"]).optional(),
    sellerType: z.enum(["PLATFORM", "SELLER", "AGENCY"]).optional(),
    sellerId: zId.optional(),
    storeId: zId.optional(),
    inquiryId: zId.optional(),
    q: z.string().trim().max(20).optional(),
    from: ymd.optional(),
    to: ymd.optional(),
    /** created (default) | paid */
    dateField: z.enum(["created", "paid"]).optional(),
  })
  .strict();

export const closeSchema = z.object({ month: z.string(), reopen: z.boolean().optional() }).strict();
export const monthQuery = z.object({ month: z.string() }).strict();
const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const summaryQuery = z.object({ groupBy: z.enum(["month", "supplier"]), from: ym, to: ym }).strict();
export const ownQuery = z.object({ from: ymd.optional(), to: ymd.optional() }).strict();

export const invoiceCreateSchema = z.object({ partnerId: zId, month: ym, amount: won, memo: z.string().trim().max(500).optional() }).strict();
export const invoicePaySchema = z.object({ paidAt: iso, method: paymentMethod, reference: z.string().trim().max(200).optional() }).strict();
export const invoiceVoidSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
export const invoiceListQuery = z.object({ month: ym.optional(), partnerId: zId.optional(), status: z.enum(["ISSUED", "PAID", "VOID"]).optional() }).strict();
