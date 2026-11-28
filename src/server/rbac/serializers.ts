/**
 * Response serializers that depend on the viewer's role.
 * STORE accounts must NEVER receive shop/travel sales figures (HANDOFF 4.5) — the store view is built from
 * an explicit allow-list so that new fields added to the stats object do not leak.
 */
import type { Role } from "./permissions";

/** Full per-store stats (ADMIN). Money values are integer won (number at the API boundary). */
export interface StoreStatsFull {
  storeId: string;
  period: { from: string; to: string };
  visits: number;
  inquiries: number;
  consults: number;
  contracts: number;
  incentiveEstimated: number;
  incentiveConfirmed: number;
  incentivePaid: number;
  /** ADMIN only — shop/travel sales via this store, per category */
  commerce?: {
    luxury: { count: number; amount: number };
    living: { count: number; amount: number };
    special: { count: number; amount: number };
    travel: { count: number; amount: number };
  };
  [k: string]: unknown;
}

const STORE_VISIBLE_KEYS = [
  "storeId", "period", "visits", "inquiries", "consults", "contracts",
  "incentiveEstimated", "incentiveConfirmed", "incentivePaid",
] as const;

export type StoreStatsForStore = Pick<StoreStatsFull, (typeof STORE_VISIBLE_KEYS)[number]>;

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
