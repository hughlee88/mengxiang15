/**
 * Store code printed on QR cards: "S0001" … (zero-padded to 4 digits; more digits after S9999). Issued from the Postgres
 * sequence store_code_seq at creation (migration 20261202090000); a DB trigger keeps it immutable.
 */
import type { Tx } from "../db";
import { appOrigin } from "../origin";

export const STORE_CODE_PREFIX = "S";
export const STORE_CODE_DIGITS = 4;
export const STORE_CODE_RE = /^S[0-9]{4,9}$/;

export function formatStoreCode(n: number | bigint): string {
  const v = typeof n === "bigint" ? n : BigInt(n);
  if (v < BigInt(1)) throw new Error("store number must be >= 1");
  return STORE_CODE_PREFIX + v.toString().padStart(STORE_CODE_DIGITS, "0");
}

/** Canonical code from a query value ("s0001", " S0001 ") or null when it cannot be a store code. */
export function normalizeStoreCode(input: string | null | undefined): string | null {
  const v = (input ?? "").trim().toUpperCase();
  return STORE_CODE_RE.test(v) ? v : null;
}

export async function nextStoreCode(tx: Pick<Tx, "$queryRawUnsafe">): Promise<string> {
  const rows = await tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT nextval('store_code_seq') AS n`);
  return formatStoreCode(rows[0]!.n);
}

/** What the store's QR encodes (HANDOFF 5장 QR): `${APP_ORIGIN}/?s=<code>` */
export function storeQrTarget(code: string): string {
  return `${appOrigin()}/?s=${encodeURIComponent(code)}`;
}
