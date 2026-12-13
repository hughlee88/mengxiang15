/**
 * Display helpers of the settlement screens (pure, no DB). They never change stored splits.
 *
 * mergeRoundingRows: the split engine stores the rounding remainder (원 단위 끝수) as an extra row (isRemainder, 0%) of
 * the remainder party. On screens that row is folded into the remainder party's own row (same party, same payee, same
 * note), which then carries `roundingAmount` and isRemainder=true ("끝수 포함"). A remainder row without such a row
 * stays as it is.
 */

export type MergedRow<T> = T & { roundingAmount: number };

export function mergeRoundingRows<T extends { isRemainder: boolean; amount: number }>(rows: readonly T[], sameParty: (a: T, b: T) => boolean): MergedRow<T>[] {
  const out: MergedRow<T>[] = rows.filter((r) => !r.isRemainder).map((r) => ({ ...r, roundingAmount: 0 }));
  for (const rem of rows.filter((r) => r.isRemainder)) {
    const host = out.find((r) => !r.isRemainder && sameParty(r, rem));
    if (host) {
      host.amount += rem.amount;
      host.roundingAmount += rem.amount;
      (host as { isRemainder: boolean }).isRemainder = true;
    } else out.push({ ...rem, roundingAmount: rem.amount });
  }
  return out;
}

/** same party type + same payee + same note — the usual `sameParty` of mergeRoundingRows */
export const samePartyAndPayee = (
  a: { partyTypeId?: string; partyCode?: string; accountKind?: string | null; accountId?: string | null; note?: string | null },
  b: { partyTypeId?: string; partyCode?: string; accountKind?: string | null; accountId?: string | null; note?: string | null },
) =>
  (a.partyTypeId ?? a.partyCode) === (b.partyTypeId ?? b.partyCode) && (a.accountKind ?? null) === (b.accountKind ?? null) && (a.accountId ?? null) === (b.accountId ?? null) && (a.note ?? null) === (b.note ?? null);
