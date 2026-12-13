/**
 * Notification outbox (HANDOFF 2.4). Business code calls `enqueue()` inside its own transaction; the worker
 * (worker/index.ts) — or POST /api/admin/jobs/run — calls `sendPendingNotifications()` and `runInquiryReminders()`.
 * Nothing here is reachable from the browser.
 */
import { getDb, Prisma, type Db, type Tx } from "../db";
import { NOTIFY } from "../config";
import { getSetting } from "../settings";
import { appOrigin } from "../origin";
import { getSenders, type Senders } from "./senders";
import { PARTNER_SECTORS, type PartnerSector } from "@/lib/partnership";
import { formatKst, isTemplateCode, missingVars, render, type TemplateCode } from "./templates";

type DbLike = Db | Tx;
export type Channel = "EMAIL" | "KAKAO";

export interface Recipient {
  userId: string;
  email: string | null;
  phone: string | null;
}

/** Korean mobile number → digits ("010-1234-5678" → "01012345678"); null when it is not a mobile number. */
export function kakaoAddress(phone: string | null | undefined): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  const local = d.startsWith("82") ? "0" + d.slice(2) : d;
  return /^01[016789][0-9]{7,8}$/.test(local) ? local : null;
}

export function emailAddress(email: string | null | undefined): string | null {
  const e = (email ?? "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

const userSelect = { id: true, email: true, phone: true } as const;
const toRecipient = (u: { id: string; email: string | null; phone: string | null }): Recipient => ({ userId: u.id, email: u.email, phone: u.phone });

export async function adminRecipients(db: DbLike): Promise<Recipient[]> {
  return (await db.user.findMany({ where: { role: "ADMIN", status: "ACTIVE" }, select: userSelect, orderBy: { createdAt: "asc" } })).map(toRecipient);
}

export async function officeBrokerRecipients(db: DbLike, officeId: string | null | undefined): Promise<Recipient[]> {
  if (!officeId) return [];
  return (await db.user.findMany({ where: { role: "BROKER", status: "ACTIVE", officeId }, select: userSelect, orderBy: { createdAt: "asc" } })).map(toRecipient);
}

/** active AGENCY accounts of a travel agency */
export async function agencyRecipients(db: DbLike, agencyId: string | null | undefined): Promise<Recipient[]> {
  if (!agencyId) return [];
  return (await db.user.findMany({ where: { role: "AGENCY", status: "ACTIVE", agencyId }, select: userSelect, orderBy: { createdAt: "asc" } })).map(toRecipient);
}

export async function userRecipient(db: DbLike, userId: string | null | undefined): Promise<Recipient[]> {
  if (!userId) return [];
  const u = await db.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: userSelect });
  return u ? [toRecipient(u)] : [];
}

export function dedupeRecipients(list: Recipient[]): Recipient[] {
  const seen = new Set<string>();
  return list.filter((r) => (seen.has(r.userId) ? false : (seen.add(r.userId), true)));
}

export interface EnqueueInput {
  template: TemplateCode;
  recipients: Recipient[];
  payload: Record<string, string | number>;
  related: { type: string; id: string };
  /** distinguishes repeated events of the same object (e.g. a re-submission); default "" */
  eventKey?: string;
}

/**
 * One outbox row per recipient × enabled channel (setting `notify.channels`). A recipient without an address for a
 * channel gets a SKIPPED row (visible to ADMIN as "no email / no mobile number"). Idempotent via dedupeKey.
 */
export async function enqueue(db: DbLike, input: EnqueueInput): Promise<number> {
  const missing = missingVars(input.template, input.payload);
  if (missing.length) throw new Error(`notification ${input.template}: missing variables ${missing.join(", ")}`);
  const channels = await getSetting(db, "notify.channels");
  const rows: Prisma.NotificationCreateManyInput[] = [];
  for (const r of dedupeRecipients(input.recipients)) {
    for (const channel of channels) {
      const address = channel === "EMAIL" ? emailAddress(r.email) : kakaoAddress(r.phone);
      rows.push({
        channel,
        address: address ?? "",
        recipientUserId: r.userId,
        template: input.template,
        payload: input.payload,
        status: address ? "PENDING" : "SKIPPED",
        error: address ? null : channel === "EMAIL" ? "NO_EMAIL" : "NO_MOBILE_NUMBER",
        relatedType: input.related.type,
        relatedId: input.related.id,
        dedupeKey: `${input.template}:${input.related.type}:${input.related.id}:${input.eventKey ?? ""}:${r.userId}:${channel}`,
      });
    }
  }
  if (!rows.length) return 0;
  const res = await db.notification.createMany({ data: rows, skipDuplicates: true });
  return res.count;
}

export function staffLink(path: string): string {
  return `${appOrigin()}${path.startsWith("/") ? path : "/" + path}`;
}

/** Korean label of an inquiry kind (template variable 문의종류) */
export const INQUIRY_KIND_KO: Record<string, string> = {
  RENT: "임대 문의",
  ESTATE: "부동산 문의",
  SHOP: "쇼핑 문의",
  TOUR: "관광 문의",
  TRAVEL: "여행 상품 문의",
  AD: "제휴 상점 문의",
  ASK: "자문 문의",
  LAND_REPORT: "토지 보고서 요청",
  SELL_REQUEST: "중고 판매 요청",
  FIND_REQUEST: "구해 주세요",
  PARTNERSHIP: "제휴 문의",
};

export interface InquiryNotifyInfo {
  id: string;
  kind: string;
  createdAt: Date;
  listingNo: string | null;
  officeId: string | null;
  interpreterId: string | null;
}

async function inquiryPayload(db: DbLike, inq: InquiryNotifyInfo, now: Date) {
  return {
    물건번호: inq.listingNo ?? "없음",
    문의종류: INQUIRY_KIND_KO[inq.kind] ?? inq.kind,
    접수시각: formatKst(inq.createdAt),
    응답기한분: await getSetting(db, "inquiry.reminder.minutes", now),
    링크: staffLink(`/admin/inquiries/${inq.id}`),
  };
}

/**
 * New inquiry (owner decision 2026-12-10: only the platform consultant — 梦想15分钟 official WeChat — contacts the
 * customer first):
 *  - ADMIN users (+ the interpreter if one is already assigned) → INQ_NEW_V1 with the first-contact deadline;
 *  - the listing office's brokers → INQ_NEW_BROKER_V1, informational only ("문의 확인", no deadline, do not contact first).
 */
export async function notifyInquiryCreated(db: DbLike, inq: InquiryNotifyInfo, now = new Date()) {
  const p = await inquiryPayload(db, inq, now);
  const platform = dedupeRecipients([...(await adminRecipients(db)), ...(await userRecipient(db, inq.interpreterId))]);
  const platformIds = new Set(platform.map((r) => r.userId));
  const brokers = (await officeBrokerRecipients(db, inq.officeId)).filter((r) => !platformIds.has(r.userId));
  let n = await enqueue(db, { template: "INQ_NEW_V1", recipients: platform, payload: p, related: { type: "inquiry", id: inq.id } });
  if (brokers.length)
    n += await enqueue(db, {
      template: "INQ_NEW_BROKER_V1",
      recipients: brokers,
      payload: { 물건번호: p.물건번호, 문의종류: p.문의종류, 접수시각: p.접수시각, 링크: p.링크 },
      related: { type: "inquiry", id: inq.id },
    });
  return n;
}

/** staff page of a commerce item (admin UI routes; suppliers open their own item, never the inquiry) */
const SUPPLIER_LINK: Record<string, string> = { SHOP: "/admin/content/shop-items/", TOUR: "/admin/content/travel-products/", AD: "/admin/content/partners/" };

/**
 * New SHOP / TOUR / AD inquiry → ADMIN users (link: the inquiry) + the supplier's accounts (seller / agency /
 * advertiser — link: their own item page; they cannot open the inquiry, the customer's data stays with the platform).
 */
export async function notifyCommerceInquiryCreated(
  db: DbLike,
  inq: { id: string; kind: string; createdAt: Date; title: string; supplierUserIds: string[]; targetId?: string | null },
  now = new Date(),
) {
  const base = { 문의종류: INQUIRY_KIND_KO[inq.kind] ?? inq.kind, 상품명: inq.title || "-", 접수시각: formatKst(inq.createdAt), 응답기한분: await getSetting(db, "inquiry.reminder.minutes", now) };
  let n = await enqueue(db, { template: "INQ_COMMERCE_V1", recipients: await adminRecipients(db), payload: { ...base, 링크: staffLink(`/admin/inquiries/${inq.id}`) }, related: { type: "inquiry", id: inq.id } });
  const suppliers: Recipient[] = [];
  for (const uid of inq.supplierUserIds) suppliers.push(...(await userRecipient(db, uid)));
  if (suppliers.length)
    n += await enqueue(db, {
      template: "INQ_COMMERCE_V1",
      recipients: suppliers,
      payload: { ...base, 링크: staffLink(`${SUPPLIER_LINK[inq.kind] ?? "/admin/content/"}${inq.targetId ?? ""}`) },
      related: { type: "inquiry", id: inq.id },
      eventKey: "supplier",
    });
  return n;
}

/**
 * New TOUR inquiry of an agency's travel product (owner decision 2026-12-09) → that agency's accounts (they contact
 * the customer directly and record the booking) + ADMIN users (oversight). Everyone gets the inquiry link; the agency
 * can open only its own agency's travel inquiries (inquiryScope). No customer personal data in the message.
 */
export async function notifyTourInquiryCreated(
  db: DbLike,
  inq: { id: string; createdAt: Date; title: string; agencyId: string; agencyName: string; date: string | null; people: number | null },
  now = new Date(),
) {
  return enqueue(db, {
    template: "INQ_TOUR_V1",
    recipients: [...(await agencyRecipients(db, inq.agencyId)), ...(await adminRecipients(db))],
    payload: {
      상품명: inq.title || "-",
      여행사: inq.agencyName || "-",
      여행일: inq.date ?? "-",
      인원: inq.people ? `${inq.people}명` : "-",
      접수시각: formatKst(inq.createdAt),
      응답기한분: await getSetting(db, "inquiry.reminder.minutes", now),
      링크: staffLink(`/admin/inquiries/${inq.id}`),
    },
    related: { type: "inquiry", id: inq.id },
  });
}

/**
 * 여행 수수료 납부 기한 경과 → the booking's agency accounts + ADMIN users. One notice per booking per KST day
 * (eventKey = that day; the caller claims overdue_notified_on first).
 */
export async function notifyTravelCommissionOverdue(
  db: DbLike,
  b: { id: string; bookingNo: string; agencyId: string; agencyName: string; title: string; serviceDate: string; due: number; paid?: number; dueDate: string; day: string },
) {
  const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
  // partial payments (2026-12-13): the notice states what is left
  const paid = b.paid ?? 0;
  return enqueue(db, {
    template: "TRAVEL_COMMISSION_OVERDUE_V1",
    recipients: [...(await agencyRecipients(db, b.agencyId)), ...(await adminRecipients(db))],
    payload: {
      예약번호: b.bookingNo, 여행사: b.agencyName || "-", 상품명: b.title || "-", 이용일: b.serviceDate,
      수수료: paid > 0 ? `남은 ${won(b.due - paid)} (수수료 ${won(b.due)} 중 ${won(paid)} 입금)` : won(b.due), 납부기한: b.dueDate, 링크: staffLink(`/admin/travel-bookings/${b.id}`),
    },
    related: { type: "travel_booking", id: b.id },
    eventKey: b.day,
  });
}

/**
 * 帮我找 / 구해 주세요 (FIND_REQUEST) → ADMIN users only (the company representative is an ADMIN). Brokers, interpreters
 * and suppliers never get it. Owner decision 2026-12-10: nothing the customer typed (brand, product name, quantity,
 * price…) and no contact data goes into the message — it only says that one new request arrived; staff open the link
 * (PII-logged) for everything else.
 */
export async function notifyFindRequestCreated(db: DbLike, inq: { id: string; createdAt: Date }, now = new Date()) {
  return enqueue(db, {
    template: "FIND_REQUEST_V2",
    recipients: await adminRecipients(db),
    payload: {
      접수시각: formatKst(inq.createdAt),
      응답기한분: await getSetting(db, "inquiry.reminder.minutes", now),
      링크: staffLink(`/admin/inquiries/${inq.id}`),
    },
    related: { type: "inquiry", id: inq.id },
  });
}

/**
 * 제휴 문의 / 合作咨询 (PARTNERSHIP) → ADMIN users only. No personal data or free text in the message (company / name
 * and the message itself may identify a person): staff open the link (PII-logged).
 */
export async function notifyPartnershipCreated(
  db: DbLike,
  inq: { id: string; createdAt: Date; sector: string; hasPhone: boolean; hasWechat: boolean; hasEmail: boolean; photos: number },
  now = new Date(),
) {
  return enqueue(db, {
    template: "PARTNERSHIP_V1",
    recipients: await adminRecipients(db),
    payload: {
      부문: PARTNER_SECTORS[inq.sector as PartnerSector]?.ko ?? inq.sector,
      연락수단: [inq.hasPhone ? "전화번호" : "", inq.hasWechat ? "위챗 ID" : "", inq.hasEmail ? "이메일" : ""].filter(Boolean).join(" · ") || "없음",
      사진: inq.photos ? `${inq.photos}장` : "없음",
      접수시각: formatKst(inq.createdAt),
      응답기한분: await getSetting(db, "inquiry.reminder.minutes", now),
      링크: staffLink(`/admin/inquiries/${inq.id}`),
    },
    related: { type: "inquiry", id: inq.id },
  });
}

/**
 * 여행 예약 결과 입력 필요 → the booking's agency accounts + ADMIN users: still 예약 확정 (CONFIRMED) after the service
 * date. One notice per booking per KST day (eventKey = that day; the caller claims result_notified_on first). The
 * provisional commission of such a booking is not overdue — it becomes due only once the result is recorded.
 */
export async function notifyTravelResultNeeded(db: DbLike, b: { id: string; bookingNo: string; agencyId: string; agencyName: string; title: string; serviceDate: string; day: string }) {
  return enqueue(db, {
    template: "TRAVEL_RESULT_NEEDED_V1",
    recipients: [...(await agencyRecipients(db, b.agencyId)), ...(await adminRecipients(db))],
    payload: { 예약번호: b.bookingNo, 여행사: b.agencyName || "-", 상품명: b.title || "-", 이용일: b.serviceDate, 링크: staffLink(`/admin/travel-bookings/${b.id}`) },
    related: { type: "travel_booking", id: b.id },
    eventKey: b.day,
  });
}

/** Interpreter assignment → that interpreter (one notification per assignment). */
export async function notifyInquiryAssigned(db: DbLike, inq: InquiryNotifyInfo, assignmentId: string, now = new Date()) {
  const p = await inquiryPayload(db, inq, now);
  return enqueue(db, {
    template: "INQ_ASSIGNED_V1",
    recipients: await userRecipient(db, inq.interpreterId),
    payload: { 물건번호: p.물건번호, 문의종류: p.문의종류, 접수시각: p.접수시각, 링크: p.링크 },
    related: { type: "inquiry", id: inq.id },
    eventKey: assignmentId,
  });
}

/** 계약 내용 제출 / 재제출 → ADMIN users */
export async function notifyContractSubmitted(db: DbLike, x: { inquiryId: string; submissionId: string; listingNo: string; officeName: string; at: Date }) {
  return enqueue(db, {
    template: "CONTRACT_SUBMITTED_V1",
    recipients: await adminRecipients(db),
    payload: { 물건번호: x.listingNo, 중개사무소: x.officeName || "-", 제출시각: formatKst(x.at), 링크: staffLink(`/admin/inquiries/${x.inquiryId}/contract`) },
    related: { type: "contract_submission", id: x.submissionId },
    eventKey: x.at.toISOString(),
  });
}

/** 불러온 자료로 채운 매물의 승인 요청 → ADMIN users (import review needed before approval) */
export async function notifyListingImportReview(
  db: DbLike,
  x: { listingId: string; listingNo: string; officeName: string; sourceListingNo: string; scope: "unit" | "building"; at: Date },
) {
  return enqueue(db, {
    template: "LISTING_IMPORT_REVIEW_V1",
    recipients: await adminRecipients(db),
    payload: {
      물건번호: x.listingNo, 중개사무소: x.officeName || "-", 원본물건번호: x.sourceListingNo || "-",
      불러온범위: x.scope === "building" ? "같은 건물 다른 호실" : "같은 호실", 요청시각: formatKst(x.at), 링크: staffLink(`/admin/listings/${x.listingId}`),
    },
    related: { type: "listing", id: x.listingId },
    eventKey: x.at.toISOString(),
  });
}

/** 계약 내용 반려 → the submitting broker + the office's other brokers */
export async function notifyContractRejected(db: DbLike, x: { inquiryId: string; submissionId: string; listingNo: string; officeId: string; submittedBy: string; reason: string; at: Date }) {
  const recipients = [...(await userRecipient(db, x.submittedBy)), ...(await officeBrokerRecipients(db, x.officeId))];
  return enqueue(db, {
    template: "CONTRACT_REJECTED_V1",
    recipients,
    payload: { 물건번호: x.listingNo, 반려사유: x.reason, 링크: staffLink(`/admin/inquiries/${x.inquiryId}/contract`) },
    related: { type: "contract_submission", id: x.submissionId },
    eventKey: x.at.toISOString(),
  });
}

// ───────────────────────────── delivery ─────────────────────────────

export interface SendResult {
  claimed: number;
  sent: number;
  failed: number;
  retry: number;
  /** channels whose provider is not configured (rows wait) */
  waiting: Channel[];
}

export function backoffMs(attempts: number): number {
  return NOTIFY.BACKOFF_BASE_MS * 2 ** Math.max(attempts - 1, 0);
}

export async function sendPendingNotifications(opts: { db?: Db; senders?: Senders; now?: Date; limit?: number } = {}): Promise<SendResult> {
  const db = opts.db ?? getDb();
  const senders = opts.senders ?? getSenders();
  const now = opts.now ?? new Date();
  const res: SendResult = { claimed: 0, sent: 0, failed: 0, retry: 0, waiting: [] };
  const channels = (["EMAIL", "KAKAO"] as const).filter((c) => senders[c].available);
  res.waiting = (["EMAIL", "KAKAO"] as const).filter((c) => !senders[c].available);
  if (!channels.length) return res;
  const rows = await db.notification.findMany({
    where: {
      status: "PENDING",
      channel: { in: [...channels] },
      nextAttemptAt: { lte: now },
      OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(now.getTime() - NOTIFY.CLAIM_STALE_MS) } }],
    },
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    take: Math.min(Math.max(opts.limit ?? NOTIFY.BATCH, 1), 500),
  });
  for (const n of rows) {
    const claim = await db.notification.updateMany({ where: { id: n.id, status: "PENDING", lockedAt: n.lockedAt }, data: { lockedAt: new Date(), attempts: { increment: 1 } } });
    if (claim.count !== 1) continue;
    res.claimed++;
    const attempts = n.attempts + 1;
    const sender = senders[n.channel];
    try {
      if (!isTemplateCode(n.template)) throw new Error(`UNKNOWN_TEMPLATE ${n.template}`);
      const vars = (n.payload ?? {}) as Record<string, unknown>;
      const r = render(n.template, vars);
      const out = await sender.send({
        id: n.id, channel: n.channel, address: n.address, template: n.template, variables: vars,
        ...(n.channel === "EMAIL" ? { subject: r.emailSubject, text: r.emailText } : { text: r.kakaoText }),
      });
      await db.notification.update({ where: { id: n.id }, data: { status: "SENT", sentAt: new Date(), lockedAt: null, error: null, provider: sender.name, providerMessageId: out.messageId } });
      res.sent++;
    } catch (e) {
      const final = attempts >= NOTIFY.MAX_ATTEMPTS || (e instanceof Error && e.message.startsWith("UNKNOWN_TEMPLATE"));
      await db.notification.update({
        where: { id: n.id },
        data: {
          status: final ? "FAILED" : "PENDING", lockedAt: null, provider: sender.name,
          error: (e instanceof Error ? e.message : String(e)).slice(0, 500),
          nextAttemptAt: new Date(Date.now() + backoffMs(attempts)),
        },
      });
      if (final) res.failed++;
      else res.retry++;
      console.error("[notify] send failed", n.id, n.channel, e instanceof Error ? e.message : e);
    }
  }
  return res;
}

// ───────────────────────────── 15-minute reminder ─────────────────────────────

/**
 * Inquiries still NEW with no first response, created more than `inquiry.reminder.minutes` ago and not yet reminded.
 * Shared by the reminder job and the staff list filter `overdue=1`.
 */
export function overdueWhere(cutoff: Date): Prisma.InquiryWhereInput {
  return { status: "NEW", firstResponseAt: null, createdAt: { lte: cutoff } };
}

export async function reminderCutoff(db: DbLike, now = new Date()): Promise<{ minutes: number; cutoff: Date }> {
  const minutes = await getSetting(db, "inquiry.reminder.minutes", now);
  return { minutes, cutoff: new Date(now.getTime() - minutes * 60_000) };
}

/**
 * Re-notifies ADMIN users (INQ_REMIND_V1) once per inquiry that is overdue — for a TOUR inquiry routed to a travel agency
 * also that agency's accounts (they handle it; ADMIN gets the same notice as escalation). reminderSentAt is claimed atomically, so
 * parallel runners never send twice.
 */
/** KST hours [from, to) in which no reminder is sent (owner 2026-12-13: 자정~새벽 6시 알람 없음) — overdue inquiries are reminded at 06:00 */
export const REMINDER_QUIET_KST = { from: 0, to: 6 } as const;

export function isReminderQuietHour(now: Date): boolean {
  const h = (now.getUTCHours() + 9) % 24;
  return h >= REMINDER_QUIET_KST.from && h < REMINDER_QUIET_KST.to;
}

export async function runInquiryReminders(opts: { db?: Db; now?: Date; limit?: number; ignoreQuietHours?: boolean } = {}): Promise<{ due: number; reminded: number }> {
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  if (!opts.ignoreQuietHours && isReminderQuietHour(now)) return { due: 0, reminded: 0 };
  const { minutes, cutoff } = await reminderCutoff(db, now);
  const due = await db.inquiry.findMany({
    where: { ...overdueWhere(cutoff), reminderSentAt: null },
    orderBy: { createdAt: "asc" },
    take: Math.min(Math.max(opts.limit ?? 100, 1), 1000),
    select: { id: true, kind: true, createdAt: true, officeId: true, interpreterId: true, targetType: true, targetId: true, agencyId: true },
  });
  let reminded = 0;
  for (const inq of due) {
    const done = await db.$transaction(async (tx) => {
      const c = await tx.inquiry.updateMany({ where: { id: inq.id, reminderSentAt: null, firstResponseAt: null, status: "NEW" }, data: { reminderSentAt: now } });
      if (c.count !== 1) return false;
      const listingNo = inq.targetType === "listing" && inq.targetId ? ((await tx.listing.findUnique({ where: { id: inq.targetId }, select: { listingNo: true } }))?.listingNo ?? null) : null;
      const elapsed = Math.max(minutes, Math.floor((now.getTime() - inq.createdAt.getTime()) / 60_000));
      await enqueue(tx, {
        template: "INQ_REMIND_V1",
        // travel inquiries routed to an agency (2026-12-09): the agency that must respond + ADMIN users (escalation)
        recipients: [...(await agencyRecipients(tx, inq.kind === "TOUR" ? inq.agencyId : null)), ...(await adminRecipients(tx))],
        payload: { 물건번호: listingNo ?? "없음", 문의종류: INQUIRY_KIND_KO[inq.kind] ?? inq.kind, 접수시각: formatKst(inq.createdAt), 경과분: elapsed, 링크: staffLink(`/admin/inquiries/${inq.id}`) },
        related: { type: "inquiry", id: inq.id },
      });
      return true;
    });
    if (done) reminded++;
  }
  return { due: due.length, reminded };
}
