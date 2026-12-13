/**
 * 문의(의향서) — HANDOFF 2.4 / 2.6 / 3.3 / 4장 2번.
 *  - public submit (customers, members or not) with stay / people validation and QR store attribution
 *  - staff list / detail (ADMIN all; BROKER own office; INTERPRETER assigned only — everything else 404)
 *  - status changes, 상담 진행 toggle, 연락함 (first response), staff memo, interpreter assignment (ADMIN),
 *    attribution override (ADMIN, reason required, frozen after contract confirmation)
 * Personal data (wechatId, name, phone) is only in the detail view; every detail read is written to pii_access_logs.
 */
import { parseInquiryRef } from "@/lib/inquiry-ref";
import { z } from "zod";
import { SELL_REQUEST_CATEGORIES, SHOP_CATEGORY_KEYS, type ShopCategory } from "@/lib/content-fields";
import { PARTNERSHIP_LIMITS, PARTNERSHIP_MIN_CONTACTS, isContactEmail, isPartnerSector, partnershipContactCount } from "@/lib/partnership";
import { FIND_LIMITS, FIND_MIN_FILLED, FIND_PICKUP, FIND_REQUEST_CATEGORIES, findFilledCount, hasFindContact, isContactPhone, normalizeFindLink } from "@/lib/find-request";
import { fromDbLang, isApiLang, toDbLang, type ApiLang } from "@/lib/lang";
import { CONSENT_TEXT_IDS, consentTextId } from "@/lib/consent-texts";
import { logPiiAccess, writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Db, type Inquiry, type Tx } from "../db";
import { WECHAT_ID_RE } from "../auth/service";
import { can } from "../rbac/permissions";
import { inquiryScope, type Actor } from "../rbac/ownership";
import { getSetting } from "../settings";
import { parseListingNo } from "../listings/number";
import {
  notifyCommerceInquiryCreated, notifyFindRequestCreated, notifyPartnershipCreated, notifyInquiryAssigned, notifyInquiryCreated, notifyTourInquiryCreated,
  overdueWhere, reminderCutoff,
} from "../notify/service";
import { CONTENT_TARGET_TYPE, TARGET_CONTENT_TYPE, loadCommerceTarget, supplierUserIds, type CommerceTarget } from "./targets";
import { hashIp } from "../tracking/ip";
import { linkSellPhotos, sellPhotoLimits, sellPhotoViews } from "./sell-photos";
import { isVisitorId, storeCandidates, type StoreCandidate } from "../tracking/scan";
import {
  allowedTransitions, allowedTransitionsFor, brokerCloseBlocked, canRecordFirstContact, contactMaskedFor, maskPhone, checkPeople, checkStay, checkTransition, decideAttribution, maskWechat, stayDaysOf, INQUIRY_STATUSES,
  type InquiryStatusValue,
} from "./rules";

type DbLike = Db | Tx;

// ───────────────────────────── public: form config ─────────────────────────────

/** GET /api/public/inquiries/store-candidates — what the form needs before submit. */
export async function getStoreCandidates(who: { visitorId: string | null; userId: string | null }, db: Db = getDb(), lang: ApiLang = "zh-CN") {
  const candidates = await storeCandidates(db, who, lang);
  return {
    candidates,
    /** NONE: no store; AUTO: the single candidate is used; CHOICE: the customer must pick one (no default) */
    mode: candidates.length === 0 ? "NONE" : candidates.length === 1 ? "AUTO" : "CHOICE",
    consentVersion: await getSetting(db, "consent.currentVersion"),
    /** stay rule: stayDays >= listing.terms.minMonths × stayDaysPerMonth */
    stayDaysPerMonth: await getSetting(db, "inquiry.stay.daysPerMonth"),
    /** 我要卖 / 帮我找 photo limits (settings sellRequest.maxPhotos / sellRequest.photoMaxBytes) */
    sellPhotos: await sellPhotoLimits(db),
  };
}

// ───────────────────────────── public: submit ─────────────────────────────

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");

const shopCat = z.enum(SHOP_CATEGORY_KEYS as [ShopCategory, ...ShopCategory[]]);
const optText = (max: number) => z.string().trim().max(max).optional().nullable();

/**
 * 我要卖 (SELL_REQUEST) item description — demo openSell form. Photos are uploaded separately (sell-photos.ts → photoTokens).
 * cat: living only since 2026-12-09 (checked below with code CATEGORY_NOT_ALLOWED).
 */
const sellSchema = z
  .object({
    cat: shopCat,
    cond: z.enum(["NEW", "USED"]),
    title: z.string().trim().min(1).max(40),
    price: z.number().int().min(1).max(1_000_000_000),
    defect: z.string().trim().max(200).optional().nullable(),
    desc: z.string().trim().max(300).optional().nullable(),
  })
  .strict();

/**
 * 帮我找 / 구해 주세요 (FIND_REQUEST) — what the customer is looking for (src/lib/find-request.ts: ≥ FIND_MIN_FILLED
 * filled, photos count as one). Contact = the inquiry's wechatId / phone (at least one). Never PII in here.
 * cat: luxury | living | beauty (checked below with code CATEGORY_NOT_ALLOWED).
 */
const findSchema = z
  .object({
    cat: shopCat,
    brand: optText(FIND_LIMITS.brand),
    title: optText(FIND_LIMITS.title),
    qty: z.number().int().min(1).max(FIND_LIMITS.qtyMax).optional().nullable(),
    code: optText(FIND_LIMITS.code),
    maxPrice: z.number().int().min(1).max(FIND_LIMITS.priceMax).optional().nullable(),
    /** date (YYYY-MM-DD) or free text ("下周五之前") */
    neededBy: optText(FIND_LIMITS.neededBy),
    pickup: z.enum(FIND_PICKUP).optional().nullable(),
    /** reference link (normalized by normalizeFindLink → external-link.ts) */
    link: z.string().max(2000).optional().nullable(),
    notes: optText(FIND_LIMITS.notes),
  })
  .strict();

export const PUBLIC_INQUIRY_KINDS = ["RENT", "ESTATE", "ASK", "SHOP", "TOUR", "AD", "LAND_REPORT", "SELL_REQUEST", "FIND_REQUEST", "PARTNERSHIP"] as const;

/**
 * kinds only ADMIN users handle (2026-12-09): never assigned to an interpreter (assignment would show the customer's
 * data to them and notify them). Brokers never see them anyway (no office).
 */
export const ADMIN_ONLY_KINDS: readonly string[] = ["FIND_REQUEST", "PARTNERSHIP"];

/** kinds that may carry customer photos (the 我要卖 upload: sell-photos.ts) */
const PHOTO_KINDS: readonly string[] = ["SELL_REQUEST", "FIND_REQUEST", "PARTNERSHIP"];

export const submitSchema = z
  .object({
    kind: z.enum(PUBLIC_INQUIRY_KINDS),
    /** RENT / ESTATE / LAND_REPORT */
    listingId: z.string().min(1).max(40).optional().nullable(),
    /** SHOP → shop item id; TOUR → travel product id; AD → partner id */
    targetId: z.string().min(1).max(40).optional().nullable(),
    /** TOUR: travel date (YYYY-MM-DD, today or later) */
    date: ymd.optional().nullable(),
    /** SELL_REQUEST */
    sell: sellSchema.optional().nullable(),
    /** FIND_REQUEST */
    find: findSchema.optional().nullable(),
    /** PARTNERSHIP: 부문 (src/lib/partnership.ts PARTNER_SECTORS); name = 업체명 또는 이름, message = 문의사항 */
    partnership: z.object({ sector: z.string().max(40).optional().nullable() }).strict().optional().nullable(),
    /** PARTNERSHIP only: e-mail contact */
    email: z.string().trim().max(PARTNERSHIP_LIMITS.email).optional().nullable(),
    /** SELL_REQUEST / FIND_REQUEST: tokens from POST /api/public/inquiries/sell-photos (≤ setting sellRequest.maxPhotos, same visitor cookie) */
    photoTokens: z.array(z.string().max(100)).max(10).optional().nullable(),
    /** required, except FIND_REQUEST: WeChat ID or phone (at least one) */
    wechatId: z.string().trim().max(60).optional().nullable(),
    name: z.string().trim().max(PARTNERSHIP_LIMITS.name).optional().nullable(),
    phone: z.string().trim().max(30).regex(/^[0-9+\-\s()]*$/).optional().nullable(),
    moveIn: ymd.optional().nullable(),
    stayDays: z.number().int().min(1).max(3650).optional().nullable(),
    stayMonths: z.number().int().min(1).max(120).optional().nullable(),
    people: z.number().int().min(1).max(50).optional().nullable(),
    message: z.string().trim().max(PARTNERSHIP_LIMITS.message).optional().nullable(),
    lang: z.string().max(10).optional().nullable(),
    /** 개인정보 수집·이용 동의 (required) */
    consent: z.literal(true),
    /** version shown on the form (GET store-candidates → consentVersion); a stale form gets 409 CONSENT_VERSION_CHANGED */
    consentVersion: z.string().max(40).optional().nullable(),
    /**
     * per-kind consent text the form showed (src/lib/consent-texts.ts). The server derives the applicable text itself and
     * records it; a form that showed a different text (stale page, e.g. the product's agency changed) gets 409 CONSENT_TEXT_CHANGED.
     */
    consentText: z.enum(CONSENT_TEXT_IDS).optional().nullable(),
    /** required when the visitor scanned ≥ 2 stores; must be one of the candidates */
    chosenStoreId: z.string().max(40).optional().nullable(),
  })
  .strict();

const unprocessable = (code: string, message: string, details?: unknown) => new ApiError(422, code, message, details);

/** today in Asia/Seoul as YYYY-MM-DD */
export function todayKst(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

const addDays = (ymdStr: string, days: number) => new Date(Date.parse(ymdStr + "T00:00:00Z") + days * 86_400_000);

/** idempotency window for double taps (same visitor/user, same target, same WeChat ID) */
const DUPLICATE_WINDOW_MS = 2 * 60_000;
/** move-in date may be at most this far in the future (sanity bound, not a business rule) */
const MOVE_IN_MAX_DAYS_AHEAD = 2 * 366;

export interface SubmitCtx {
  visitorId: string | null;
  /** logged-in CUSTOMER id (staff sessions are not linked) */
  userId: string | null;
  ip: string | null;
  now?: Date;
}

export async function submitInquiry(body: unknown, ctx: SubmitCtx, db: Db = getDb()) {
  const b = submitSchema.parse(body);
  const now = ctx.now ?? new Date();
  const wechatId = b.wechatId?.trim() ?? "";
  if (b.kind === "FIND_REQUEST") {
    // 帮我找: WeChat ID or phone — at least one (an empty wechatId is stored as "")
    if (!hasFindContact(wechatId, b.phone)) throw new ApiError(400, "CONTACT_REQUIRED", "위챗 ID 또는 전화번호 중 하나는 입력해야 합니다.");
    if (b.phone?.trim() && !isContactPhone(b.phone)) throw new ApiError(400, "PHONE_FORMAT", "전화번호 형식이 올바르지 않습니다.");
  } else if (b.kind === "PARTNERSHIP") {
    // 제휴 문의: two of phone / WeChat ID / e-mail
    const email = b.email?.trim() ?? "";
    if (partnershipContactCount({ phone: b.phone, wechatId, email }) < PARTNERSHIP_MIN_CONTACTS)
      throw new ApiError(400, "CONTACTS_TOO_FEW", `전화번호·위챗 ID·이메일 중 ${PARTNERSHIP_MIN_CONTACTS}가지 이상 입력해야 합니다.`, { min: PARTNERSHIP_MIN_CONTACTS });
    if (email && !isContactEmail(email)) throw new ApiError(400, "EMAIL_FORMAT", "이메일 형식이 올바르지 않습니다.");
    if (b.phone?.trim() && !isContactPhone(b.phone)) throw new ApiError(400, "PHONE_FORMAT", "전화번호 형식이 올바르지 않습니다.");
  } else if (!wechatId) throw new ApiError(400, "WECHAT_REQUIRED", "위챗 ID를 입력하세요.");
  if (b.kind !== "PARTNERSHIP" && b.email) throw new ApiError(400, "EMAIL_NOT_ALLOWED", "이 문의에는 이메일을 받지 않습니다.");
  if (b.kind !== "PARTNERSHIP" && b.name && b.name.trim().length > 40) throw new ApiError(400, "VALIDATION", "이름은 40자 이하로 입력하세요.");
  if (b.kind !== "PARTNERSHIP" && b.message && b.message.trim().length > 1000) throw new ApiError(400, "VALIDATION", "문의 내용은 1000자 이하로 입력하세요.");
  if (wechatId && !WECHAT_ID_RE.test(wechatId)) throw new ApiError(400, "WECHAT_ID_FORMAT", "위챗 ID 형식이 올바르지 않습니다.");
  if (b.stayDays != null && b.stayMonths != null) throw new ApiError(400, "STAY_AMBIGUOUS", "체류 기간은 일수 또는 개월 중 하나만 보냅니다.");

  const currentConsent = await getSetting(db, "consent.currentVersion", now);
  if (b.consentVersion && b.consentVersion !== currentConsent)
    throw new ApiError(409, "CONSENT_VERSION_CHANGED", "개인정보 동의 문구가 바뀌었습니다. 다시 확인해 주세요.", { consentVersion: currentConsent });

  // ── target (listing for RENT / ESTATE / LAND_REPORT; content for SHOP / TOUR / AD; none for ASK / SELL_REQUEST / FIND_REQUEST)
  let listing: { id: string; listingNo: string; officeId: string; minMonths: number | null; maxPeople: number | null; extraOk: boolean | null } | null = null;
  let content: CommerceTarget | null = null;
  const listingKind = b.kind === "RENT" || b.kind === "ESTATE" || b.kind === "LAND_REPORT";
  if (listingKind) {
    if (!b.listingId) throw new ApiError(400, "LISTING_REQUIRED", "매물을 지정해야 합니다.");
    const l = await db.listing.findUnique({
      where: { id: b.listingId },
      select: { id: true, listingNo: true, officeId: true, sec: true, ptype: true, status: true, minMonths: true, maxPeople: true, extraOk: true, office: { select: { active: true } } },
    });
    const sec = b.kind === "RENT" ? "rent" : "estate";
    // 거래 중단: a deactivated office's listings are not public (src/server/partner-status.ts)
    if (!l || l.status !== "approved" || l.sec !== sec || !l.office.active) throw new ApiError(404, "LISTING_NOT_FOUND", "공개 중인 매물이 아닙니다.");
    // HANDOFF 3.4: the paid 개발가능성 법규 검토서·투자가치 의견서 request exists for land only
    if (b.kind === "LAND_REPORT" && l.ptype !== "land") throw new ApiError(400, "LAND_ONLY", "토지 매물에만 보고서를 요청할 수 있습니다.");
    listing = l;
  } else if (b.listingId) throw new ApiError(400, "LISTING_NOT_ALLOWED", "이 문의에는 매물을 지정하지 않습니다.");
  if (b.kind === "SHOP" || b.kind === "TOUR" || b.kind === "AD") {
    if (!b.targetId) throw new ApiError(400, "TARGET_REQUIRED", "상품을 지정해야 합니다.");
    content = await loadCommerceTarget(db, b.kind, b.targetId);
    if (!content) throw new ApiError(404, "TARGET_NOT_FOUND", "공개 중인 상품이 아닙니다.");
    if (content.soldOut) throw new ApiError(409, "SOLD_OUT", "품절된 상품입니다.");
  } else if (b.targetId) throw new ApiError(400, "TARGET_NOT_ALLOWED", "이 문의에는 상품을 지정하지 않습니다.");
  if (b.kind !== "SELL_REQUEST" && b.sell) throw new ApiError(400, "SELL_NOT_ALLOWED", "판매 요청에만 상품 정보를 보냅니다.");
  if (b.kind !== "FIND_REQUEST" && b.find) throw new ApiError(400, "FIND_NOT_ALLOWED", "구해 주세요 요청에만 찾는 상품 정보를 보냅니다.");
  const photoTokens = b.photoTokens ?? [];
  if (b.kind !== "PARTNERSHIP" && b.partnership) throw new ApiError(400, "PARTNERSHIP_NOT_ALLOWED", "제휴 문의에만 부문을 보냅니다.");
  if (!PHOTO_KINDS.includes(b.kind) && photoTokens.length) throw new ApiError(400, "PHOTOS_NOT_ALLOWED", "판매·구해 주세요·제휴 문의에만 사진을 보냅니다.");
  const maxPhotos = photoTokens.length ? await getSetting(db, "sellRequest.maxPhotos", now) : 0;
  if (photoTokens.length > maxPhotos) throw new ApiError(400, "TOO_MANY_PHOTOS", `사진은 최대 ${maxPhotos}장까지 보낼 수 있습니다.`, { maxPhotos });
  if (b.kind !== "TOUR" && b.date) throw new ApiError(400, "DATE_NOT_ALLOWED", "여행 상품 문의에만 날짜를 보냅니다.");
  if ((b.kind === "ASK" || b.kind === "PARTNERSHIP") && !b.message?.trim()) throw new ApiError(400, "MESSAGE_REQUIRED", "문의 내용을 입력하세요.");
  let details: Record<string, string | number | null> | null = null;
  if (b.kind === "SELL_REQUEST") {
    if (!b.sell) throw new ApiError(400, "SELL_REQUIRED", "판매할 상품 정보를 입력하세요.");
    // 2026-12-09: 내 물건 팔기 is offered in 생활용품 only
    if (!(SELL_REQUEST_CATEGORIES as readonly string[]).includes(b.sell.cat))
      throw new ApiError(400, "CATEGORY_NOT_ALLOWED", "판매 요청은 생활용품만 받습니다.", { allowed: SELL_REQUEST_CATEGORIES });
    // demo openSell: 二手商品请填写瑕疵说明（没有瑕疵请写"无"）
    if (b.sell.cond === "USED" && !b.sell.defect?.trim()) throw new ApiError(400, "DEFECT_REQUIRED", "중고 상품은 하자 설명을 입력해야 합니다.");
    details = { cat: b.sell.cat, cond: b.sell.cond, title: b.sell.title, price: b.sell.price, defect: b.sell.defect?.trim() || null, desc: b.sell.desc?.trim() || null };
  }
  if (b.kind === "PARTNERSHIP") {
    const sector = b.partnership?.sector ?? null;
    if (!isPartnerSector(sector)) throw new ApiError(400, "SECTOR_REQUIRED", "제휴 부문을 선택하세요.");
    details = { sector };
  }
  if (b.kind === "FIND_REQUEST") {
    const f = b.find;
    if (!f) throw new ApiError(400, "FIND_REQUIRED", "찾는 상품 정보를 입력하세요.");
    if (!(FIND_REQUEST_CATEGORIES as readonly string[]).includes(f.cat))
      throw new ApiError(400, "CATEGORY_NOT_ALLOWED", "구해 주세요 요청은 명품·생활용품·화장품·건강보조식품만 받습니다.", { allowed: FIND_REQUEST_CATEGORIES });
    const link = normalizeFindLink(f.link);
    if (!link.ok) throw new ApiError(400, "FIND_LINK_INVALID", "상품 링크는 http:// 또는 https:// 로 시작하는 웹 주소만 입력할 수 있습니다.");
    const filled = findFilledCount({ ...f, link: link.value }, photoTokens.length);
    if (filled < FIND_MIN_FILLED)
      throw new ApiError(400, "FIND_TOO_FEW", `찾는 상품 정보를 ${FIND_MIN_FILLED}개 이상 입력하세요.`, { min: FIND_MIN_FILLED, filled });
    const t = (v: string | null | undefined) => v?.trim() || null;
    details = {
      cat: f.cat, brand: t(f.brand), title: t(f.title), qty: f.qty ?? null, code: t(f.code), maxPrice: f.maxPrice ?? null,
      neededBy: t(f.neededBy), pickup: f.pickup ?? null, link: link.value, notes: t(f.notes),
    };
  }
  if (b.kind === "TOUR") {
    if (!b.date) throw new ApiError(400, "DATE_REQUIRED", "여행 날짜를 입력하세요.");
    if (b.people == null) throw new ApiError(400, "PEOPLE_REQUIRED", "인원을 입력하세요.");
    const t = todayKst(now);
    if (Number.isNaN(Date.parse(b.date + "T00:00:00Z")) || b.date < t || addDays(t, MOVE_IN_MAX_DAYS_AHEAD).toISOString().slice(0, 10) < b.date)
      throw unprocessable("DATE_INVALID", "여행 날짜가 올바르지 않습니다.", { today: t });
    if (content?.capacity != null && b.people > content.capacity)
      throw unprocessable("PEOPLE_OVER_CAPACITY", "이 상품의 최대 인원을 넘었습니다.", { capacity: content.capacity, people: b.people });
    if (content?.minPeople != null && b.people < content.minPeople)
      throw unprocessable("PEOPLE_UNDER_MIN", "이 상품의 최소 인원보다 적습니다.", { minPeople: content.minPeople, people: b.people });
    details = { date: b.date };
  }
  if (b.kind !== "RENT" && b.kind !== "ESTATE" && (b.moveIn || b.stayDays != null || b.stayMonths != null))
    throw new ApiError(400, "STAY_NOT_ALLOWED", "이 문의에는 입주일·체류 기간을 보내지 않습니다.");

  // ── rental conditions (HANDOFF 3.3)
  if (b.kind === "RENT") {
    if (!b.moveIn) throw new ApiError(400, "MOVE_IN_REQUIRED", "입주 희망일을 입력하세요.");
    if (b.stayDays == null && b.stayMonths == null) throw new ApiError(400, "STAY_REQUIRED", "체류 기간을 입력하세요.");
    if (b.people == null) throw new ApiError(400, "PEOPLE_REQUIRED", "인원을 입력하세요.");
  }
  if (b.moveIn) {
    const t = todayKst(now);
    if (Number.isNaN(Date.parse(b.moveIn + "T00:00:00Z")) || b.moveIn < t || addDays(t, MOVE_IN_MAX_DAYS_AHEAD).toISOString().slice(0, 10) < b.moveIn)
      throw unprocessable("MOVE_IN_INVALID", "입주 희망일이 올바르지 않습니다.", { today: t });
  }
  const daysPerMonth = await getSetting(db, "inquiry.stay.daysPerMonth", now);
  const stayDays = stayDaysOf(b, daysPerMonth);
  let overPeople = false;
  if (listing && b.kind === "RENT") {
    const st = checkStay(stayDays, listing.minMonths, daysPerMonth);
    if (!st.ok) throw unprocessable(st.code, "체류 기간이 임대인의 최소 기간보다 짧습니다.", { minMonths: st.minMonths, minDays: st.minDays, stayDays });
  }
  if (listing) {
    const pp = checkPeople(b.people, listing.maxPeople, listing.extraOk);
    if (!pp.ok) throw unprocessable(pp.code, "이 매물은 권장 인원을 넘는 입주를 허용하지 않습니다.", { maxPeople: pp.maxPeople, people: b.people });
    overPeople = pp.overPeople;
  }

  // ── QR store attribution
  const visitorId = isVisitorId(ctx.visitorId) ? ctx.visitorId : null;
  const candidates = await storeCandidates(db, { visitorId, userId: ctx.userId }, isApiLang(b.lang) ? b.lang : "zh-CN");
  const decision = decideAttribution(candidates.map((c) => c.id), b.chosenStoreId);
  if (!decision.ok) {
    // same candidate shape as GET /api/public/inquiries/store-candidates
    throw unprocessable(decision.code, decision.code === "STORE_CHOICE_REQUIRED" ? "어느 매장을 통해 오셨는지 선택해 주세요." : "선택한 매장이 후보에 없습니다.", { candidates });
  }

  // ── double-tap idempotency
  const dupe = await db.inquiry.findFirst({
    where: {
      kind: b.kind, targetId: listing?.id ?? content?.id ?? null, wechatId, createdAt: { gte: new Date(now.getTime() - DUPLICATE_WINDOW_MS) },
      OR: [...(visitorId ? [{ visitorId }] : []), ...(ctx.userId ? [{ userId: ctx.userId }] : []), ...(!visitorId && !ctx.userId ? [{ ipHash: hashIp(ctx.ip) ?? "__none__" }] : [])],
    },
    orderBy: { createdAt: "desc" },
  });
  if (dupe) return { duplicate: true, inquiry: publicInquiryView(dupe, listing?.listingNo ?? null) };
  const targetType = listing ? "listing" : content ? CONTENT_TARGET_TYPE[content.type] : null;

  // 2026-12-09: a travel product of a registered agency → the agency handles the inquiry (contact data shared, consent text says so)
  const agency = b.kind === "TOUR" && content?.agencyId ? await db.agency.findFirst({ where: { id: content.agencyId, active: true }, select: { id: true, name: true } }) : null;

  // which consent text applies to this inquiry (recorded with the version — the customer agreed to exactly this text)
  const consentText = consentTextId(b.kind, { agency: !!agency });
  if (b.consentText && b.consentText !== consentText)
    throw new ApiError(409, "CONSENT_TEXT_CHANGED", "동의 문구가 이 문의에 맞지 않습니다. 페이지를 새로고침한 뒤 다시 확인해 주세요.", { consentText });

  const lang = isApiLang(b.lang) ? toDbLang(b.lang) : "zh_CN";
  const created = await db.$transaction(async (tx) => {
    const inq = await tx.inquiry.create({
      data: {
        kind: b.kind, targetType, targetId: listing?.id ?? content?.id ?? null, visitorId, userId: ctx.userId,
        wechatId, name: b.name?.trim() ?? "", phone: b.phone?.trim() || null, email: b.email?.trim() || null,
        checkIn: b.moveIn ? new Date(b.moveIn + "T00:00:00Z") : b.date ? new Date(b.date + "T00:00:00Z") : null,
        details: details ?? undefined,
        checkOut: b.moveIn && stayDays ? addDays(b.moveIn, stayDays) : null,
        stayDays, stayMonths: b.stayMonths ?? null, people: b.people ?? null, overPeople,
        note: b.message?.trim() ?? "", lang, status: "NEW", officeId: listing?.officeId ?? null, agencyId: agency?.id ?? null,
        storeId: decision.storeId, attributionMethod: decision.method, candidateStoreIds: candidates.map((c) => c.id),
        consentAt: now, consentVersion: currentConsent, consentText, ipHash: hashIp(ctx.ip), createdAt: now,
      },
    });
    await tx.inquiryStatusHistory.create({ data: { inquiryId: inq.id, from: null, to: "NEW", changedBy: null, note: "고객 제출", at: now } });
    if (photoTokens.length) await linkSellPhotos(tx, photoTokens, { visitorId, inquiryId: inq.id, maxPhotos, now });
    await tx.inquiryAttributionChange.create({
      data: { inquiryId: inq.id, fromStoreId: null, toStoreId: decision.storeId, method: decision.method, changedBy: null, reason: `제출 시 귀속 (후보 ${candidates.length}곳)`, at: now },
    });
    if (b.kind === "PARTNERSHIP")
      // ADMIN users only
      await notifyPartnershipCreated(tx, { id: inq.id, createdAt: inq.createdAt, sector: String(details?.sector ?? ""), hasPhone: !!inq.phone, hasWechat: !!wechatId, hasEmail: !!inq.email, photos: photoTokens.length }, now);
    else if (b.kind === "FIND_REQUEST")
      // ADMIN users only (never brokers / interpreters / suppliers)
      await notifyFindRequestCreated(tx, { id: inq.id, createdAt: inq.createdAt }, now);
    else if (agency && content)
      // agency's accounts (link: the inquiry itself — they contact the customer) + ADMIN users (oversight)
      await notifyTourInquiryCreated(tx, { id: inq.id, createdAt: inq.createdAt, title: content.titleKo, agencyId: agency.id, agencyName: agency.name, date: b.date ?? null, people: b.people ?? null }, now);
    else if (content) await notifyCommerceInquiryCreated(tx, { id: inq.id, kind: inq.kind, createdAt: inq.createdAt, title: content.titleKo, supplierUserIds: await supplierUserIds(tx, content), targetId: content.id }, now);
    else await notifyInquiryCreated(tx, { id: inq.id, kind: inq.kind, createdAt: inq.createdAt, listingNo: listing?.listingNo ?? null, officeId: inq.officeId, interpreterId: null }, now);
    return inq;
  });
  return { duplicate: false, inquiry: publicInquiryView(created, listing?.listingNo ?? null) };
}

/** what the customer gets back (no staff fields) */
export function publicInquiryView(i: Inquiry, listingNo: string | null) {
  return {
    id: i.id,
    kind: i.kind,
    status: i.status,
    listingId: i.targetType === "listing" ? i.targetId : null,
    listingNo,
    /** SHOP / TOUR / AD: {type: "shop_item"|"travel_product"|"partner", id} */
    target: i.targetType && i.targetType !== "listing" ? { type: i.targetType, id: i.targetId } : null,
    overPeople: i.overPeople,
    attribution: { method: i.attributionMethod, storeId: i.storeId },
    createdAt: i.createdAt.toISOString(),
  };
}

// ───────────────────────────── staff: views ─────────────────────────────

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const iso = (d: Date | null) => d?.toISOString() ?? null;

type Related = {
  listings: Map<string, { id: string; listingNo: string; sec: string; title: string; officeId: string; status: string }>;
  offices: Map<string, { id: string; name: string }>;
  stores: Map<string, { id: string; code: string; name: string; status: string }>;
  users: Map<string, { id: string; name: string | null }>;
  submissions: Map<string, { id: string; status: string; payable: boolean; updatedAt: Date }>;
  /** "<targetType>:<id>" → Korean title of the shop item / travel product / partner */
  contentTitles: Map<string, string>;
  /** 여행 예약 실적 per inquiry id */
  bookings: Map<string, { id: string; bookingNo: string; status: string; commissionPaid: boolean; commissionPartlyPaid: boolean }>;
  agencies: Map<string, { id: string; name: string }>;
};

async function loadRelated(db: DbLike, rows: Inquiry[], extraStoreIds: string[] = [], extraUserIds: string[] = []): Promise<Related> {
  const listingIds = [...new Set(rows.filter((r) => r.targetType === "listing" && r.targetId).map((r) => r.targetId!))];
  const officeIds = [...new Set(rows.map((r) => r.officeId).filter((x): x is string => !!x))];
  const storeIds = [...new Set([...rows.map((r) => r.storeId).filter((x): x is string => !!x), ...extraStoreIds])];
  const userIds = [...new Set([...rows.map((r) => r.interpreterId).filter((x): x is string => !!x), ...extraUserIds])];
  const contentRefs = rows.filter((r) => r.targetType && r.targetId && TARGET_CONTENT_TYPE[r.targetType]).map((r) => ({ ownerType: TARGET_CONTENT_TYPE[r.targetType!]!, ownerId: r.targetId! }));
  const contentRows = contentRefs.length ? await db.contentI18n.findMany({ where: { lang: "ko", OR: contentRefs }, select: { ownerType: true, ownerId: true, title: true } }) : [];
  const agencyIds = [...new Set(rows.map((r) => r.agencyId).filter((x): x is string => !!x))];
  const tourIds = rows.filter((r) => r.agencyId).map((r) => r.id);
  const [listings, offices, stores, users, subs, bookings, agencies] = await Promise.all([
    listingIds.length ? db.listing.findMany({ where: { id: { in: listingIds } }, select: { id: true, listingNo: true, sec: true, officeId: true, status: true, i18n: { where: { lang: "ko" }, select: { title: true } } } }) : [],
    officeIds.length ? db.brokerOffice.findMany({ where: { id: { in: officeIds } }, select: { id: true, name: true } }) : [],
    storeIds.length ? db.store.findMany({ where: { id: { in: storeIds } }, select: { id: true, code: true, name: true, status: true } }) : [],
    userIds.length ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
    rows.length ? db.contractSubmission.findMany({ where: { inquiryId: { in: rows.map((r) => r.id) } }, select: { id: true, inquiryId: true, status: true, paymentCompletedAt: true, updatedAt: true } }) : [],
    tourIds.length ? db.travelBooking.findMany({ where: { inquiryId: { in: tourIds } }, select: { id: true, inquiryId: true, bookingNo: true, status: true, commissionPaidTotal: true, commissionPaidInFullOn: true } }) : [],
    agencyIds.length ? db.agency.findMany({ where: { id: { in: agencyIds } }, select: { id: true, name: true } }) : [],
  ]);
  return {
    listings: new Map(listings.map((l) => [l.id, { id: l.id, listingNo: l.listingNo, sec: l.sec, title: l.i18n[0]?.title ?? "", officeId: l.officeId, status: l.status }])),
    offices: new Map(offices.map((o) => [o.id, o])),
    stores: new Map(stores.map((s) => [s.id, s])),
    users: new Map(users.map((u) => [u.id, u])),
    submissions: new Map(subs.map((s) => [s.inquiryId, { id: s.id, status: s.status, payable: s.status === "CONFIRMED" && s.paymentCompletedAt !== null, updatedAt: s.updatedAt }])),
    contentTitles: new Map(contentRows.map((c) => [`${CONTENT_TARGET_TYPE[c.ownerType as keyof typeof CONTENT_TARGET_TYPE]}:${c.ownerId}`, c.title])),
    bookings: new Map(bookings.map((b) => [b.inquiryId, { id: b.id, bookingNo: b.bookingNo, status: b.status, commissionPaid: b.commissionPaidInFullOn !== null, commissionPartlyPaid: b.commissionPaidInFullOn === null && b.commissionPaidTotal > BigInt(0) }])),
    agencies: new Map(agencies.map((a) => [a.id, a])),
  };
}

/** 결과 미입력: agency travel inquiry, no booking, not closed, and the later of (KST) creation date / travel date + N days < today */
export function resultMissingOf(i: Pick<Inquiry, "kind" | "agencyId" | "status" | "createdAt" | "checkIn">, hasBooking: boolean, days: number, today: string): boolean {
  if (i.kind !== "TOUR" || !i.agencyId || hasBooking || i.status === "CLOSED") return false;
  const created = todayKst(i.createdAt);
  const travel = i.checkIn ? i.checkIn.toISOString().slice(0, 10) : created;
  const later = travel > created ? travel : created;
  return new Date(Date.parse(later + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10) < today;
}

function resultMissingWhere(days: number, today: string): Prisma.InquiryWhereInput {
  const limit = new Date(Date.parse(today + "T00:00:00Z") - days * 86_400_000); // later date must be < limit
  const limitYmd = limit.toISOString().slice(0, 10);
  return {
    kind: "TOUR", agencyId: { not: null }, status: { in: ["NEW", "CONTACTED", "CONTRACTED"] }, travelBooking: { is: null },
    createdAt: { lt: new Date(limitYmd + "T00:00:00+09:00") },
    OR: [{ checkIn: null }, { checkIn: { lt: limit } }],
  };
}

function itemView(actor: Actor, i: Inquiry, rel: Related, cutoff: Date, missing: { days: number; today: string }) {
  const isAdmin = actor.role === "ADMIN";
  const l = i.targetType === "listing" && i.targetId ? rel.listings.get(i.targetId) : undefined;
  const store = i.storeId ? rel.stores.get(i.storeId) : undefined;
  const interp = i.interpreterId ? rel.users.get(i.interpreterId) : undefined;
  const sub = rel.submissions.get(i.id);
  return {
    id: i.id,
    kind: i.kind,
    status: i.status,
    /** status: listing status (staff only) — "approved" public, "contracted" 계약 완료(비공개) */
    listing: l ? { id: l.id, listingNo: l.listingNo, sec: l.sec, title: l.title, status: l.status } : null,
    /** SHOP / TOUR / AD target: {type: shop_item | travel_product | partner, id, title (Korean)} */
    target: i.targetType && i.targetType !== "listing" && i.targetId ? { type: i.targetType, id: i.targetId, title: rel.contentTitles.get(`${i.targetType}:${i.targetId}`) ?? "" } : null,
    office: i.officeId ? { id: i.officeId, name: rel.offices.get(i.officeId)?.name ?? "" } : null,
    /** 귀속 매장 — ADMIN only (null for BROKER / INTERPRETER) */
    store: isAdmin && store ? { id: store.id, code: store.code, name: store.name, status: store.status } : null,
    attributionMethod: isAdmin ? i.attributionMethod : null,
    interpreter: i.interpreterId ? { id: i.interpreterId, name: interp?.name ?? "" } : null,
    /** "" when the customer left only a phone number (FIND_REQUEST) */
    wechatIdMasked: i.wechatId ? maskWechat(i.wechatId) : "",
    /** a phone number was given (the number itself is only in the detail view) */
    hasPhone: !!i.phone,
    lang: fromDbLang(i.lang),
    moveIn: day(i.checkIn),
    moveOut: day(i.checkOut),
    stayDays: i.stayDays,
    stayMonths: i.stayMonths,
    people: i.people,
    overPeople: i.overPeople,
    createdAt: i.createdAt.toISOString(),
    firstResponseAt: iso(i.firstResponseAt),
    consultedAt: iso(i.consultedAt),
    contractedAt: day(i.contractedAt),
    paidAt: iso(i.paidAt),
    closedAt: iso(i.closedAt),
    reminderSentAt: iso(i.reminderSentAt),
    /** no first response yet and older than inquiry.reminder.minutes → highlight */
    overdue: i.status === "NEW" && i.firstResponseAt === null && i.createdAt <= cutoff,
    /** contract submission summary (UI: link to /admin/inquiries/:id/contract) */
    contractSubmission: sub ? { id: sub.id, status: sub.status, payable: sub.payable, updatedAt: sub.updatedAt.toISOString() } : null,
    allowedTransitions: allowedTransitionsFor(actor.role, i.status as InquiryStatusValue, sub?.status),
    /** this account may record the first contact ("연락함") — platform side / agency, never BROKER (2026-12-10) */
    canMarkContacted: canRecordFirstContact(actor.role),
    /** TOUR routed to a travel agency (2026-12-09): the agency handles contact, money and the booking record */
    agency: i.agencyId ? { id: i.agencyId, name: rel.agencies.get(i.agencyId)?.name ?? "" } : null,
    /** 여행 예약 실적 summary (UI: link to /admin/travel-bookings/:id) */
    booking: rel.bookings.get(i.id) ?? null,
    /** 결과 미입력 (setting travel.resultMissingDays) */
    resultMissing: resultMissingOf(i, rel.bookings.has(i.id), missing.days, missing.today),
  };
}

export const INQUIRY_KINDS_ALL = ["RENT", "ESTATE", "ASK", "SHOP", "TOUR", "TRAVEL", "AD", "LAND_REPORT", "SELL_REQUEST", "FIND_REQUEST", "PARTNERSHIP"] as const;
export type InquiryKindValue = (typeof INQUIRY_KINDS_ALL)[number];
/**
 * 상담 관리 tabs (2026-12-09 owner decision): 부동산 · 상품 구입 문의 · 기타 문의. "other" is every kind not in the first
 * two groups (computed, so a future kind lands there instead of disappearing).
 */
export const INQUIRY_GROUPS: Record<"estate" | "shop" | "other", readonly InquiryKindValue[]> = (() => {
  const estate = ["RENT", "ESTATE", "LAND_REPORT"] as const;
  const shop = ["SHOP", "FIND_REQUEST", "SELL_REQUEST"] as const;
  const taken = new Set<string>([...estate, ...shop]);
  return { estate, shop, other: INQUIRY_KINDS_ALL.filter((k) => !taken.has(k)) };
})();

const listQuery = z.object({
  status: z.string().max(60).optional(),
  kind: z.enum(INQUIRY_KINDS_ALL).optional(),
  /** 상담 관리 tabs: estate (부동산) · shop (상품 구입 문의) · other (기타 문의) — see INQUIRY_GROUPS */
  group: z.enum(["estate", "shop", "other"]).optional(),
  /** 결과 미입력 (agency travel inquiries without a booking record, setting travel.resultMissingDays) */
  resultMissing: z.enum(["1", "true", "0", "false"]).optional(),
  /** ADMIN: travel inquiries of one agency */
  agencyId: z.string().max(40).optional(),
  overdue: z.enum(["1", "true", "0", "false"]).optional(),
  /** 물건 번호 (R-00012 / 12) or the customer's 접수 번호 (Q-AB12CD, src/lib/inquiry-ref.ts) */
  listingNo: z.string().max(20).optional(),
  storeId: z.string().max(40).optional(),
  interpreterId: z.string().max(40).optional(),
  officeId: z.string().max(40).optional(),
  from: z.string().datetime({ offset: true }).or(ymd).optional(),
  to: z.string().datetime({ offset: true }).or(ymd).optional(),
  take: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(40).optional(),
});
export type ListQuery = z.infer<typeof listQuery>;
export const parseListQuery = (sp: URLSearchParams) => listQuery.parse(Object.fromEntries(sp));

function assertStaff(actor: Actor) {
  if (!can(actor.role, "inquiry:read")) throw forbidden();
}

/** GET /api/inquiries */
export async function listInquiries(actor: Actor, q: ListQuery, db: Db = getDb(), now = new Date()) {
  assertStaff(actor);
  const isAdmin = actor.role === "ADMIN";
  if (!isAdmin && (q.storeId || q.officeId || q.interpreterId || q.agencyId)) throw forbidden("이 필터는 운영자만 쓸 수 있습니다.");
  const { cutoff } = await reminderCutoff(db, now);
  const missing = { days: await getSetting(db, "travel.resultMissingDays", now), today: todayKst(now) };
  const and: Prisma.InquiryWhereInput[] = [inquiryScope(actor) as Prisma.InquiryWhereInput];
  if (q.status) {
    const sts = q.status.split(",").map((s) => s.trim()).filter(Boolean);
    if (sts.some((s) => !INQUIRY_STATUSES.includes(s as InquiryStatusValue))) throw new ApiError(400, "VALIDATION", "상태 값이 올바르지 않습니다.");
    and.push({ status: { in: sts as InquiryStatusValue[] } });
  }
  if (q.kind) and.push({ kind: q.kind });
  if (q.group) and.push({ kind: { in: [...INQUIRY_GROUPS[q.group]] } });
  if (q.overdue === "1" || q.overdue === "true") and.push(overdueWhere(cutoff));
  if (q.resultMissing === "1" || q.resultMissing === "true") and.push(resultMissingWhere(missing.days, missing.today));
  if (q.agencyId) and.push({ agencyId: q.agencyId });
  if (q.storeId) and.push({ storeId: q.storeId });
  if (q.officeId) and.push({ officeId: q.officeId });
  if (q.interpreterId) and.push({ interpreterId: q.interpreterId === "none" ? null : q.interpreterId });
  if (q.from) and.push({ createdAt: { gte: new Date(q.from.length === 10 ? q.from + "T00:00:00+09:00" : q.from) } });
  if (q.to) and.push({ createdAt: { lt: q.to.length === 10 ? new Date(Date.parse(q.to + "T00:00:00+09:00") + 86_400_000) : new Date(q.to) } });
  const refMatch = q.listingNo ? parseInquiryRef(q.listingNo) : null;
  if (refMatch) and.push({ id: { endsWith: refMatch } });
  else if (q.listingNo) {
    const raw = q.listingNo.trim();
    const parsed = parseListingNo(raw);
    const nos = parsed ? [parsed.listingNo] : /^\d{1,9}$/.test(raw) ? [parseListingNo("R" + raw)!.listingNo, parseListingNo("E" + raw)!.listingNo] : [];
    const ids = nos.length ? (await db.listing.findMany({ where: { listingNo: { in: nos } }, select: { id: true } })).map((x) => x.id) : [];
    and.push({ targetType: "listing", targetId: { in: ids } });
  }
  const take = q.take ?? 50;
  const rows = await db.inquiry.findMany({
    where: { AND: and },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, take);
  const rel = await loadRelated(db, page);
  return {
    items: page.map((i) => itemView(actor, i, rel, cutoff, missing)),
    nextCursor: rows.length > take ? page[page.length - 1]!.id : null,
    reminderMinutes: Math.round((now.getTime() - cutoff.getTime()) / 60_000),
    resultMissingDays: missing.days,
  };
}

/** Loads an inquiry the actor may see — 404 (never 403) for others, so ids are not confirmed. */
async function loadScoped(db: DbLike, actor: Actor, id: string): Promise<Inquiry> {
  assertStaff(actor);
  const i = await db.inquiry.findFirst({ where: { AND: [{ id }, inquiryScope(actor) as Prisma.InquiryWhereInput] } });
  if (!i) throw notFound();
  return i;
}

export const INQUIRY_PII_FIELDS = ["wechatId", "name", "phone", "email"];

async function detailView(db: DbLike, actor: Actor, i: Inquiry, now: Date) {
  const isAdmin = actor.role === "ADMIN";
  const masked = contactMaskedFor(actor.role);
  const { cutoff } = await reminderCutoff(db, now);
  const missing = { days: await getSetting(db, "travel.resultMissingDays", now), today: todayKst(now) };
  const [history, attributions, assignments] = await Promise.all([
    db.inquiryStatusHistory.findMany({ where: { inquiryId: i.id }, orderBy: [{ at: "asc" }, { id: "asc" }] }),
    isAdmin ? db.inquiryAttributionChange.findMany({ where: { inquiryId: i.id }, orderBy: [{ at: "asc" }, { id: "asc" }] }) : Promise.resolve([]),
    isAdmin ? db.inquiryAssignment.findMany({ where: { inquiryId: i.id }, orderBy: [{ at: "asc" }, { id: "asc" }] }) : Promise.resolve([]),
  ]);
  const extraStores = isAdmin ? [...i.candidateStoreIds, ...attributions.flatMap((a) => [a.fromStoreId, a.toStoreId]).filter((x): x is string => !!x)] : [];
  const extraUsers = [
    ...history.map((h) => h.changedBy),
    ...assignments.flatMap((a) => [a.fromInterpreterId, a.toInterpreterId, a.changedBy]),
    ...attributions.map((a) => a.changedBy),
    i.firstResponseBy, i.consultedBy,
  ].filter((x): x is string => !!x);
  const rel = await loadRelated(db, [i], extraStores, extraUsers);
  const name = (uid: string | null) => (uid ? (rel.users.get(uid)?.name ?? "") : null);
  const storeRef = (sid: string | null) => {
    const s = sid ? rel.stores.get(sid) : undefined;
    return s ? { id: s.id, code: s.code, name: s.name, status: s.status } : null;
  };
  return {
    ...itemView(actor, i, rel, cutoff, missing),
    /** BROKER: always masked ("wx****01"), never the full ID (owner decision 2026-12-13) */
    wechatId: masked && i.wechatId ? maskWechat(i.wechatId) : i.wechatId,
    name: i.name,
    /** BROKER: masked ("***-****-5678") */
    phone: masked && i.phone ? maskPhone(i.phone) : i.phone,
    /** true: wechatId / phone above are masked (BROKER) — show them as plain text, no copy / call button */
    contactMasked: masked,
    /** PARTNERSHIP e-mail contact (null otherwise) */
    email: i.email,
    message: i.note,
    /** SELL_REQUEST {cat, cond, title, price, defect, desc}; FIND_REQUEST {cat, brand, title, qty, code, maxPrice, neededBy, pickup, link, notes}; TOUR {date} */
    details: (i.details as Record<string, unknown> | null) ?? null,
    /** 我要卖 / 帮我找 photos — ADMIN only (null for other roles); each image request is PII-logged */
    sellPhotos: isAdmin && PHOTO_KINDS.includes(i.kind) ? await sellPhotoViews(db, i.id) : null,
    staffMemo: i.staffMemo,
    consentAt: i.consentAt.toISOString(),
    consentVersion: i.consentVersion,
    /** consent text id the customer agreed to (src/lib/consent-texts.ts; null before 2026-12-v3) */
    consentText: i.consentText,
    member: !!i.userId,
    firstResponseBy: i.firstResponseBy ? { id: i.firstResponseBy, name: name(i.firstResponseBy) } : null,
    consultedBy: i.consultedBy ? { id: i.consultedBy, name: name(i.consultedBy) } : null,
    statusHistory: history.map((h) => ({ from: h.from, to: h.to, at: h.at.toISOString(), by: h.changedBy ? { id: h.changedBy, name: name(h.changedBy) } : null, note: h.note })),
    /** ADMIN only */
    candidateStores: isAdmin ? i.candidateStoreIds.map((sid) => storeRef(sid) ?? { id: sid, code: "", name: "", status: "" }) : null,
    attributionHistory: isAdmin
      ? attributions.map((a) => ({ from: storeRef(a.fromStoreId), to: storeRef(a.toStoreId), method: a.method, reason: a.reason, at: a.at.toISOString(), by: a.changedBy ? { id: a.changedBy, name: name(a.changedBy) } : null }))
      : null,
    assignmentHistory: isAdmin
      ? assignments.map((a) => ({
          from: a.fromInterpreterId ? { id: a.fromInterpreterId, name: name(a.fromInterpreterId) } : null,
          to: a.toInterpreterId ? { id: a.toInterpreterId, name: name(a.toInterpreterId) } : null,
          by: { id: a.changedBy, name: name(a.changedBy) }, note: a.note, at: a.at.toISOString(),
        }))
      : null,
    /** ADMIN: attribution can still be changed (no confirmed contract) */
    attributionLocked: isAdmin ? rel.submissions.get(i.id)?.status === "CONFIRMED" : null,
    updatedAt: i.updatedAt.toISOString(),
  };
}

/** GET /api/inquiries/:id — logs PII access */
export async function getInquiry(actor: Actor, id: string, ip: string | null, db: Db = getDb(), purpose = "inquiry.detail") {
  const i = await loadScoped(db, actor, id);
  await logPiiAccess(db, { actor, targetType: "inquiry", targetId: id, fields: INQUIRY_PII_FIELDS, purpose, ip });
  return detailView(db, actor, i, new Date());
}

// ───────────────────────────── staff: updates ─────────────────────────────

export const patchSchema = z
  .object({
    status: z.enum(["NEW", "CONTACTED", "CONTRACTED", "CLOSED"]).optional(),
    /** 상담 진행 toggle (HANDOFF 2.6): true sets consultedAt (kept if already set), false clears it */
    consulted: z.boolean().optional(),
    staffMemo: z.string().max(4000).optional(),
    /** note stored with the status history row */
    note: z.string().trim().max(500).optional(),
  })
  .strict();

async function hasConfirmedContract(db: DbLike, inquiryId: string) {
  return !!(await db.contractSubmission.findFirst({ where: { inquiryId, status: "CONFIRMED" }, select: { id: true } }));
}

async function hasTravelBooking(db: DbLike, inquiryId: string) {
  return !!(await db.travelBooking.findUnique({ where: { inquiryId }, select: { id: true } }));
}

/** PATCH /api/inquiries/:id */
export async function patchInquiry(actor: Actor, id: string, body: unknown, ip: string | null, db: Db = getDb()) {
  if (!can(actor.role, "inquiry:update")) throw forbidden();
  const b = patchSchema.parse(body);
  const now = new Date();
  await db.$transaction(async (tx) => {
    const cur = await loadScoped(tx, actor, id);
    const data: Prisma.InquiryUpdateInput = {};
    const audit: Record<string, unknown> = {};
    if (b.status && b.status !== cur.status) {
      const t = checkTransition(actor.role, cur.status, b.status);
      if (!t.ok)
        throw t.code === "INVALID_TRANSITION"
          ? new ApiError(409, "INVALID_TRANSITION", "이 상태로 바꿀 수 없습니다.", { from: cur.status, to: b.status, allowed: allowedTransitions(actor.role, cur.status) })
          : forbidden("이 상태 변경 권한이 없습니다.", { from: cur.status, to: b.status });
      if (b.status === "CLOSED" && actor.role === "BROKER") {
        const sub = await tx.contractSubmission.findFirst({ where: { inquiryId: id, status: "SUBMITTED" }, select: { status: true } });
        if (brokerCloseBlocked(actor.role, b.status, sub?.status))
          throw new ApiError(409, "CONTRACT_AWAITING_CONFIRMATION", "계약서를 제출해 운영자 확인을 기다리는 문의는 종료할 수 없습니다. 운영자가 계약을 확인하거나 반려한 뒤에 처리하세요.");
      }
      if ((b.status === "CONTACTED" || b.status === "NEW") && (cur.status === "CONTRACTED" || cur.status === "CLOSED") && (await hasConfirmedContract(tx, id)))
        throw new ApiError(409, "CONTRACT_CONFIRMED", "확인된 계약이 있는 문의입니다. 계약 또는 종료 상태만 쓸 수 있습니다.");
      if ((b.status === "CONTACTED" || b.status === "NEW") && (cur.status === "CONTRACTED" || cur.status === "CLOSED") && (await hasTravelBooking(tx, id)))
        throw new ApiError(409, "BOOKING_EXISTS", "예약 실적이 입력된 문의입니다. 예약 확정 또는 종료 상태만 쓸 수 있습니다 (취소는 예약 실적에서 처리).");
      data.status = b.status;
      if (b.status === "CLOSED") data.closedAt = now;
      if (cur.status === "CLOSED") data.closedAt = null;
      if (b.status !== "NEW" && b.status !== "CLOSED" && !cur.firstResponseAt) Object.assign(data, { firstResponseAt: now, firstResponseBy: actor.id });
      await tx.inquiryStatusHistory.create({ data: { inquiryId: id, from: cur.status, to: b.status, changedBy: actor.id, note: b.note ?? null, at: now } });
      audit.status = { from: cur.status, to: b.status };
    }
    if (b.consulted !== undefined) {
      if (b.consulted && !cur.consultedAt) Object.assign(data, { consultedAt: now, consultedBy: actor.id });
      if (!b.consulted && cur.consultedAt) Object.assign(data, { consultedAt: null, consultedBy: null });
      // 상담 진행 implies the customer was contacted — the first contact itself is the platform side's (2026-12-10)
      if (b.consulted && !cur.firstResponseAt && !data.firstResponseAt) {
        if (!canRecordFirstContact(actor.role)) throw firstContactPending();
        Object.assign(data, { firstResponseAt: now, firstResponseBy: actor.id });
      }
      audit.consulted = { from: !!cur.consultedAt, to: b.consulted };
    }
    if (b.staffMemo !== undefined && b.staffMemo !== cur.staffMemo) {
      data.staffMemo = b.staffMemo;
      audit.staffMemo = true;
    }
    if (!Object.keys(data).length) return;
    const u = await tx.inquiry.updateMany({ where: { id, updatedAt: cur.updatedAt }, data: data as Prisma.InquiryUpdateManyMutationInput });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    await writeAudit(tx, { actor, action: "inquiry.update", targetType: "inquiry", targetId: id, after: audit, ip });
  });
  return getInquiry(actor, id, ip, db, "inquiry.update");
}

const firstContactPending = () =>
  new ApiError(409, "FIRST_CONTACT_BY_PLATFORM", "고객 첫 연락은 플랫폼 상담원(梦想15分钟 공식 위챗)이 합니다. 플랫폼 상담원이 연락함으로 기록한 뒤에 처리할 수 있습니다.");

/**
 * POST /api/inquiries/:id/contacted — "연락함": first response (NEW → CONTACTED). Idempotent. Platform side (ADMIN,
 * assigned INTERPRETER) or the AGENCY for its own travel inquiries only — never BROKER (owner decision 2026-12-10).
 */
export async function markContacted(actor: Actor, id: string, ip: string | null, db: Db = getDb()) {
  if (!can(actor.role, "inquiry:update") || !canRecordFirstContact(actor.role)) throw forbidden("고객 첫 연락은 플랫폼 상담원(梦想15分钟 공식 위챗)이 기록합니다.");
  const cur = await loadScoped(db, actor, id);
  if (cur.status === "NEW") return patchInquiry(actor, id, { status: "CONTACTED" }, ip, db);
  if (!cur.firstResponseAt) {
    await db.$transaction(async (tx) => {
      await tx.inquiry.updateMany({ where: { id, firstResponseAt: null }, data: { firstResponseAt: new Date(), firstResponseBy: actor.id } });
      await writeAudit(tx, { actor, action: "inquiry.contacted", targetType: "inquiry", targetId: id, ip });
    });
  }
  return getInquiry(actor, id, ip, db, "inquiry.update");
}

const assignSchema = z.object({ interpreterId: z.string().min(1).max(40).nullable(), note: z.string().trim().max(500).optional() }).strict();

/** POST /api/inquiries/:id/assign — ADMIN only. History row + INQ_ASSIGNED_V1 to the new interpreter. */
export async function assignInterpreter(actor: Actor, id: string, body: unknown, ip: string | null, db: Db = getDb()) {
  if (!can(actor.role, "inquiry:assign")) throw forbidden();
  const b = assignSchema.parse(body);
  await db.$transaction(async (tx) => {
    const cur = await loadScoped(tx, actor, id);
    if (b.interpreterId && ADMIN_ONLY_KINDS.includes(cur.kind))
      throw new ApiError(409, "ADMIN_ONLY_KIND", "이 문의는 운영자만 처리합니다. 통역원에게 배정할 수 없습니다.", { kind: cur.kind });
    // 2026-12-10: a travel inquiry routed to an agency is handled by that agency — never an interpreter
    if (b.interpreterId && cur.agencyId)
      throw new ApiError(409, "AGENCY_INQUIRY", "여행사가 직접 응대하는 여행 상품 문의입니다. 통역원에게 배정할 수 없습니다.", { kind: cur.kind });
    if (b.interpreterId) {
      const u = await tx.user.findUnique({ where: { id: b.interpreterId }, select: { role: true, status: true } });
      if (!u || u.role !== "INTERPRETER") throw new ApiError(400, "NOT_INTERPRETER", "통역원 계정이 아닙니다.");
      if (u.status !== "ACTIVE") throw new ApiError(400, "INTERPRETER_DISABLED", "비활성화된 통역원입니다.");
    }
    if ((cur.interpreterId ?? null) === b.interpreterId) return;
    const u = await tx.inquiry.updateMany({ where: { id, interpreterId: cur.interpreterId }, data: { interpreterId: b.interpreterId } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    const a = await tx.inquiryAssignment.create({ data: { inquiryId: id, fromInterpreterId: cur.interpreterId, toInterpreterId: b.interpreterId, changedBy: actor.id, note: b.note ?? null } });
    await writeAudit(tx, { actor, action: "inquiry.assign", targetType: "inquiry", targetId: id, before: { interpreterId: cur.interpreterId }, after: { interpreterId: b.interpreterId, note: b.note }, ip });
    if (b.interpreterId) {
      const listingNo = cur.targetType === "listing" && cur.targetId ? ((await tx.listing.findUnique({ where: { id: cur.targetId }, select: { listingNo: true } }))?.listingNo ?? null) : null;
      await notifyInquiryAssigned(tx, { id, kind: cur.kind, createdAt: cur.createdAt, listingNo, officeId: cur.officeId, interpreterId: b.interpreterId }, a.id);
    }
  });
  return getInquiry(actor, id, ip, db, "inquiry.assign");
}

const attributionSchema = z.object({ storeId: z.string().min(1).max(40).nullable(), reason: z.string().trim().min(2).max(500) }).strict();

/**
 * POST /api/inquiries/:id/attribution — ADMIN exception (HANDOFF 4장 2번): change the attributed store with a reason.
 * Refused with 409 PAYEE_FROZEN once the contract was confirmed (payees are frozen in the contract).
 */
export async function overrideAttribution(actor: Actor, id: string, body: unknown, ip: string | null, db: Db = getDb()) {
  if (!can(actor.role, "inquiry:attribution_override")) throw forbidden();
  const b = attributionSchema.parse(body);
  await db.$transaction(async (tx) => {
    const cur = await loadScoped(tx, actor, id);
    if (await hasConfirmedContract(tx, id)) throw new ApiError(409, "PAYEE_FROZEN", "계약이 확인되어 귀속 매장(지급 대상)이 고정되었습니다.");
    if (b.storeId && !(await tx.store.findUnique({ where: { id: b.storeId }, select: { id: true } }))) throw new ApiError(400, "STORE_NOT_FOUND", "매장이 없습니다.");
    if ((cur.storeId ?? null) === b.storeId) throw new ApiError(409, "NO_CHANGE", "이미 그 매장에 귀속되어 있습니다.");
    const u = await tx.inquiry.updateMany({ where: { id, storeId: cur.storeId }, data: { storeId: b.storeId, attributionMethod: "ADMIN_OVERRIDE" } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    await tx.inquiryAttributionChange.create({ data: { inquiryId: id, fromStoreId: cur.storeId, toStoreId: b.storeId, method: "ADMIN_OVERRIDE", changedBy: actor.id, reason: b.reason } });
    await writeAudit(tx, { actor, action: "inquiry.attribution.override", targetType: "inquiry", targetId: id, before: { storeId: cur.storeId, method: cur.attributionMethod }, after: { storeId: b.storeId, reason: b.reason }, ip });
  });
  return getInquiry(actor, id, ip, db, "inquiry.attribution");
}

export type { StoreCandidate };
