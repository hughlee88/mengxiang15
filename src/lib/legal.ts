/**
 * Port of demo missingLegal(L) — a listing cannot be approved (published) while this returns anything.
 *
 * demo:
 *   need = LEG (building-only ★ items skipped for land) minus deposit, rent, sale, mgmtItems
 *   missing if value === '' or == null
 *   price: dealType 매매 ? !(sale > 0) : !(rent > 0 || deposit > 0)  → '가격'
 *   office: each of the 5 OFF fields must be non-blank after trim
 */
import { LEGAL_FIELDS, OFFICE_FIELDS, type LegalKey, type OfficeKey, type PropertyType } from "./listing-fields";

/** values may be number | bigint | string | Date | boolean | null (DB or form shape) */
export type LegalValues = Partial<Record<LegalKey, unknown>>;
export type OfficeValues = Partial<Record<OfficeKey, unknown>>;

export interface MissingItem {
  /** legal key, "price", or "office.<key>" */
  key: string;
  /** Korean label (admin UI is Korean) */
  label: string;
}

const NOT_REQUIRED: readonly LegalKey[] = ["deposit", "rent", "sale", "mgmtItems"];

function isEmpty(v: unknown): boolean {
  return v === "" || v === null || v === undefined;
}

function positive(v: unknown): boolean {
  if (typeof v === "bigint") return v > BigInt(0);
  if (typeof v === "number") return v > 0;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return BigInt(v.trim()) > BigInt(0);
  return false;
}

export function missingLegal(
  listing: { ptype?: PropertyType | null; legal: LegalValues },
  office: OfficeValues | null | undefined,
): MissingItem[] {
  const g = listing.legal || {};
  const o = office || {};
  const building = listing.ptype !== "land";
  const need = LEGAL_FIELDS.filter((f) => building || !f.buildingOnly).filter((f) => !NOT_REQUIRED.includes(f.key));
  const miss: MissingItem[] = need.filter((f) => isEmpty(g[f.key])).map((f) => ({ key: f.key, label: f.ko }));
  const priceOk = g.dealType === "SALE" ? positive(g.sale) : positive(g.rent) || positive(g.deposit);
  if (!priceOk) miss.push({ key: "price", label: "가격" });
  for (const f of OFFICE_FIELDS) {
    if (!String(o[f.key] ?? "").trim()) miss.push({ key: `office.${f.key}`, label: f.ko });
  }
  return miss;
}
