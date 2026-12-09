/**
 * Response serializers that depend on the viewer's role.
 * STORE accounts must NEVER receive shop/travel sales figures (HANDOFF 4.5) — the store view is built from
 * an explicit allow-list so that new fields added to the stats object do not leak.
 */
import type { Role } from "./permissions";

/**
 * Full per-store stats (ADMIN). Counts only (rent / estate / consult inquiries); store shares come with the settlement
 * engine in W4 (`shares: null`, `sharesNote: "W4"`). Money values are integer won (number at the API boundary).
 */
export interface StoreStatsFull {
  storeId: string;
  storeCode: string;
  storeName: string;
  /** inclusive from / exclusive to (ISO) */
  period: { from: string; to: string };
  /** QR scans recorded (deduped per visitor+store by setting scan.dedupe.minutes) */
  scans: number;
  /** distinct visitors who scanned */
  visitors: number;
  /** inquiries attributed to the store (RENT / ESTATE / ASK) */
  inquiries: number;
  /** of those, 상담 진행 (consultedAt in period) */
  consulted: number;
  /** contracts confirmed by ADMIN in the period */
  contracts: number;
  /** store fee shares in the period (won): estimated (payment not completed) / confirmed (payable) / paid */
  shares: null | { estimated: number; confirmed: number; paid: number };
  sharesNote: string | null;
  /** ADMIN only — shop/travel sales via this store, per category (HANDOFF 4장 5번) */
  commerce?: {
    luxury: { count: number; amount: number };
    living: { count: number; amount: number };
    beauty: { count: number; amount: number };
    special: { count: number; amount: number };
    travel: { count: number; amount: number };
  };
  [k: string]: unknown;
}

const STORE_VISIBLE_KEYS = ["storeId", "storeCode", "storeName", "period", "scans", "visitors", "inquiries", "consulted", "contracts", "shares", "sharesNote"] as const;

export type StoreStatsForStore = Pick<StoreStatsFull, (typeof STORE_VISIBLE_KEYS)[number]>;

/** STORE accounts get an allow-listed copy (never `commerce` or any future field); ADMIN gets everything. */
export function serializeStoreStats(viewerRole: Role, s: StoreStatsFull): StoreStatsFull | StoreStatsForStore {
  if (viewerRole === "ADMIN") return s;
  if (viewerRole === "STORE") {
    const out: Record<string, unknown> = {};
    for (const k of STORE_VISIBLE_KEYS) out[k] = s[k];
    return out as StoreStatsForStore;
  }
  throw new Error("serializeStoreStats: role not allowed");
}

/** Store profile as seen by the store owner — bank details masked except last 4 digits. */
export function serializeStoreProfile(
  viewerRole: Role,
  s: { id: string; code: string; name: string; addr: string; ownerName: string; phone: string; bankName: string; bankAccount: string; accountHolder: string; bizRegNo: string; industry: string; memo: string; status: string },
) {
  const base = { id: s.id, code: s.code, name: s.name, addr: s.addr, ownerName: s.ownerName, phone: s.phone, industry: s.industry, status: s.status };
  if (viewerRole === "ADMIN") return { ...base, bankName: s.bankName, bankAccount: s.bankAccount, accountHolder: s.accountHolder, bizRegNo: s.bizRegNo, memo: s.memo };
  return { ...base, bankName: s.bankName, bankAccountMasked: s.bankAccount ? "****" + s.bankAccount.replace(/\D/g, "").slice(-4) : "", accountHolder: s.accountHolder };
}
