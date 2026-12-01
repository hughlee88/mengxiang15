/**
 * 물건 번호 (listing number): "R-00012" (rent) / "E-00003" (estate). Issued once at creation from a per-sec Postgres
 * sequence (migration 20261201160100_listing_no); a DB trigger keeps it immutable. Customers may quote it, so the
 * parser is lenient ("r12", "R 12", "R-0012" → "R-00012").
 */
import type { Tx } from "../db";

export type ListingSecValue = "rent" | "estate";

export const LISTING_NO_PREFIX: Record<ListingSecValue, "R" | "E"> = { rent: "R", estate: "E" };
const SEQUENCE: Record<ListingSecValue, string> = { rent: "listing_no_rent_seq", estate: "listing_no_estate_seq" };
/** minimum digits (zero-padded); larger numbers simply get more digits */
export const LISTING_NO_DIGITS = 5;

export function formatListingNo(sec: ListingSecValue, n: number | bigint): string {
  const v = typeof n === "bigint" ? n : BigInt(n);
  if (v < BigInt(1)) throw new Error("listing number must be >= 1");
  return `${LISTING_NO_PREFIX[sec]}-${v.toString().padStart(LISTING_NO_DIGITS, "0")}`;
}

/** Canonical form of a user-typed number, or null when it is not a listing number. */
export function parseListingNo(input: string | null | undefined): { listingNo: string; sec: ListingSecValue } | null {
  const m = /^\s*([RrEe])\s*[-_\s]?\s*0*(\d{1,9})\s*$/.exec(input ?? "");
  if (!m) return null;
  const sec: ListingSecValue = m[1]!.toUpperCase() === "R" ? "rent" : "estate";
  const n = BigInt(m[2]!);
  if (n < BigInt(1)) return null;
  return { listingNo: formatListingNo(sec, n), sec };
}

/** Takes the next number of the sequence for `sec` (inside the create transaction). */
export async function nextListingNo(tx: Pick<Tx, "$queryRawUnsafe">, sec: ListingSecValue): Promise<string> {
  const rows = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT nextval('${SEQUENCE[sec]}') AS n`);
  return formatListingNo(sec, rows[0]!.n);
}
