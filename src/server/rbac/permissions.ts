/**
 * Role → action table. This is the single source of truth for coarse permissions.
 * Every API handler checks it server-side (via authed({ action })), and then checks ownership
 * (src/server/rbac/ownership.ts). Hiding buttons in the UI is NOT a permission check.
 */
export type Role = "ADMIN" | "BROKER" | "INTERPRETER" | "STORE" | "AGENCY" | "ADVERTISER" | "SELLER" | "CUSTOMER";

export const ACTIONS = [
  // listings
  "listing:read",
  "listing:create",
  "listing:update",
  "listing:delete",
  "listing:submit",
  "listing:withdraw",
  "listing:approve",
  "listing:reject",
  "listing:hide",
  "listing:unhide",
  /** 계약 완료(비공개): take an approved listing off customer screens, keeping approval + translations (BROKER own, ADMIN) */
  "listing:close_contract",
  /** 다시 공개: contracted → approved without re-approval (BROKER own, ADMIN) */
  "listing:relist",
  "listing:media",
  /** Korean original intro text/tags (shared ADMIN + BROKER) */
  "listing:i18n:original",
  /** zh-CN translations + review status (ADMIN + INTERPRETER) */
  "listing:i18n:translate",
  /** 자료 올리기: upload / list / download / delete ORIGINAL files of a listing (ADMIN + BROKER own office; never INTERPRETER) */
  "listing:raw",
  /** copy a raw photo into listing media (ADMIN) */
  "listing:raw:promote",
  /** 이전 자료 불러오기: copy media / fixed data of an earlier listing of the same unit or building (BROKER own office, ADMIN) */
  "listing:import",
  /** confirm imported legal particulars (BROKER only — brokers are legally responsible for them) */
  "listing:confirm_legal",
  /** review imported data: complete the review, confirm other-unit interior media (ADMIN) */
  "listing:import_review",
  /** properties (호실) search / history (BROKER, ADMIN) */
  "property:read",
  // offices & users
  "office:read",
  "office:manage",
  "office:update_own",
  /** zh-CN translations of office name/addr/brokerName (ADMIN + INTERPRETER) */
  "office:i18n:translate",
  "user:manage",
  // settings / audit
  "settings:read",
  "settings:write",
  "audit:read",
  // inquiries (W2)
  "inquiry:read",
  "inquiry:update",
  "inquiry:assign",
  "inquiry:attribution_override",
  /**
   * 여행사 직접 수납 (owner decision 2026-12-09): AGENCY users get inquiry:read / inquiry:update too, scoped to TOUR
   * inquiries routed to their own agency (inquiryScope) — incl. the customer's contact data, PII-logged like staff reads.
   */
  /** 여행 예약 실적: list / detail (ADMIN all; AGENCY own agency — bookingScope) */
  "travel_booking:read",
  /** 여행 예약 실적: record a booking from an inquiry, edit it, complete / cancel / no-show (ADMIN; AGENCY own, unpaid only) */
  "travel_booking:record",
  /** 여행사 실적·수수료 supervision: all agencies, commission received, corrections after payment (reason), refund override — ADMIN */
  "travel_booking:supervise",
  /** 我要卖 photos attached by the customer (2026-12-02: ADMIN only, PII-logged) */
  "inquiry:sell_photos",
  // contract records (broker submits, ADMIN confirms → fee rule snapshot)
  "contract:read",
  "contract:submit",
  "contract:review",
  // stores (W2/W4)
  "store:manage",
  "store:read_own",
  /** shop/travel sales aggregated per QR store — ADMIN only, never STORE */
  "stats:commerce",
  "stats:read",
  // commerce content (W3): shop items, tours, travel products, partner pages
  /** staff list / detail of content — scoped by ownership (src/server/content/access.ts) */
  "content:read",
  /** create / edit / delete ANY content incl. ADMIN-only fields (official, authCertified, seller, sort) — ADMIN */
  "content:manage",
  /** approve / reject / hide / unhide; approval queue — ADMIN */
  "content:approve",
  /** zh-CN content translations + review status (ADMIN + INTERPRETER) */
  "content:i18n:translate",
  /** travel agencies (여행사) master data — ADMIN */
  "agency:manage",
  /**
   * 상품 공급자 (shop_suppliers) master data, 매입가 (unit cost) of platform-listed shop items, supplier statements /
   * payment marking — ADMIN only (owner decision 2026-12-09). Cost prices never reach any other role.
   */
  "supplier:manage",
  /** suppliers: create / edit / submit their OWN content (never approve) */
  "shop:manage_own",
  "tour:manage_own",
  "partner:manage_own",
  "settlement:manage",
  /** commerce orders (create from inquiry / direct, 결제 확인, fulfil, cancel / refund), commerce monthly closing, ad invoices — ADMIN */
  "orders:manage",
  /** suppliers (SELLER / AGENCY / ADVERTISER): own commerce settlement (orders of own products, statements, ad invoices) — no customer data */
  "commerce:settlement_own",
  /** own fee shares (real estate only): STORE → own store, BROKER → own office, INTERPRETER → own user account */
  "settlement:read_own",
  /** revenue split rules: party types, fee rule versions, commerce templates (ADMIN '설정') */
  "feerules:read",
  "feerules:write",
  /** per-product commerce fee split: create / modify is ADMIN only */
  "feesplit:read",
  "feesplit:write",
  /** suppliers (SELLER / AGENCY / ADVERTISER) read the split of their OWN products only — never STORE */
  "feesplit:read_own",
  // customer self-service
  "me:favorites",
  "me:history",
  /** run background jobs once (translations, notification outbox, 15-minute reminders) — dev / ops */
  "jobs:run",
  /** notification outbox viewer (/admin/outbox: rendered text, recipient address — PII-logged) — ADMIN */
  "outbox:read",
  /** 원본 보관: export raw originals of listings to the operator's PC as ZIP, then purge them from storage — ADMIN */
  "archive:manage",
  /**
   * 거래처 변경 요청 (owner decision 2026-12-13): a partner (STORE / BROKER / AGENCY / SELLER) views its own business info
   * + payout account (masked) and requests changes; nothing changes until ADMIN approves (src/server/partner-changes.ts)
   */
  "partner_info:request_own",
  /** 거래처 변경 요청 queue: approve (applied then) / reject with a reason, full account reveal (PII-logged) — ADMIN */
  "partner_change:review",
  /** 제주 생활 소식 (owner decision 2026-12-13): write, translate, hide, delete the customer 济州生活 posts — ADMIN */
  "life_news:manage",
  /** DB 백업 내려받기 (pg_dump -Fc; contains all personal data — PII-logged, rate-limited) — ADMIN */
  "db:backup",
] as const;

export type Action = (typeof ACTIONS)[number];

const ALL = ACTIONS.filter(
  (a) =>
    // ADMIN does not create listings, edit an office as "own" (legal items are broker-only) nor submit contracts (brokers do)
    a !== "listing:create" && a !== "listing:confirm_legal" && a !== "office:update_own" && a !== "contract:submit" && !a.startsWith("me:") && !a.endsWith("_own"),
);

export const ROLE_PERMISSIONS: Record<Role, readonly Action[]> = {
  ADMIN: ALL,
  BROKER: [
    "listing:read", "listing:create", "listing:update", "listing:delete", "listing:submit", "listing:withdraw",
    "listing:close_contract", "listing:relist",
    "listing:media", "listing:i18n:original", "listing:raw", "office:read", "office:update_own", "inquiry:read", "inquiry:update",
    "contract:read", "contract:submit", "listing:import", "listing:confirm_legal", "property:read", "settlement:read_own",
    "partner_info:request_own",
  ],
  INTERPRETER: ["listing:read", "listing:i18n:translate", "office:i18n:translate", "inquiry:read", "inquiry:update", "content:read", "content:i18n:translate", "settlement:read_own"],
  STORE: ["store:read_own", "settlement:read_own", "partner_info:request_own"],
  AGENCY: ["content:read", "tour:manage_own", "feesplit:read_own", "commerce:settlement_own", "inquiry:read", "inquiry:update", "travel_booking:read", "travel_booking:record", "partner_info:request_own"],
  ADVERTISER: ["content:read", "partner:manage_own", "feesplit:read_own", "commerce:settlement_own"],
  SELLER: ["content:read", "shop:manage_own", "feesplit:read_own", "commerce:settlement_own", "partner_info:request_own"],
  CUSTOMER: ["me:favorites", "me:history"],
};

const sets = Object.fromEntries(Object.entries(ROLE_PERMISSIONS).map(([r, a]) => [r, new Set(a)])) as Record<Role, Set<Action>>;

export function can(role: Role, action: Action): boolean {
  return sets[role]?.has(action) ?? false;
}

export const STAFF_ROLES: readonly Role[] = ["ADMIN", "BROKER", "INTERPRETER", "STORE", "AGENCY", "ADVERTISER", "SELLER"];
